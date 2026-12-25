/**
 * Bounded periodic data retention sweep for append-only SQLite/Prisma tables (W1-03).
 *
 * Deletes expired historical records in small bounded batches so SQLite write locks stay
 * short and predictable, while strictly preserving active queues, pending reservations,
 * active cooldowns, and SC4 / 24h-48h antirisk observability windows.
 */

import type { PrismaClient } from '@prisma/client';

import { getPrisma } from '../lib/prisma.js';
import { createLogger } from '../lib/logger.js';
import { MAX_INTERVAL_SECONDS, parseEnvBoolean, parseEnvInt } from '../lib/env-parse.js';

const log = createLogger('data-retention');

const DAY_MS = 24 * 60 * 60 * 1000;
const COMPANION_SYSTEM_SPACE_KEY = 'companion:system';

/**
 * 强安全下界：禁止将任何观测事件表清理窗口配置到 7 天以下，确保 SC4（drop_count === 0）
 * 与 24h/48h readiness/antirisk 评估窗口绝不受数据保留清理影响。
 */
export const MIN_OBSERVABILITY_RETENTION_DAYS = 7;
export const MIN_ANTIRISK_OBSERVABILITY_RETENTION_DAYS = 14;

const TERMINAL_REPLY_JOB_STATUSES = ['published', 'failed', 'skipped', 'dedupe_skipped', 'blocked'] as const;
const TERMINAL_BACKLOG_STATUSES = [
  'recovered',
  'requeued',
  'completed',
  'dropped',
  'failed',
  'resolved',
  'dead_letter',
  'gated_out',
] as const;
const ANTIRISK_EVENT_TYPES = [
  'backoff_applied',
  'antirisk_signal_detected',
  'passive_response_violation',
] as const;

export type DataRetentionTableName =
  | 'comments'
  | 'reply_jobs'
  | 'publish_logs'
  | 'comment_queue_backlogs'
  | 'operation_audit_logs'
  | 'observability_events_general'
  | 'observability_events_antirisk'
  | 'pet_actions'
  | 'companion_memory_history'
  | 'user_state';

export type DataRetentionConfig = {
  enabled: boolean;
  intervalSeconds: number;
  batchSize: number;
  maxBatchesPerTable: number;
  retentionDays: {
    comments: number;
    replyJobs: number;
    publishLogs: number;
    commentQueueBacklogs: number;
    operationAuditLogs: number;
    observabilityEventsGeneral: number;
    observabilityEventsAntirisk: number;
    petActions: number;
    companionMemoryHistory: number;
    userState: number;
  };
  keepRecentPetActions: number;
  keepRecentCompanionMemoryHistory: number;
};

export type DataRetentionTableResult = {
  table: DataRetentionTableName;
  cutoffIso: string;
  deleted: number;
  batches: number;
  hitBatchCap: boolean;
  error?: string;
};

export type DataRetentionSweepReport = {
  ok: boolean;
  skipped: boolean;
  dryRun: boolean;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  totalDeleted: number;
  tables: DataRetentionTableResult[];
};

export type DataRetentionPrismaLike = Pick<
  PrismaClient,
  | 'comment'
  | 'replyJob'
  | 'publishLog'
  | 'commentQueueBacklog'
  | 'operationAuditLog'
  | 'observabilityEvent'
  | 'petAction'
  | 'memorySpace'
  | 'memoryItem'
  | 'userState'
>;

export type DataRetentionSweepOptions = {
  prisma?: DataRetentionPrismaLike;
  now?: Date;
  dryRun?: boolean;
  force?: boolean;
  config?: Partial<DataRetentionConfig> & {
    retentionDays?: Partial<DataRetentionConfig['retentionDays']>;
  };
};

export type DataRetentionSchedulerOptions = {
  intervalSeconds?: number;
  runOnStart?: boolean;
  sweepOptions?: Omit<DataRetentionSweepOptions, 'now'>;
  onSweepComplete?: (report: DataRetentionSweepReport) => void;
};

export type DataRetentionSchedulerHandle = {
  stop: () => void;
  triggerNow: () => Promise<DataRetentionSweepReport>;
};

