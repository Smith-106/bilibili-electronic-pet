import type { PetAction, PetState, PrismaClient } from '@prisma/client';

import { getPrisma } from '../../../lib/prisma.js';
import { parseEnvInt } from '../../../lib/env-parse.js';
import type {
  CreatePetActionInput,
  PetActionRecord,
  PetCoreRepository,
  PetStateRecord,
  StoredPetNeed,
  StoredPetSignal,
  UpsertPetStateInput,
} from '../../../app/pet-core/types.js';

const COMPANION_SYSTEM_SPACE_KEY = 'companion:system';
const DEFAULT_PET_ACTION_MAX_HISTORY = 500;
const DEFAULT_COMPANION_MEMORY_HISTORY_MAX = 200;
const TRIM_BATCH_SIZE = 200;

type PetCoreTxClient = Pick<PrismaClient, 'petAction' | 'petState'> &
  Partial<Pick<PrismaClient, 'memorySpace' | 'memoryItem'>>;

type PetCorePrismaClient = PetCoreTxClient & {
  $transaction?: <T>(fn: (tx: PetCoreTxClient) => Promise<T>) => Promise<T>;
};

export type RecordPetActionAtomicInput = {
  profileKey?: string;
  computeTransition: (currentState: PetStateRecord | null) => {
    nextState: UpsertPetStateInput;
    action: CreatePetActionInput['action'];
    note?: string | null;
    eventDetail: string;
    actionStateMetadata?: Record<string, unknown>;
  };
  recentActionsLimit?: number;
  maxActionHistory?: number;
  maxCompanionMemoryHistory?: number;
};

export type RecordPetActionAtomicResult = {
  state: PetStateRecord;
  action: PetActionRecord;
  recentActions: PetActionRecord[];
  trimmedActions: number;
  trimmedCompanionMemoryItems: number;
};

export type TransactionalPetCoreRepository = PetCoreRepository & {
  recordActionAtomic(input: RecordPetActionAtomicInput): Promise<RecordPetActionAtomicResult>;
};

function resolveMaxActionHistory(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 1) {
    return Math.trunc(override);
  }
  return parseEnvInt(process.env.PET_ACTION_MAX_HISTORY, DEFAULT_PET_ACTION_MAX_HISTORY, 10, 10_000);
}

function resolveMaxCompanionMemoryHistory(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 1) {
    return Math.trunc(override);
  }
  return parseEnvInt(
    process.env.COMPANION_MEMORY_HISTORY_MAX,
    DEFAULT_COMPANION_MEMORY_HISTORY_MAX,
    10,
    5_000,
  );
}

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  try {
    return value ? (JSON.parse(value) as T) : fallback;
  } catch {
    return fallback;
  }
}

