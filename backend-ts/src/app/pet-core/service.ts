import type { CompanionInteraction, CompanionState, CompanionStateV2, PetActionName } from '../../domain/contracts/pet.js';
import {
  createPetCoreRepository,
  type TransactionalPetCoreRepository,
} from '../../infra/db/repositories/pet-core-repository.js';
import { parseEnvInt } from '../../lib/env-parse.js';
import type {
  PetActionRecord,
  PetCoreRepository,
  PetCoreService,
  PetStateRecord,
  StoredPetNeed,
  StoredPetSignal,
  UpsertPetStateInput,
} from './types.js';

const DEFAULT_PROFILE_KEY = 'default';

const DEFAULT_NEEDS: StoredPetNeed[] = [
  { key: 'energy', label: 'Energy', score: 76, trend: 'steady' },
  { key: 'satiety', label: 'Satiety', score: 61, trend: 'steady' },
  { key: 'bond', label: 'Bond', score: 34, trend: 'steady' },
  { key: 'focus', label: 'Focus', score: 58, trend: 'steady' },
];

/**
 * Hourly time-decay rates and floors for read-only GET projections and action transitions (W2-02).
 * Enables `energy-recharge`, `snack-reminder`, `focus-reset`, and `Sleepy` mood to emerge naturally
 * as hours elapse since `last_check_in_at` without performing DB writes on GET.
 */
export const PET_NEED_DECAY_RATES_PER_HOUR: Record<string, number> = {
  energy: 3.5,
  satiety: 4.5,
  focus: 3.0,
  bond: 0.5,
};

export const PET_NEED_DECAY_FLOORS: Record<string, number> = {
  energy: 10,
  satiety: 10,
  focus: 15,
  bond: 20,
};

const MIN_DECAY_ELAPSED_HOURS = 1 / 60;
const SLEEPY_ENERGY_THRESHOLD = 35;
const MAX_ACTION_COOLDOWN_MS = 86_400_000;

export class PetActionCooldownError extends Error {
  readonly statusCode = 429;
  readonly detail = 'pet_action_cooldown';
  readonly action: PetActionName;
  readonly retryAfterMs: number;
  readonly nextAvailableAt: string;

  constructor(action: PetActionName, retryAfterMs: number, nextAvailableAt: string) {
    super(`Pet action "${action}" is on cooldown for ${retryAfterMs}ms (until ${nextAvailableAt})`);
    this.name = 'PetActionCooldownError';
    this.action = action;
    this.retryAfterMs = retryAfterMs;
    this.nextAvailableAt = nextAvailableAt;
  }
}

export type PetCoreServiceOptions = {
  /** Injectable clock for deterministic decay and cooldown evaluation (defaults to `() => new Date()`). */
  now?: () => Date;
  /**
   * Optional per-action cooldown in ms. Defaults to `PET_ACTION_COOLDOWN_MS` env (default `0`,
   * meaning cooldown metadata is recorded without rejecting rapid action sequences).
   */
  actionCooldownMs?: number;
  /** Whether to throw `PetActionCooldownError` when an action repeats within `actionCooldownMs`. */
  enforceCooldown?: boolean;
};

export type DecayedNeedsProjection = {
  needs: StoredPetNeed[];
  decayed: boolean;
  elapsedHours: number;
};

export type ActionCooldownStatus = {
  active: boolean;
  remainingMs: number;
  lastActionAt: string | null;
  nextAvailableAt: string | null;
};