export function resolveDataRetentionConfig(
  overrides?: DataRetentionSweepOptions['config'],
): DataRetentionConfig {
  const defaultDays = parseEnvInt(process.env.DATA_RETENTION_DEFAULT_DAYS, 90, 7, 3650);
  const base: DataRetentionConfig = {
    enabled: parseEnvBoolean(process.env.DATA_RETENTION_ENABLED, true),
    intervalSeconds: parseEnvInt(
      process.env.DATA_RETENTION_INTERVAL_SECONDS,
      3_600,
      60,
      MAX_INTERVAL_SECONDS,
    ),
    batchSize: parseEnvInt(process.env.DATA_RETENTION_BATCH_SIZE, 500, 10, 5_000),
    maxBatchesPerTable: parseEnvInt(process.env.DATA_RETENTION_MAX_BATCHES_PER_TABLE, 10, 1, 100),
    retentionDays: {
      comments: parseEnvInt(process.env.DATA_RETENTION_COMMENTS_DAYS, defaultDays, 7, 3650),
      replyJobs: parseEnvInt(process.env.DATA_RETENTION_REPLY_JOBS_DAYS, defaultDays, 7, 3650),
      publishLogs: parseEnvInt(process.env.DATA_RETENTION_PUBLISH_LOGS_DAYS, defaultDays, 7, 3650),
      commentQueueBacklogs: parseEnvInt(process.env.DATA_RETENTION_BACKLOG_DAYS, 30, 7, 3650),
      operationAuditLogs: parseEnvInt(process.env.DATA_RETENTION_AUDIT_LOGS_DAYS, defaultDays, 7, 3650),
      observabilityEventsGeneral: parseEnvInt(
        process.env.DATA_RETENTION_OBSERVABILITY_DAYS,
        30,
        MIN_OBSERVABILITY_RETENTION_DAYS,
        3650,
      ),
      observabilityEventsAntirisk: parseEnvInt(
        process.env.DATA_RETENTION_ANTIRISK_OBSERVABILITY_DAYS,
        60,
        MIN_ANTIRISK_OBSERVABILITY_RETENTION_DAYS,
        3650,
      ),
      petActions: parseEnvInt(process.env.DATA_RETENTION_PET_ACTIONS_DAYS, 60, 7, 3650),
      companionMemoryHistory: parseEnvInt(process.env.DATA_RETENTION_COMPANION_HISTORY_DAYS, 60, 7, 3650),
      userState: parseEnvInt(process.env.DATA_RETENTION_USER_STATE_DAYS, defaultDays, 7, 3650),
    },
    keepRecentPetActions: parseEnvInt(process.env.DATA_RETENTION_PET_ACTIONS_KEEP_MIN, 50, 1, 5_000),
    keepRecentCompanionMemoryHistory: parseEnvInt(
      process.env.DATA_RETENTION_COMPANION_HISTORY_KEEP_MIN,
      50,
      1,
      5_000,
    ),
  };

  if (!overrides) {
    return base;
  }

  return {
    ...base,
    ...overrides,
    retentionDays: {
      ...base.retentionDays,
      ...(overrides.retentionDays ?? {}),
      observabilityEventsGeneral: Math.max(
        MIN_OBSERVABILITY_RETENTION_DAYS,
        overrides.retentionDays?.observabilityEventsGeneral ?? base.retentionDays.observabilityEventsGeneral,
      ),
      observabilityEventsAntirisk: Math.max(
        MIN_ANTIRISK_OBSERVABILITY_RETENTION_DAYS,
        overrides.retentionDays?.observabilityEventsAntirisk ?? base.retentionDays.observabilityEventsAntirisk,
      ),
    },
  };
}

function computeCutoff(now: Date, days: number): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

