import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MIN_ANTIRISK_OBSERVABILITY_RETENTION_DAYS,
  MIN_OBSERVABILITY_RETENTION_DAYS,
  resolveDataRetentionConfig,
  runDataRetentionSweep,
  startDataRetentionScheduler,
  type DataRetentionPrismaLike,
} from '../src/services/data-retention.js';

const trackedEnvKeys = [
  'DATA_RETENTION_ENABLED',
  'DATA_RETENTION_DEFAULT_DAYS',
  'DATA_RETENTION_INTERVAL_SECONDS',
  'DATA_RETENTION_BATCH_SIZE',
  'DATA_RETENTION_MAX_BATCHES_PER_TABLE',
  'DATA_RETENTION_COMMENTS_DAYS',
  'DATA_RETENTION_REPLY_JOBS_DAYS',
  'DATA_RETENTION_PUBLISH_LOGS_DAYS',
  'DATA_RETENTION_BACKLOG_DAYS',
  'DATA_RETENTION_AUDIT_LOGS_DAYS',
  'DATA_RETENTION_OBSERVABILITY_DAYS',
  'DATA_RETENTION_ANTIRISK_OBSERVABILITY_DAYS',
  'DATA_RETENTION_PET_ACTIONS_DAYS',
  'DATA_RETENTION_PET_ACTIONS_KEEP_MIN',
  'DATA_RETENTION_COMPANION_HISTORY_DAYS',
  'DATA_RETENTION_COMPANION_HISTORY_KEEP_MIN',
  'DATA_RETENTION_USER_STATE_DAYS',
] as const;

const originalEnv = new Map<string, string | undefined>();

function createMockRetentionPrisma() {
  const makeTable = () => ({
    findMany: vi.fn(async () => [] as Array<{ id: number }>),
    deleteMany: vi.fn(async (args: { where: { id: { in: number[] } } }) => ({
      count: args.where.id.in.length,
    })),
  });

  const mock = {
    comment: makeTable(),
    replyJob: makeTable(),
    publishLog: makeTable(),
    commentQueueBacklog: makeTable(),
    operationAuditLog: makeTable(),
    observabilityEvent: makeTable(),
    petAction: makeTable(),
    memorySpace: {
      findUnique: vi.fn(async () => ({ id: 42 })),
    },
    memoryItem: makeTable(),
    userState: makeTable(),
  };

  return mock;
}

beforeEach(() => {
  for (const key of trackedEnvKeys) {
    originalEnv.set(key, process.env[key]);
    delete process.env[key];
  }
});

afterEach(() => {
  vi.useRealTimers();
  for (const key of trackedEnvKeys) {
    const prev = originalEnv.get(key);
    if (prev === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = prev;
    }
  }
});