function cloneNeeds(needs: StoredPetNeed[]): StoredPetNeed[] {
  return needs.map((entry) => ({ ...entry }));
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function findNeed(needs: StoredPetNeed[], key: string): StoredPetNeed {
  const existing = needs.find((entry) => entry.key === key);
  if (existing) return existing;
  const created = { key, label: key, score: 50, trend: 'steady' as const };
  needs.push(created);
  return created;
}

function describeRelationship(score: number): { level: string; note: string } {
  if (score >= 75) {
    return { level: 'Bonded', note: 'The companion trusts the routine and responds quickly to care.' };
  }
  if (score >= 45) {
    return { level: 'Growing', note: 'The relationship is strengthening through repeated care loops.' };
  }
  return { level: 'Settling', note: 'The companion still needs more regular interaction to feel stable.' };
}

function describeProgress(
  actionCount: number,
  bondScore: number,
): { stage: string; label: string; nextMilestone: string | null } {
  if (actionCount >= 12 || bondScore >= 80) {
    return { stage: 'bonded', label: 'Bonded loop', nextMilestone: 'Cross-platform social scenes' };
  }
  if (actionCount >= 5 || bondScore >= 50) {
    return { stage: 'settling', label: 'Settling loop', nextMilestone: 'Proactive daily rituals' };
  }
  return { stage: 'starter', label: 'Starter loop', nextMilestone: 'Stable care rhythm' };
}

function buildSignals(needs: StoredPetNeed[]): StoredPetSignal[] {
  const signals: StoredPetSignal[] = [];

  const energy = findNeed(needs, 'energy').score;
  const satiety = findNeed(needs, 'satiety').score;
  const bond = findNeed(needs, 'bond').score;
  const focus = findNeed(needs, 'focus').score;

  if (energy < 45) {
    signals.push({
      key: 'energy-recharge',
      label: 'Recharge window',
      detail: 'Energy is dipping. The next interaction should favor a lighter pace or a wake cycle.',
      dueAt: null,
    });
  }
  if (satiety < 45) {
    signals.push({
      key: 'snack-reminder',
      label: 'Snack reminder',
      detail: 'Satiety is low. A feed action should restore the companion loop.',
      dueAt: null,
    });
  }
  if (bond < 45) {
    signals.push({
      key: 'bond-prompt',
      label: 'Bond prompt',
      detail: 'The companion still benefits from short reassurance actions and follow-up notes.',
      dueAt: null,
    });
  }
  if (focus < 45) {
    signals.push({
      key: 'focus-reset',
      label: 'Focus reset',
      detail: 'Attention is drifting. A wake interaction can reset the next response window.',
      dueAt: null,
    });
  }

  if (!signals.length) {
    signals.push({
      key: 'steady-loop',
      label: 'Steady loop',
      detail: 'Core needs are stable. The next proactive nudge can stay lightweight and companion-first.',
      dueAt: null,
    });
  }

  return signals;
}

function defaultStateInput(): UpsertPetStateInput {
  const relationship = describeRelationship(findNeed(cloneNeeds(DEFAULT_NEEDS), 'bond').score);
  const progress = describeProgress(0, findNeed(cloneNeeds(DEFAULT_NEEDS), 'bond').score);

  return {
    profile_key: DEFAULT_PROFILE_KEY,
    pet_name: 'Mochi',
    species: 'browser-companion',
    archetype: 'gentle-helper',
    mood_label: 'Curious',
    mood_note: 'Settling into the next interaction loop.',
    relationship_level: relationship.level,
    relationship_note: relationship.note,
    progress_stage: progress.stage,
    progress_label: progress.label,
    next_milestone: progress.nextMilestone,
    last_check_in_at: null,
    needs: cloneNeeds(DEFAULT_NEEDS),
    proactive_signals: buildSignals(cloneNeeds(DEFAULT_NEEDS)),
    state_metadata: {
      bootstrap_source: 'pet-core-default',
    },
  };
}

function titleCase(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

/**
 * Pure read-only time-decay projection for pet needs based on elapsed hours since `last_check_in_at`.
 * Never mutates the input state or triggers persistence.
 */
export function projectDecayedNeeds(state: PetStateRecord, now: Date = new Date()): DecayedNeedsProjection {
  const baseNeeds = cloneNeeds(state.needs.length ? state.needs : DEFAULT_NEEDS);
  const anchor = state.last_check_in_at;
  if (!(anchor instanceof Date) || Number.isNaN(anchor.getTime())) {
    return { needs: baseNeeds, decayed: false, elapsedHours: 0 };
  }

  const elapsedMs = now.getTime() - anchor.getTime();
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) {
    return { needs: baseNeeds, decayed: false, elapsedHours: 0 };
  }

  const elapsedHours = elapsedMs / 3_600_000;
  if (elapsedHours < MIN_DECAY_ELAPSED_HOURS) {
    return { needs: baseNeeds, decayed: false, elapsedHours };
  }

  let decayed = false;
  const projected = baseNeeds.map((entry) => {
    const ratePerHour = PET_NEED_DECAY_RATES_PER_HOUR[entry.key] ?? 0;
    if (ratePerHour <= 0) {
      return entry;
    }
    const floor = PET_NEED_DECAY_FLOORS[entry.key] ?? 0;
    const rawDecayed = clampScore(entry.score - ratePerHour * elapsedHours);
    const nextScore = entry.score <= floor ? entry.score : Math.max(floor, rawDecayed);
    if (nextScore < entry.score) {
      decayed = true;
      return {
        ...entry,
        score: nextScore,
        trend: 'down' as const,
      };
    }
    return entry;
  });

  return { needs: projected, decayed, elapsedHours };
}

/**
 * Pure read-only projection of a `PetStateRecord` at `now`, updating decayed needs,
 * proactive signals (`energy-recharge`, `snack-reminder`, `focus-reset`), relationship note,
 * and `Sleepy` mood state when energy decays below the sleepy threshold.
 */
export function projectDecayedState(state: PetStateRecord, now: Date = new Date()): PetStateRecord {
  const { needs, decayed } = projectDecayedNeeds(state, now);
  if (!decayed) {
    return state;
  }

  const signals = buildSignals(cloneNeeds(needs));
  const energyScore = findNeed(cloneNeeds(needs), 'energy').score;
  const bondScore = findNeed(cloneNeeds(needs), 'bond').score;
  const relationship = describeRelationship(bondScore);
  const isSleepy = energyScore < SLEEPY_ENERGY_THRESHOLD;

  return {
    ...state,
    needs,
    proactive_signals: signals,
    relationship_level: relationship.level,
    relationship_note: relationship.note,
    mood_label: isSleepy ? 'Sleepy' : state.mood_label,
    mood_note: isSleepy
      ? 'Energy has dipped over time. A quick wake or feed interaction will brighten Mochi back up.'
      : state.mood_note,
  };
}

function readActionCooldownMap(metadata: Record<string, unknown> | undefined): Record<string, string> {
  const raw = metadata?.action_cooldowns;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string' && value.trim()) {
      result[key] = value.trim();
    }
  }
  return result;
}