async function sweepTableInBatches(params: {
  table: DataRetentionTableName;
  cutoff: Date;
  batchSize: number;
  maxBatches: number;
  dryRun: boolean;
  findBatchIds: (take: number, skip: number) => Promise<Array<{ id: number }>>;
  deleteByIds: (ids: number[]) => Promise<{ count: number }>;
}): Promise<DataRetentionTableResult> {
  const { table, cutoff, batchSize, maxBatches, dryRun, findBatchIds, deleteByIds } = params;
  let totalDeleted = 0;
  let batches = 0;
  let hitBatchCap = false;

  try {
    for (let batchIndex = 0; batchIndex < maxBatches; batchIndex += 1) {
      const skip = dryRun ? batchIndex * batchSize : 0;
      const rows = await findBatchIds(batchSize, skip);
      if (!rows.length) {
        break;
      }

      batches += 1;
      const ids = rows.map((row) => row.id);
      if (dryRun) {
        totalDeleted += ids.length;
      } else {
        const res = await deleteByIds(ids);
        totalDeleted += res?.count ?? ids.length;
      }

      if (rows.length < batchSize) {
        break;
      }
      if (batchIndex === maxBatches - 1) {
        hitBatchCap = true;
      }
    }

    return {
      table,
      cutoffIso: cutoff.toISOString(),
      deleted: totalDeleted,
      batches,
      hitBatchCap,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.warn('data_retention_table_sweep_failed', {
      table,
      cutoff: cutoff.toISOString(),
      error: message,
    });
    return {
      table,
      cutoffIso: cutoff.toISOString(),
      deleted: totalDeleted,
      batches,
      hitBatchCap,
      error: message,
    };
  }
}

export async function runDataRetentionSweep(
  options: DataRetentionSweepOptions = {},
): Promise<DataRetentionSweepReport> {
  const config = resolveDataRetentionConfig(options.config);
  const now = options.now ?? new Date();
  const dryRun = Boolean(options.dryRun);
  const startedAt = new Date();

  if (!config.enabled && !options.force) {
    const finishedAt = new Date();
    return {
      ok: true,
      skipped: true,
      dryRun,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
      totalDeleted: 0,
      tables: [],
    };
  }

  const prisma = options.prisma ?? (getPrisma() as unknown as DataRetentionPrismaLike);
  const { batchSize, maxBatchesPerTable: maxBatches, retentionDays } = config;
  const tables: DataRetentionTableResult[] = [];

  // 1. comments
  const commentsCutoff = computeCutoff(now, retentionDays.comments);
  tables.push(
    await sweepTableInBatches({
      table: 'comments',
      cutoff: commentsCutoff,
      batchSize,
      maxBatches,
      dryRun,
      findBatchIds: (take, skip) =>
        prisma.comment.findMany({
          where: { created_at: { lt: commentsCutoff } },
          orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
          select: { id: true },
          ...(skip > 0 ? { skip } : {}),
          take,
        }),
      deleteByIds: (ids) => prisma.comment.deleteMany({ where: { id: { in: ids } } }),
    }),
  );

  // 2. reply_jobs（仅清理终态行，保留 queued / manual_queue 活跃任务）
  const replyJobsCutoff = computeCutoff(now, retentionDays.replyJobs);
  tables.push(
    await sweepTableInBatches({
      table: 'reply_jobs',
      cutoff: replyJobsCutoff,
      batchSize,
      maxBatches,
      dryRun,
      findBatchIds: (take, skip) =>
        prisma.replyJob.findMany({
          where: {
            created_at: { lt: replyJobsCutoff },
            status: { in: [...TERMINAL_REPLY_JOB_STATUSES] },
          },
          orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
          select: { id: true },
          ...(skip > 0 ? { skip } : {}),
          take,
        }),
      deleteByIds: (ids) => prisma.replyJob.deleteMany({ where: { id: { in: ids } } }),
    }),
  );

  // 3. publish_logs（仅清理非 pending 终态记录）
  const publishLogsCutoff = computeCutoff(now, retentionDays.publishLogs);
  tables.push(
    await sweepTableInBatches({
      table: 'publish_logs',
      cutoff: publishLogsCutoff,
      batchSize,
      maxBatches,
      dryRun,
      findBatchIds: (take, skip) =>
        prisma.publishLog.findMany({
          where: {
            created_at: { lt: publishLogsCutoff },
            status: { not: 'pending' },
          },
          orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
          select: { id: true },
          ...(skip > 0 ? { skip } : {}),
          take,
        }),
      deleteByIds: (ids) => prisma.publishLog.deleteMany({ where: { id: { in: ids } } }),
    }),
  );

  // 4. comment_queue_backlogs（仅清理终态积压行，绝不触碰 pending_requeue）
  const backlogCutoff = computeCutoff(now, retentionDays.commentQueueBacklogs);
  tables.push(
    await sweepTableInBatches({
      table: 'comment_queue_backlogs',
      cutoff: backlogCutoff,
      batchSize,
      maxBatches,
      dryRun,
      findBatchIds: (take, skip) =>
        prisma.commentQueueBacklog.findMany({
          where: {
            updated_at: { lt: backlogCutoff },
            status: { in: [...TERMINAL_BACKLOG_STATUSES] },
          },
          orderBy: [{ updated_at: 'asc' }, { id: 'asc' }],
          select: { id: true },
          ...(skip > 0 ? { skip } : {}),
          take,
        }),
      deleteByIds: (ids) => prisma.commentQueueBacklog.deleteMany({ where: { id: { in: ids } } }),
    }),
  );

  // 5. operation_audit_logs
  const auditLogsCutoff = computeCutoff(now, retentionDays.operationAuditLogs);
  tables.push(
    await sweepTableInBatches({
      table: 'operation_audit_logs',
      cutoff: auditLogsCutoff,
      batchSize,
      maxBatches,
      dryRun,
      findBatchIds: (take, skip) =>
        prisma.operationAuditLog.findMany({
          where: { created_at: { lt: auditLogsCutoff } },
          orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
          select: { id: true },
          ...(skip > 0 ? { skip } : {}),
          take,
        }),
      deleteByIds: (ids) => prisma.operationAuditLog.deleteMany({ where: { id: { in: ids } } }),
    }),
  );

  // 6a. observability_events（常规非风控事件，强制 >= 7d 安全下界，绝不影响 SC4 / 24h readiness 窗口）
  const obsGeneralCutoff = computeCutoff(now, retentionDays.observabilityEventsGeneral);
  tables.push(
    await sweepTableInBatches({
      table: 'observability_events_general',
      cutoff: obsGeneralCutoff,
      batchSize,
      maxBatches,
      dryRun,
      findBatchIds: (take, skip) =>
        prisma.observabilityEvent.findMany({
          where: {
            created_at: { lt: obsGeneralCutoff },
            event_type: { notIn: [...ANTIRISK_EVENT_TYPES] },
            error_subclass: null,
          },
          orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
          select: { id: true },
          ...(skip > 0 ? { skip } : {}),
          take,
        }),
      deleteByIds: (ids) => prisma.observabilityEvent.deleteMany({ where: { id: { in: ids } } }),
    }),
  );

  // 6b. observability_events（超期风控事件，更长保留期 >= 14d，默认 60d）
  const obsAntiriskCutoff = computeCutoff(now, retentionDays.observabilityEventsAntirisk);
  tables.push(
    await sweepTableInBatches({
      table: 'observability_events_antirisk',
      cutoff: obsAntiriskCutoff,
      batchSize,
      maxBatches,
      dryRun,
      findBatchIds: (take, skip) =>
        prisma.observabilityEvent.findMany({
          where: {
            created_at: { lt: obsAntiriskCutoff },
            OR: [
              { event_type: { in: [...ANTIRISK_EVENT_TYPES] } },
              { error_subclass: { not: null } },
            ],
          },
          orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
          select: { id: true },
          ...(skip > 0 ? { skip } : {}),
          take,
        }),
      deleteByIds: (ids) => prisma.observabilityEvent.deleteMany({ where: { id: { in: ids } } }),
    }),
  );

  // 7. pet_actions（保留最近 keepRecentPetActions 条，清理更早且超期的动作历史；查询受保护 ID 失败时 fail-closed 跳过删除）
  const petActionsCutoff = computeCutoff(now, retentionDays.petActions);
  let protectedPetActionIds: number[] | null = null;
  let petActionsPreserveError: string | undefined;
  try {
    const recentRows = await prisma.petAction.findMany({
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      select: { id: true },
      take: config.keepRecentPetActions,
    });
    protectedPetActionIds = recentRows.map((row) => row.id);
  } catch (error) {
    petActionsPreserveError = error instanceof Error ? error.message : String(error);
    log.warn('data_retention_pet_actions_preserve_query_failed', {
      error: petActionsPreserveError,
    });
  }
  if (protectedPetActionIds === null) {
    tables.push({
      table: 'pet_actions',
      cutoffIso: petActionsCutoff.toISOString(),
      deleted: 0,
      batches: 0,
      hitBatchCap: false,
      error: petActionsPreserveError ?? 'preserve_query_failed',
    });
  } else {
    const safeProtectedPetActionIds = protectedPetActionIds;
    tables.push(
      await sweepTableInBatches({
        table: 'pet_actions',
        cutoff: petActionsCutoff,
        batchSize,
        maxBatches,
        dryRun,
        findBatchIds: (take, skip) =>
          prisma.petAction.findMany({
            where: {
              created_at: { lt: petActionsCutoff },
              ...(safeProtectedPetActionIds.length > 0 ? { id: { notIn: safeProtectedPetActionIds } } : {}),
            },
            orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
            select: { id: true },
            ...(skip > 0 ? { skip } : {}),
            take,
          }),
        deleteByIds: (ids) => prisma.petAction.deleteMany({ where: { id: { in: ids } } }),
      }),
    );
  }

  // 8. memory_items（companion:system 历史 companion_event 条目，保留最近 N 条与 latest 摘要；查询失败时 fail-closed 跳过删除）
  const companionHistoryCutoff = computeCutoff(now, retentionDays.companionMemoryHistory);
  let companionSpaceId: number | null = null;
  let protectedCompanionItemIds: number[] = [];
  let companionPreserveError: string | undefined;
  try {
    const companionSpace = await prisma.memorySpace.findUnique({
      where: { space_key: COMPANION_SYSTEM_SPACE_KEY },
      select: { id: true },
    });
    companionSpaceId = companionSpace?.id ?? null;
    if (companionSpaceId !== null) {
      const recentItems = await prisma.memoryItem.findMany({
        where: {
          space_id: companionSpaceId,
          content_type: 'companion_event',
          source: 'companion_action',
        },
        orderBy: [{ updated_at: 'desc' }, { id: 'desc' }],
        select: { id: true },
        take: config.keepRecentCompanionMemoryHistory,
      });
      protectedCompanionItemIds = recentItems.map((row) => row.id);
    }
  } catch (error) {
    companionPreserveError = error instanceof Error ? error.message : String(error);
    log.warn('data_retention_companion_space_lookup_failed', {
      error: companionPreserveError,
    });
  }
  if (companionPreserveError !== undefined) {
    tables.push({
      table: 'companion_memory_history',
      cutoffIso: companionHistoryCutoff.toISOString(),
      deleted: 0,
      batches: 0,
      hitBatchCap: false,
      error: companionPreserveError,
    });
  } else if (companionSpaceId !== null) {
    const targetSpaceId = companionSpaceId;
    tables.push(
      await sweepTableInBatches({
        table: 'companion_memory_history',
        cutoff: companionHistoryCutoff,
        batchSize,
        maxBatches,
        dryRun,
        findBatchIds: (take, skip) =>
          prisma.memoryItem.findMany({
            where: {
              space_id: targetSpaceId,
              content_type: 'companion_event',
              source: 'companion_action',
              updated_at: { lt: companionHistoryCutoff },
              ...(protectedCompanionItemIds.length > 0 ? { id: { notIn: protectedCompanionItemIds } } : {}),
            },
            orderBy: [{ updated_at: 'asc' }, { id: 'asc' }],
            select: { id: true },
            ...(skip > 0 ? { skip } : {}),
            take,
          }),
        deleteByIds: (ids) => prisma.memoryItem.deleteMany({ where: { id: { in: ids } } }),
      }),
    );
  } else {
    tables.push({
      table: 'companion_memory_history',
      cutoffIso: companionHistoryCutoff.toISOString(),
      deleted: 0,
      batches: 0,
      hitBatchCap: false,
    });
  }

  // 9. user_state（仅清理未开启冷却且长期未更新的陈旧行）
  const userStateCutoff = computeCutoff(now, retentionDays.userState);
  tables.push(
    await sweepTableInBatches({
      table: 'user_state',
      cutoff: userStateCutoff,
      batchSize,
      maxBatches,
      dryRun,
      findBatchIds: (take, skip) =>
        prisma.userState.findMany({
          where: {
            cooldown_enabled: false,
            updated_at: { lt: userStateCutoff },
          },
          orderBy: [{ updated_at: 'asc' }, { id: 'asc' }],
          select: { id: true },
          ...(skip > 0 ? { skip } : {}),
          take,
        }),
      deleteByIds: (ids) => prisma.userState.deleteMany({ where: { id: { in: ids } } }),
    }),
  );

  const finishedAt = new Date();
  const totalDeleted = tables.reduce((sum, entry) => sum + entry.deleted, 0);
  const ok = tables.every((entry) => !entry.error);

  const report: DataRetentionSweepReport = {
    ok,
    skipped: false,
    dryRun,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
    totalDeleted,
    tables,
  };

  if (totalDeleted > 0 || !ok) {
    log.info('data_retention_sweep_completed', {
      ok,
      dryRun,
      totalDeleted,
      durationMs: report.durationMs,
    });
  }

  return report;
}

export function startDataRetentionScheduler(
  options: DataRetentionSchedulerOptions = {},
): DataRetentionSchedulerHandle {
  const config = resolveDataRetentionConfig(options.sweepOptions?.config);
  const intervalSeconds = Math.max(
    60,
    Math.min(MAX_INTERVAL_SECONDS, Math.trunc(options.intervalSeconds ?? config.intervalSeconds)),
  );
  let inFlight: Promise<DataRetentionSweepReport> | null = null;
  let stopped = false;

  const triggerNow = async (): Promise<DataRetentionSweepReport> => {
    if (inFlight) {
      return inFlight;
    }
    inFlight = runDataRetentionSweep(options.sweepOptions)
      .then((report) => {
        options.onSweepComplete?.(report);
        return report;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };

  if (options.runOnStart && !stopped) {
    void triggerNow().catch((error: unknown) => {
      log.warn('data_retention_initial_sweep_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  const timer = setInterval(() => {
    if (stopped) {
      return;
    }
    void triggerNow().catch((error: unknown) => {
      log.warn('data_retention_scheduled_sweep_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }, intervalSeconds * 1000);
  timer.unref?.();

  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
    triggerNow,
  };
}