describe('data retention service (W1-03)', () => {
  it('resolves bounded defaults and enforces SC4 observability retention floor', () => {
    process.env.DATA_RETENTION_OBSERVABILITY_DAYS = '1';
    process.env.DATA_RETENTION_ANTIRISK_OBSERVABILITY_DAYS = '2';

    const fromEnv = resolveDataRetentionConfig();
    expect(fromEnv.enabled).toBe(true);
    expect(fromEnv.batchSize).toBe(500);
    expect(fromEnv.maxBatchesPerTable).toBe(10);
    // 越界低值回退默认 30 / 60，绝不低于安全下界
    expect(fromEnv.retentionDays.observabilityEventsGeneral).toBeGreaterThanOrEqual(
      MIN_OBSERVABILITY_RETENTION_DAYS,
    );
    expect(fromEnv.retentionDays.observabilityEventsAntirisk).toBeGreaterThanOrEqual(
      MIN_ANTIRISK_OBSERVABILITY_RETENTION_DAYS,
    );

    const fromOverrides = resolveDataRetentionConfig({
      retentionDays: {
        observabilityEventsGeneral: 1,
        observabilityEventsAntirisk: 3,
      },
    });
    expect(fromOverrides.retentionDays.observabilityEventsGeneral).toBe(MIN_OBSERVABILITY_RETENTION_DAYS);
    expect(fromOverrides.retentionDays.observabilityEventsAntirisk).toBe(MIN_ANTIRISK_OBSERVABILITY_RETENTION_DAYS);
  });

  it('skips sweep when DATA_RETENTION_ENABLED=false unless force=true', async () => {
    process.env.DATA_RETENTION_ENABLED = 'false';
    const prisma = createMockRetentionPrisma();

    const skipped = await runDataRetentionSweep({
      prisma: prisma as unknown as DataRetentionPrismaLike,
    });
    expect(skipped.ok).toBe(true);
    expect(skipped.skipped).toBe(true);
    expect(skipped.totalDeleted).toBe(0);
    expect(prisma.comment.findMany).not.toHaveBeenCalled();

    const forced = await runDataRetentionSweep({
      prisma: prisma as unknown as DataRetentionPrismaLike,
      force: true,
    });
    expect(forced.ok).toBe(true);
    expect(forced.skipped).toBe(false);
    expect(prisma.comment.findMany).toHaveBeenCalled();
  });

  it('sweeps expired rows across append tables in bounded batches while preserving active records', async () => {
    const prisma = createMockRetentionPrisma();
    const now = new Date('2026-12-25T12:00:00.000Z');

    // comments: 2 full batches + hitBatchCap=true when maxBatchesPerTable=2 & batchSize=2
    prisma.comment.findMany
      .mockResolvedValueOnce([{ id: 1 }, { id: 2 }])
      .mockResolvedValueOnce([{ id: 3 }, { id: 4 }]);
    // replyJob: 1 terminal row
    prisma.replyJob.findMany.mockResolvedValueOnce([{ id: 10 }]);
    // publishLog: 2 non-pending rows
    prisma.publishLog.findMany.mockResolvedValueOnce([{ id: 20 }, { id: 21 }]);
    // backlog: 1 terminal row
    prisma.commentQueueBacklog.findMany.mockResolvedValueOnce([{ id: 30 }]);
    // auditLog: 1 expired row
    prisma.operationAuditLog.findMany.mockResolvedValueOnce([{ id: 40 }]);
    // observabilityEvent: 1st call general, 2nd call antirisk
    prisma.observabilityEvent.findMany
      .mockResolvedValueOnce([{ id: 50 }])
      .mockResolvedValueOnce([{ id: 51 }]);
    // petAction: 1st call protected recent IDs, 2nd call expired older rows
    prisma.petAction.findMany
      .mockResolvedValueOnce([{ id: 999 }])
      .mockResolvedValueOnce([{ id: 60 }]);
    // memoryItem: 1st call protected recent IDs, 2nd call expired older companion_event rows
    prisma.memoryItem.findMany
      .mockResolvedValueOnce([{ id: 888 }])
      .mockResolvedValueOnce([{ id: 70 }]);
    // userState: 1 stale non-cooldown row
    prisma.userState.findMany.mockResolvedValueOnce([{ id: 80 }]);

    const report = await runDataRetentionSweep({
      prisma: prisma as unknown as DataRetentionPrismaLike,
      now,
      config: {
        batchSize: 2,
        maxBatchesPerTable: 2,
      },
    });

    expect(report.ok).toBe(true);
    expect(report.skipped).toBe(false);
    expect(report.dryRun).toBe(false);
    expect(report.totalDeleted).toBe(14);
    expect(report.tables).toHaveLength(10);

    const commentsEntry = report.tables.find((entry) => entry.table === 'comments');
    expect(commentsEntry).toMatchObject({ deleted: 4, batches: 2, hitBatchCap: true });

    // 验证仅清理终态 reply_jobs / 非 pending publish_logs / 终态 backlogs / 非冷却 user_state
    expect(prisma.replyJob.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ['published', 'failed', 'skipped', 'dedupe_skipped', 'blocked'] },
        }),
      }),
    );
    expect(prisma.publishLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { not: 'pending' },
        }),
      }),
    );
    expect(prisma.commentQueueBacklog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: {
            in: [
              'recovered',
              'requeued',
              'completed',
              'dropped',
              'failed',
              'resolved',
              'dead_letter',
              'gated_out',
            ],
          },
        }),
      }),
    );
    expect(prisma.petAction.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { notIn: [999] },
        }),
      }),
    );
    expect(prisma.memoryItem.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          space_id: 42,
          content_type: 'companion_event',
          source: 'companion_action',
          id: { notIn: [888] },
        }),
      }),
    );
    expect(prisma.userState.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          cooldown_enabled: false,
        }),
      }),
    );
  });

  it('supports dryRun without calling deleteMany and isolates single-table failures', async () => {
    const prisma = createMockRetentionPrisma();
    prisma.comment.findMany.mockResolvedValueOnce([{ id: 1 }, { id: 2 }]);
    prisma.replyJob.findMany.mockRejectedValueOnce(new Error('sqlite_busy'));

    const report = await runDataRetentionSweep({
      prisma: prisma as unknown as DataRetentionPrismaLike,
      dryRun: true,
    });

    expect(report.dryRun).toBe(true);
    expect(report.ok).toBe(false);
    expect(report.totalDeleted).toBe(2);
    expect(prisma.comment.deleteMany).not.toHaveBeenCalled();
    expect(report.tables.find((entry) => entry.table === 'reply_jobs')?.error).toBe('sqlite_busy');
    expect(report.tables.find((entry) => entry.table === 'comments')?.deleted).toBe(2);
  });

  it('fails closed without deleting rows when recent-ID preservation queries fail (STD-003)', async () => {
    const prisma = createMockRetentionPrisma();
    prisma.petAction.findMany.mockRejectedValueOnce(new Error('pet_preserve_query_failed'));
    prisma.memorySpace.findUnique.mockRejectedValueOnce(new Error('space_lookup_failed'));

    const report = await runDataRetentionSweep({
      prisma: prisma as unknown as DataRetentionPrismaLike,
    });

    expect(report.ok).toBe(false);
    expect(prisma.petAction.deleteMany).not.toHaveBeenCalled();
    expect(prisma.memoryItem.deleteMany).not.toHaveBeenCalled();
    expect(report.tables.find((entry) => entry.table === 'pet_actions')).toMatchObject({
      deleted: 0,
      batches: 0,
      error: 'pet_preserve_query_failed',
    });
    expect(report.tables.find((entry) => entry.table === 'companion_memory_history')).toMatchObject({
      deleted: 0,
      batches: 0,
      error: 'space_lookup_failed',
    });
  });

  it('deduplicates concurrent triggerNow invocations in startDataRetentionScheduler', async () => {
    const prisma = createMockRetentionPrisma();
    const onSweepComplete = vi.fn();
    const handle = startDataRetentionScheduler({
      intervalSeconds: 3600,
      runOnStart: false,
      sweepOptions: {
        prisma: prisma as unknown as DataRetentionPrismaLike,
      },
      onSweepComplete,
    });

    try {
      const [first, second] = await Promise.all([handle.triggerNow(), handle.triggerNow()]);
      expect(first).toEqual(second);
      expect(onSweepComplete).toHaveBeenCalledTimes(1);
    } finally {
      handle.stop();
    }
  });
});