export function getActionCooldownStatus(
  state: PetStateRecord,
  action: PetActionName,
  now: Date,
  cooldownMs: number,
): ActionCooldownStatus {
  if (!Number.isFinite(cooldownMs) || cooldownMs <= 0 || !action) {
    return { active: false, remainingMs: 0, lastActionAt: null, nextAvailableAt: null };
  }
  const cooldowns = readActionCooldownMap(state.state_metadata);
  const lastActionAt = cooldowns[action] ?? null;
  if (!lastActionAt) {
    return { active: false, remainingMs: 0, lastActionAt: null, nextAvailableAt: null };
  }
  const lastMs = Date.parse(lastActionAt);
  if (!Number.isFinite(lastMs)) {
    return { active: false, remainingMs: 0, lastActionAt: null, nextAvailableAt: null };
  }
  const elapsedMs = now.getTime() - lastMs;
  if (elapsedMs >= cooldownMs || elapsedMs < 0) {
    return { active: false, remainingMs: 0, lastActionAt, nextAvailableAt: null };
  }
  const remainingMs = cooldownMs - elapsedMs;
  const nextAvailableAt = new Date(lastMs + cooldownMs).toISOString();
  return {
    active: true,
    remainingMs,
    lastActionAt,
    nextAvailableAt,
  };
}

export type CompanionStateProjectionOptions = {
  includeRawNotes?: boolean;
};