function mapPetState(record: PetState): PetStateRecord {
  return {
    id: record.id,
    profile_key: record.profile_key,
    pet_name: record.pet_name,
    species: record.species,
    archetype: record.archetype,
    mood_label: record.mood_label,
    mood_note: record.mood_note,
    relationship_level: record.relationship_level,
    relationship_note: record.relationship_note,
    progress_stage: record.progress_stage,
    progress_label: record.progress_label,
    next_milestone: record.next_milestone,
    last_check_in_at: record.last_check_in_at,
    needs: parseJson<StoredPetNeed[]>(record.needs_json, []),
    proactive_signals: parseJson<StoredPetSignal[]>(record.proactive_signals_json, []),
    state_metadata: parseJson<Record<string, unknown>>(record.state_metadata, {}),
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}

function mapPetAction(record: PetAction): PetActionRecord {
  return {
    id: record.id,
    profile_key: record.profile_key,
    action: record.action as PetActionRecord['action'],
    note: record.note,
    event_detail: record.event_detail,
    state_metadata: parseJson<Record<string, unknown>>(record.state_metadata, {}),
    created_at: record.created_at,
    pet_state_id: record.pet_state_id,
  };
}

function buildUpsertStateArgs(input: UpsertPetStateInput) {
  return {
    where: { profile_key: input.profile_key },
    update: {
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
      needs_json: JSON.stringify(input.needs),
      proactive_signals_json: JSON.stringify(input.proactive_signals),
      state_metadata: JSON.stringify(input.state_metadata),
      updated_at: new Date(),
    },
    create: {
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
      needs_json: JSON.stringify(input.needs),
      proactive_signals_json: JSON.stringify(input.proactive_signals),
      state_metadata: JSON.stringify(input.state_metadata),
    },
  };
}

export function createPetCoreRepository(
  prisma: PetCorePrismaClient = getPrisma() as unknown as PetCorePrismaClient,
): TransactionalPetCoreRepository {
  return {
    async getState(profileKey = 'default') {
      const result = await prisma.petState.findUnique({
        where: { profile_key: profileKey },
      });
      return result ? mapPetState(result) : null;
    },

    async upsertState(input: UpsertPetStateInput) {
      const result = await prisma.petState.upsert(buildUpsertStateArgs(input));

      return mapPetState(result);
    },

    async listRecentActions(profileKey = 'default', limit = 6) {
      const results = await prisma.petAction.findMany({
        where: { profile_key: profileKey },
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        take: limit,
      });
      return results.map(mapPetAction);
    },

    async createAction(input: CreatePetActionInput) {
      const result = await prisma.petAction.create({
        data: {
          profile_key: input.profile_key ?? 'default',
          pet_state_id: input.pet_state_id ?? null,
          action: input.action,
          note: input.note ?? null,
          event_detail: input.event_detail,
          state_metadata: JSON.stringify(input.state_metadata ?? {}),
        },
      });
      return mapPetAction(result);
    },

    async recordActionAtomic(input: RecordPetActionAtomicInput): Promise<RecordPetActionAtomicResult> {
      const profileKey = input.profileKey ?? 'default';
      const recentActionsLimit = input.recentActionsLimit ?? 6;
      const maxActionHistory = resolveMaxActionHistory(input.maxActionHistory);
      const maxCompanionMemoryHistory = resolveMaxCompanionMemoryHistory(input.maxCompanionMemoryHistory);

      const runInTx = async (tx: PetCoreTxClient): Promise<RecordPetActionAtomicResult> => {
        const currentRow = await tx.petState.findUnique({
          where: { profile_key: profileKey },
        });
        const currentState = currentRow ? mapPetState(currentRow) : null;
        const transition = input.computeTransition(currentState);

        const persistedStateRow = await tx.petState.upsert(buildUpsertStateArgs(transition.nextState));
        const persistedState = mapPetState(persistedStateRow);

        const createdActionRow = await tx.petAction.create({
          data: {
            profile_key: persistedState.profile_key,
            pet_state_id: persistedState.id,
            action: transition.action,
            note: transition.note ?? null,
            event_detail: transition.eventDetail,
            state_metadata: JSON.stringify(transition.actionStateMetadata ?? {}),
          },
        });
        const createdAction = mapPetAction(createdActionRow);

        // 裁剪超出上限的旧 pet_actions 记录，避免表无限增长。
        let trimmedActions = 0;
        if (typeof tx.petAction.deleteMany === 'function') {
          const overflowActions = await tx.petAction.findMany({
            where: { profile_key: profileKey },
            orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
            skip: maxActionHistory,
            take: TRIM_BATCH_SIZE,
            select: { id: true },
          });
          if (overflowActions.length > 0) {
            const deleted = await tx.petAction.deleteMany({
              where: { id: { in: overflowActions.map((row) => row.id) } },
            });
            trimmedActions = deleted?.count ?? overflowActions.length;
          }
        }

        // 裁剪 companion:system 空间超出上限的历史 companion_event 记忆条目（保留 action:*-latest）。
        let trimmedCompanionMemoryItems = 0;
        if (
          tx.memorySpace &&
          tx.memoryItem &&
          typeof tx.memorySpace.findUnique === 'function' &&
          typeof tx.memoryItem.findMany === 'function' &&
          typeof tx.memoryItem.deleteMany === 'function'
        ) {
          const companionSpace = await tx.memorySpace.findUnique({
            where: { space_key: COMPANION_SYSTEM_SPACE_KEY },
            select: { id: true },
          });
          if (companionSpace) {
            const overflowMemoryItems = await tx.memoryItem.findMany({
              where: {
                space_id: companionSpace.id,
                content_type: 'companion_event',
                source: 'companion_action',
              },
              orderBy: [{ updated_at: 'desc' }, { id: 'desc' }],
              skip: maxCompanionMemoryHistory,
              take: TRIM_BATCH_SIZE,
              select: { id: true },
            });
            if (overflowMemoryItems.length > 0) {
              const deletedMemory = await tx.memoryItem.deleteMany({
                where: { id: { in: overflowMemoryItems.map((row) => row.id) } },
              });
              trimmedCompanionMemoryItems = deletedMemory?.count ?? overflowMemoryItems.length;
            }
          }
        }

        const recentRows = await tx.petAction.findMany({
          where: { profile_key: profileKey },
          orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
          take: recentActionsLimit,
        });
        const recentActions = recentRows.map(mapPetAction);

        return {
          state: persistedState,
          action: createdAction,
          recentActions: recentActions.length ? recentActions : [createdAction],
          trimmedActions,
          trimmedCompanionMemoryItems,
        };
      };

      if (typeof prisma.$transaction === 'function') {
        return prisma.$transaction(runInTx);
      }
      return runInTx(prisma);
    },
  };
}
