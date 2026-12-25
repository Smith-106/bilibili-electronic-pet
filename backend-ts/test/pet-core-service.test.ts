import { describe, expect, it, vi } from 'vitest';

import {
  PET_NEED_DECAY_RATES_PER_HOUR,
  PetActionCooldownError,
  createPetCoreService,
  projectDecayedNeeds,
  redactCompanionStateForPublic,
  redactCompanionStateV2ForPublic,
} from '../src/app/pet-core/service.js';
import type {
  CreatePetActionInput,
  PetActionRecord,
  PetCoreRepository,
  PetStateRecord,
  UpsertPetStateInput,
} from '../src/app/pet-core/types.js';

function createInMemoryRepository() {
  let state: PetStateRecord | null = null;
  let nextActionId = 1;
  const actions: PetActionRecord[] = [];

  const repository: PetCoreRepository = {
    async getState() {
      return state;
    },
    async upsertState(input: UpsertPetStateInput) {
      const persisted: PetStateRecord = {
        id: state?.id ?? 1,
        profile_key: input.profile_key,
        pet_name: input.pet_name,
        species: input.species,
        archetype: input.archetype,
        mood_label: input.mood_label,
        mood_note: input.mood_note,
        relationship_level: input.relationship_level,
        relationship_note: input.relationship_note,
        progress_stage: input.progress_stage,
        progress_label: input.progress_label,
        next_milestone: input.next_milestone,
        last_check_in_at: input.last_check_in_at,
        needs: input.needs,
        proactive_signals: input.proactive_signals,
        state_metadata: input.state_metadata,
        created_at: state?.created_at ?? new Date('2026-04-12T00:00:00.000Z'),
        updated_at: new Date('2026-04-12T00:00:00.000Z'),
      };
      state = persisted;
      return persisted;
    },
    async listRecentActions(_profileKey, limit = 6) {
      return actions.slice(0, limit);
    },
    async createAction(input: CreatePetActionInput) {
      const record: PetActionRecord = {
        id: nextActionId++,
        profile_key: input.profile_key ?? 'default',
        action: input.action,
        note: input.note ?? null,
        event_detail: input.event_detail,
        state_metadata: input.state_metadata ?? {},
        created_at: new Date('2026-04-12T00:10:00.000Z'),
        pet_state_id: input.pet_state_id ?? null,
      };
      actions.unshift(record);
      return record;
    },
  };

  return { repository, getState: () => state, getActions: () => actions };
}