export type PetCoreServiceWithProjection = Omit<PetCoreService, 'getCompanionState' | 'getCompanionStateV2'> & {
  getCompanionState(options?: CompanionStateProjectionOptions): Promise<CompanionState | null>;
  getCompanionStateV2(
    options?: { bootstrap?: boolean } & CompanionStateProjectionOptions,
  ): Promise<CompanionStateV2 | null>;
};

const MOOD_NOTE_WITH_RAW_NOTE_RE = /^(.+?)\s+recorded with note:[\s\S]*$/i;
const DETAIL_WITH_RAW_NOTE_RE = /^([A-Za-z]+)\s+interaction recorded\.\s+[\s\S]+$/i;
const TRAILING_NOTE_RE = /\s+Note:\s*[\s\S]*$/i;
const INLINE_NOTE_SEGMENT_RE = /\s+Note:\s*[^|]*/gi;

function sanitizePublicMoodNoteText(moodNote: string, progressLabel?: string): string {
  const match = MOOD_NOTE_WITH_RAW_NOTE_RE.exec(moodNote);
  if (match) {
    const actionLabel = titleCase(match[1].trim());
    const loopLabel = progressLabel ? progressLabel.toLowerCase() : 'companion loop';
    return `${actionLabel} strengthened the ${loopLabel}.`;
  }
  if (TRAILING_NOTE_RE.test(moodNote)) {
    return moodNote.replace(TRAILING_NOTE_RE, '').trim();
  }
  return moodNote;
}

function sanitizePublicInteractionDetailText(detail: string): string {
  const match = DETAIL_WITH_RAW_NOTE_RE.exec(detail);
  if (match) {
    return `${titleCase(match[1])} interaction recorded and pet-core state advanced.`;
  }
  if (TRAILING_NOTE_RE.test(detail)) {
    return detail.replace(TRAILING_NOTE_RE, '').trim();
  }
  return detail;
}

function sanitizePublicSummaryText(value: string): string {
  if (!INLINE_NOTE_SEGMENT_RE.test(value)) {
    return value;
  }
  INLINE_NOTE_SEGMENT_RE.lastIndex = 0;
  return value.replace(INLINE_NOTE_SEGMENT_RE, '').trim();
}

function sanitizePublicInteractionEntry(entry: CompanionInteraction): CompanionInteraction {
  const sanitized = { ...entry } as CompanionInteraction & { note?: unknown };
  delete sanitized.note;
  return {
    ...sanitized,
    detail: sanitizePublicInteractionDetailText(entry.detail),
  };
}

/**
 * Strip raw operator/user action note PII from unauthenticated CompanionState projections
 * while preserving safe curated event_detail strings.
 */
export function redactCompanionStateForPublic(state: CompanionState): CompanionState {
  return {
    ...state,
    mood: {
      ...state.mood,
      note: sanitizePublicMoodNoteText(state.mood.note),
    },
    memorySummary: sanitizePublicSummaryText(state.memorySummary),
    recentSignals: state.recentSignals.map((entry) => sanitizePublicSummaryText(entry)),
    recentInteractions: state.recentInteractions.map((entry) => sanitizePublicInteractionEntry(entry)),
  };
}

/**
 * Strip raw operator/user action note PII from unauthenticated CompanionStateV2 projections.
 */
export function redactCompanionStateV2ForPublic(state: CompanionStateV2): CompanionStateV2 {
  const progressLabel = state.snapshot.progress?.progressLabel;
  return {
    ...state,
    snapshot: {
      ...state.snapshot,
      relationship: {
        ...state.snapshot.relationship,
        note: sanitizePublicMoodNoteText(state.snapshot.relationship.note, progressLabel),
      },
      proactiveSignals: state.snapshot.proactiveSignals.map((entry) => ({
        ...entry,
        detail: sanitizePublicSummaryText(entry.detail),
      })),
    },
    companion: {
      ...state.companion,
      mood: {
        ...state.companion.mood,
        note: sanitizePublicMoodNoteText(state.companion.mood.note, progressLabel),
      },
      memorySummary: sanitizePublicSummaryText(state.companion.memorySummary),
      recentSignals: state.companion.recentSignals.map((entry) => sanitizePublicSummaryText(entry)),
      recentInteractions: state.companion.recentInteractions.map((entry) => sanitizePublicInteractionEntry(entry)),
    },
  };
}

function buildInteraction(record: PetActionRecord, includeRawNotes = true): CompanionInteraction {
  let detail = record.event_detail;
  if (!includeRawNotes) {
    const rawNote = typeof record.note === 'string' ? record.note.trim() : '';
    if (rawNote || DETAIL_WITH_RAW_NOTE_RE.test(detail) || TRAILING_NOTE_RE.test(detail)) {
      detail = `${titleCase(record.action)} interaction recorded and pet-core state advanced.`;
    }
  }
  return {
    kind: record.action,
    title: `${titleCase(record.action)} interaction`,
    detail,
    timestamp: record.created_at.toISOString(),
    source: 'Pet Core',
  };
}

function resolveMoodNote(state: PetStateRecord, actions: PetActionRecord[], includeRawNotes = true): string {
  if (includeRawNotes) {
    return state.mood_note;
  }
  const sanitized = sanitizePublicMoodNoteText(state.mood_note, state.progress_label);
  if (sanitized !== state.mood_note) {
    return sanitized;
  }
  const hasEmbeddedActionNote = actions.some((entry) => {
    const rawNote = typeof entry.note === 'string' ? entry.note.trim() : '';
    return rawNote.length > 0 && state.mood_note.includes(rawNote);
  });
  if (hasEmbeddedActionNote) {
    const latestActionName = actions[0]?.action || 'care';
    return `${titleCase(latestActionName)} strengthened the ${state.progress_label.toLowerCase()}.`;
  }
  return state.mood_note;
}

function toCompanionState(
  state: PetStateRecord,
  actions: PetActionRecord[],
  options: CompanionStateProjectionOptions = {},
): CompanionState {
  const includeRawNotes = options.includeRawNotes ?? true;
  const needs = state.needs.length ? state.needs : cloneNeeds(DEFAULT_NEEDS);
  const signals = state.proactive_signals.length ? state.proactive_signals : buildSignals(cloneNeeds(needs));
  const latestAction = actions[0];

  return {
    petName: state.pet_name,
    statusLine: latestAction
      ? `${state.pet_name} is carrying forward the ${state.progress_label.toLowerCase()} after the latest ${latestAction.action} action.`
      : `${state.pet_name} is waiting for the first pet-core interaction to shape the loop.`,
    loopMode: 'Pet core companion',
    lastCheckIn: (state.last_check_in_at ?? latestAction?.created_at)?.toISOString?.() ?? 'Pending',
    adapterLabel: 'Pet core endpoint',
    loopHint: 'This companion state is backed by dedicated pet-core persistence and action history.',
    mood: {
      label: state.mood_label,
      note: resolveMoodNote(state, actions, includeRawNotes),
    },
    memoryTitle: `${state.progress_label} summary`,
    memorySummary: `${state.relationship_note}${state.next_milestone ? ` Next milestone: ${state.next_milestone}.` : ''}`,
    vitals: [
      ...needs.map((entry) => ({ label: entry.label, value: `${entry.score}%` })),
      { label: 'Stage', value: state.progress_label },
    ],
    recentSignals: signals.map((entry) => entry.detail),
    recentInteractions: actions.length
      ? actions.map((entry) => buildInteraction(entry, includeRawNotes))
      : [
          {
            kind: 'signal',
            title: 'Pet core bootstrap',
            detail: 'Pet-core persistence is ready, but no interaction has been recorded yet.',
            timestamp: 'Pending',
            source: 'Pet Core',
          },
        ],
  };
}