describe('pet-core service', () => {
  it('returns a pure read-only in-memory v2 companion projection without persisting on bootstrap GET', async () => {
    const { repository, getState, getActions } = createInMemoryRepository();
    const upsertSpy = vi.spyOn(repository, 'upsertState');
    const createActionSpy = vi.spyOn(repository, 'createAction');
    const service = createPetCoreService(repository);

    const state = await service.getCompanionStateV2({ bootstrap: true });

    expect(state).not.toBeNull();
    expect(state?.version).toBe('v2');
    expect(state?.snapshot.profile.petName).toBe('Mochi');
    expect(state?.companion.loopMode).toBe('Pet core companion');
    expect(upsertSpy).not.toHaveBeenCalled();
    expect(createActionSpy).not.toHaveBeenCalled();
    expect(getState()).toBeNull();
    expect(getActions()).toHaveLength(0);
  });

  it('delegates recordAction to recordActionAtomic when repository supports transactions', async () => {
    const { repository } = createInMemoryRepository();
    const now = new Date('2026-04-12T00:30:00.000Z');
    const recordActionAtomic = vi.fn(async (input) => {
      const transition = input.computeTransition(null);
      const persistedState: PetStateRecord = {
        id: 1,
        ...transition.nextState,
        created_at: now,
        updated_at: now,
      };
      const createdAction: PetActionRecord = {
        id: 11,
        profile_key: persistedState.profile_key,
        action: transition.action,
        note: transition.note ?? null,
        event_detail: transition.eventDetail,
        state_metadata: transition.actionStateMetadata ?? {},
        created_at: now,
        pet_state_id: 1,
      };
      return {
        state: persistedState,
        action: createdAction,
        recentActions: [createdAction],
        trimmedActions: 0,
        trimmedCompanionMemoryItems: 0,
      };
    });
    const service = createPetCoreService({ ...repository, recordActionAtomic } as PetCoreRepository);

    const result = await service.recordAction({ action: 'pat', note: 'atomic care' });

    expect(recordActionAtomic).toHaveBeenCalledTimes(1);
    expect(result.action.id).toBe(11);
    expect(result.state.companion.recentInteractions[0]?.detail).toContain('atomic care');
  });

  it('records pet actions and advances the stored state independently of memory tables', async () => {
    const { repository, getState, getActions } = createInMemoryRepository();
    const service = createPetCoreService(repository);

    const result = await service.recordAction({ action: 'feed', note: 'late snack' });

    expect(result.action.action).toBe('feed');
    expect(result.state.version).toBe('v2');
    expect(result.state.snapshot.progress.stage).not.toBe('');
    expect(result.state.companion.recentInteractions[0]?.kind).toBe('feed');
    expect(getActions()).toHaveLength(1);
    expect(getState()?.state_metadata.action_count).toBe(1);
  });

  it('returns null for the legacy companion state path until pet-core data exists', async () => {
    const { repository } = createInMemoryRepository();
    const service = createPetCoreService(repository);

    const state = await service.getCompanionState();

    expect(state).toBeNull();
  });

  it('strips raw action note PII from public projections while preserving admin overview details', async () => {
    const { repository } = createInMemoryRepository();
    const service = createPetCoreService(repository);

    const recorded = await service.recordAction({
      action: 'pat',
      note: 'VIP operator note: alice@example.com phone 13800138000',
    });
    expect(recorded.action.event_detail).toContain('alice@example.com');

    // 管理员视图默认保留完整细节
    const adminState = await service.getCompanionStateV2();
    expect(adminState?.companion.mood.note).toContain('alice@example.com');
    expect(adminState?.companion.recentInteractions[0]?.detail).toContain('13800138000');

    // includeRawNotes: false 与公开脱敏辅助函数必须剥离原始 note PII
    const publicState = await service.getCompanionState({ includeRawNotes: false });
    const publicStateV2 = await service.getCompanionStateV2({ includeRawNotes: false });
    const redactedV1 = redactCompanionStateForPublic(adminState!.companion);
    const redactedV2 = redactCompanionStateV2ForPublic(adminState!);

    for (const payload of [publicState, publicStateV2, redactedV1, redactedV2]) {
      const serialized = JSON.stringify(payload);
      expect(serialized).not.toContain('alice@example.com');
      expect(serialized).not.toContain('13800138000');
      expect(serialized).not.toContain('VIP operator note');
    }
    expect(publicState?.recentInteractions[0]?.detail).toBe(
      'Pat interaction recorded and pet-core state advanced.',
    );
    expect(redactedV2.companion.recentInteractions[0]?.detail).toBe(
      'Pat interaction recorded and pet-core state advanced.',
    );
  });

  it('projects realistic time-decay on read-only GET using injectable clock without DB writes (W2-02)', async () => {
    const { repository } = createInMemoryRepository();
    let currentTime = new Date('2026-06-09T00:00:00.000Z');
    const service = createPetCoreService(repository, { now: () => currentTime });

    await service.recordAction({ action: 'pat', note: 'morning check-in' });

    const upsertSpy = vi.spyOn(repository, 'upsertState');
    const createActionSpy = vi.spyOn(repository, 'createAction');

    // Advance 14 hours: energy (78 - 14*3.5 = 29 < 35 -> Sleepy & energy-recharge),
    // satiety (61 - 14*4.5 -> floor 10 < 45 -> snack-reminder),
    // focus (61 - 14*3.0 = 19 < 45 -> focus-reset).
    currentTime = new Date('2026-06-09T14:00:00.000Z');
    const projected = await service.getCompanionStateV2();

    expect(projected).not.toBeNull();
    // Preserve Wave 1 zero-DB-writes invariant on GET
    expect(upsertSpy).not.toHaveBeenCalled();
    expect(createActionSpy).not.toHaveBeenCalled();

    const needsByKey = Object.fromEntries(
      projected!.snapshot.needs.map((n) => [n.key, Number.parseInt(n.value, 10)]),
    );
    expect(needsByKey.energy).toBeLessThan(35);
    expect(needsByKey.satiety).toBeLessThan(45);
    expect(needsByKey.focus).toBeLessThan(45);
    expect(projected!.companion.mood.label).toBe('Sleepy');

    const signalKeys = projected!.snapshot.proactiveSignals.map((s) => s.key);
    expect(signalKeys).toEqual(expect.arrayContaining(['energy-recharge', 'snack-reminder', 'focus-reset']));

    // Direct helper check on pure projectDecayedNeeds
    const rawState = await repository.getState('default');
    const decayResult = projectDecayedNeeds(rawState!, currentTime);
    expect(decayResult.decayed).toBe(true);
    expect(decayResult.elapsedHours).toBe(14);
    expect(PET_NEED_DECAY_RATES_PER_HOUR.energy).toBeGreaterThan(0);
  });

  it('tracks action cooldown metadata and enforces PetActionCooldownError when configured (W2-02)', async () => {
    const { repository, getState } = createInMemoryRepository();
    let currentTime = new Date('2026-06-09T00:00:00.000Z');
    const service = createPetCoreService(repository, {
      now: () => currentTime,
      actionCooldownMs: 60_000,
    });

    await service.recordAction({ action: 'feed', note: 'first snack' });
    const storedCooldowns = getState()?.state_metadata.action_cooldowns as Record<string, string>;
    expect(storedCooldowns.feed).toBe('2026-06-09T00:00:00.000Z');

    // Same action within cooldown throws PetActionCooldownError
    currentTime = new Date('2026-06-09T00:00:10.000Z');
    await expect(service.recordAction({ action: 'feed', note: 'too soon' })).rejects.toMatchObject({
      name: 'PetActionCooldownError',
      statusCode: 429,
      action: 'feed',
      retryAfterMs: 50_000,
    });

    // Different action is not blocked by feed cooldown
    await expect(service.recordAction({ action: 'pat', note: 'allowed' })).resolves.toMatchObject({
      action: { action: 'pat' },
    });

    // Once cooldown expires, feed succeeds again
    currentTime = new Date('2026-06-09T00:01:01.000Z');
    await expect(service.recordAction({ action: 'feed', note: 'after cooldown' })).resolves.toMatchObject({
      action: { action: 'feed' },
    });
    expect(PetActionCooldownError.name).toBe('PetActionCooldownError');
  });
});