function toCompanionStateV2(
  state: PetStateRecord,
  actions: PetActionRecord[],
  options: CompanionStateProjectionOptions = {},
): CompanionStateV2 {
  return {
    version: 'v2',
    snapshot: {
      profile: {
        petName: state.pet_name,
        species: state.species,
        archetype: state.archetype,
      },
      relationship: {
        level: state.relationship_level,
        note: state.relationship_note,
      },
      progress: {
        stage: state.progress_stage,
        progressLabel: state.progress_label,
        nextMilestone: state.next_milestone,
      },
      needs: state.needs.map((entry) => ({
        key: entry.key,
        label: entry.label,
        value: `${entry.score}%`,
        trend: entry.trend,
      })),
      proactiveSignals: state.proactive_signals.map((entry) => ({
        key: entry.key,
        label: entry.label,
        detail: entry.detail,
        dueAt: entry.dueAt ?? null,
      })),
    },
    companion: toCompanionState(state, actions, options),
  };
}

function applyAction(
  state: PetStateRecord,
  action: PetActionName,
  note: string | null | undefined,
  now: Date,
): { nextState: UpsertPetStateInput; detail: string } {
  const decayedProjection = projectDecayedNeeds(state, now);
  const needs = cloneNeeds(decayedProjection.decayed ? decayedProjection.needs : state.needs.length ? state.needs : DEFAULT_NEEDS);

  const energy = findNeed(needs, 'energy');
  const satiety = findNeed(needs, 'satiety');
  const bond = findNeed(needs, 'bond');
  const focus = findNeed(needs, 'focus');

  if (action === 'pat') {
    bond.score = clampScore(bond.score + 8);
    focus.score = clampScore(focus.score + 3);
    bond.trend = 'up';
    focus.trend = 'up';
  } else if (action === 'feed') {
    satiety.score = clampScore(satiety.score + 16);
    energy.score = clampScore(energy.score + 5);
    satiety.trend = 'up';
    energy.trend = 'up';
  } else if (action === 'wake') {
    focus.score = clampScore(focus.score + 12);
    energy.score = clampScore(energy.score + 7);
    focus.trend = 'up';
    energy.trend = 'up';
  }

  const relationship = describeRelationship(bond.score);
  const progress = describeProgress(Number(state.state_metadata.action_count ?? 0) + 1, bond.score);
  const moodLabel = action === 'feed' ? 'Brightened' : action === 'wake' ? 'Alert' : 'Comforted';
  const moodNote = note
    ? `${titleCase(action)} recorded with note: ${note}`
    : `${titleCase(action)} strengthened the ${progress.label.toLowerCase()}.`;
  const proactiveSignals = buildSignals(needs);
  const detail = note
    ? `${titleCase(action)} interaction recorded. ${note}`
    : `${titleCase(action)} interaction recorded and pet-core state advanced.`;

  const prevCooldowns = readActionCooldownMap(state.state_metadata);
  const nextCooldowns = action ? { ...prevCooldowns, [action]: now.toISOString() } : prevCooldowns;

  return {
    nextState: {
      profile_key: state.profile_key,
      pet_name: state.pet_name,
      species: state.species,
      archetype: state.archetype,
      mood_label: moodLabel,
      mood_note: moodNote,
      relationship_level: relationship.level,
      relationship_note: relationship.note,
      progress_stage: progress.stage,
      progress_label: progress.label,
      next_milestone: progress.nextMilestone,
      last_check_in_at: now,
      needs,
      proactive_signals: proactiveSignals,
      state_metadata: {
        ...state.state_metadata,
        action_count: Number(state.state_metadata.action_count ?? 0) + 1,
        last_action: action,
        action_cooldowns: nextCooldowns,
      },
    },
    detail,
  };
}

function buildDefaultPetStateRecord(): PetStateRecord {
  const defaults = defaultStateInput();
  const epoch = new Date(0);
  return {
    id: 0,
    ...defaults,
    created_at: epoch,
    updated_at: epoch,
  };
}

function isTransactionalPetCoreRepository(
  repository: PetCoreRepository,
): repository is TransactionalPetCoreRepository {
  return (
    'recordActionAtomic' in repository &&
    typeof (repository as Partial<TransactionalPetCoreRepository>).recordActionAtomic === 'function'
  );
}

function resolveActionCooldownMs(configured?: number): number {
  if (typeof configured === 'number' && Number.isFinite(configured) && configured >= 0) {
    return Math.min(Math.floor(configured), MAX_ACTION_COOLDOWN_MS);
  }
  return parseEnvInt(process.env.PET_ACTION_COOLDOWN_MS, 0, 0, MAX_ACTION_COOLDOWN_MS);
}

export function createPetCoreService(
  repository: PetCoreRepository = createPetCoreRepository(),
  serviceOptions: PetCoreServiceOptions = {},
): PetCoreServiceWithProjection {
  const getNow = serviceOptions.now ?? (() => new Date());

  return {
    async getCompanionState(options: CompanionStateProjectionOptions = {}) {
      const state = await repository.getState(DEFAULT_PROFILE_KEY);
      if (!state) return null;
      const actions = await repository.listRecentActions(DEFAULT_PROFILE_KEY, 6);
      const projected = projectDecayedState(state, getNow());
      return toCompanionState(projected, actions, options);
    },

    async getCompanionStateV2(options: { bootstrap?: boolean } & CompanionStateProjectionOptions = {}) {
      const state = await repository.getState(DEFAULT_PROFILE_KEY);
      if (!state) {
        if (!options.bootstrap) return null;
        // 严格只读 GET 投影：数据库尚无 PetState 记录时仅返回内存默认投影，绝不在 GET 路径触发持久化写入。
        return toCompanionStateV2(buildDefaultPetStateRecord(), [], options);
      }
      const actions = await repository.listRecentActions(DEFAULT_PROFILE_KEY, 6);
      const projected = projectDecayedState(state, getNow());
      return toCompanionStateV2(projected, actions, options);
    },

    async recordAction(input) {
      const now = getNow();
      const cooldownMs = resolveActionCooldownMs(serviceOptions.actionCooldownMs);
      const enforceCooldown = serviceOptions.enforceCooldown ?? cooldownMs > 0;

      const assertCooldownAvailable = (baseState: PetStateRecord): void => {
        if (!enforceCooldown || cooldownMs <= 0) {
          return;
        }
        const status = getActionCooldownStatus(baseState, input.action, now, cooldownMs);
        if (status.active && status.nextAvailableAt) {
          throw new PetActionCooldownError(input.action, status.remainingMs, status.nextAvailableAt);
        }
      };

      if (isTransactionalPetCoreRepository(repository)) {
        const result = await repository.recordActionAtomic({
          profileKey: DEFAULT_PROFILE_KEY,
          recentActionsLimit: 6,
          computeTransition: (currentState) => {
            const baseState = currentState ?? buildDefaultPetStateRecord();
            assertCooldownAvailable(baseState);
            const { nextState, detail } = applyAction(baseState, input.action, input.note ?? null, now);
            return {
              nextState,
              action: input.action,
              note: input.note ?? null,
              eventDetail: detail,
              actionStateMetadata: {
                progress_stage: nextState.progress_stage,
                relationship_level: nextState.relationship_level,
              },
            };
          },
        });
        return {
          state: toCompanionStateV2(result.state, result.recentActions.length ? result.recentActions : [result.action]),
          action: result.action,
        };
      }

      const current = (await repository.getState(DEFAULT_PROFILE_KEY)) ?? buildDefaultPetStateRecord();
      assertCooldownAvailable(current);
      const { nextState, detail } = applyAction(current, input.action, input.note ?? null, now);
      const persisted = await repository.upsertState(nextState);
      const action = await repository.createAction({
        profile_key: persisted.profile_key,
        pet_state_id: persisted.id,
        action: input.action,
        note: input.note ?? null,
        event_detail: detail,
        state_metadata: {
          progress_stage: persisted.progress_stage,
          relationship_level: persisted.relationship_level,
        },
      });
      const actions = await repository.listRecentActions(DEFAULT_PROFILE_KEY, 6);
      return {
        state: toCompanionStateV2(persisted, actions.length ? actions : [action]),
        action,
      };
    },
  };
}
