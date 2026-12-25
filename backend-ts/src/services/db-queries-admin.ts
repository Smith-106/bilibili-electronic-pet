/**
 * Admin listing and reporting aggregate queries.
 */

import type {
  Comment as PrismaComment,
  ReplyJob as PrismaReplyJob,
  PublishLog as PrismaPublishLog,
  OperationAuditLog as PrismaAuditLog,
} from '@prisma/client';
import { getPrisma } from '../lib/prisma.js';
import { parseEnvInt } from '../lib/env-parse.js';

export async function listComments(input: { offset: number; limit: number }): Promise<{ total: number; items: PrismaComment[] }> {
  const prisma = getPrisma();
  const [total, items] = await Promise.all([
    prisma.comment.count(),
    prisma.comment.findMany({ orderBy: { created_at: 'desc' }, skip: input.offset, take: input.limit }),
  ]);
  return { total, items };
}

export async function listReplyJobs(input: { offset: number; limit: number }): Promise<{ total: number; items: PrismaReplyJob[] }> {
  const prisma = getPrisma();
  const [total, items] = await Promise.all([
    prisma.replyJob.count(),
    prisma.replyJob.findMany({ orderBy: { created_at: 'desc' }, skip: input.offset, take: input.limit }),
  ]);
  return { total, items };
}

export async function listPublishLogs(input: {
  status?: string;
  offset: number;
  limit: number;
}): Promise<{ total: number; items: PrismaPublishLog[] }> {
  const prisma = getPrisma();
  const where: Record<string, unknown> = {};
  if (input.status) where.status = input.status;
  const [total, items] = await Promise.all([
    prisma.publishLog.count({ where }),
    prisma.publishLog.findMany({
      where,
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      skip: input.offset,
      take: input.limit,
    }),
  ]);
  return { total, items };
}

export async function countAuditLogs(where: Record<string, unknown>): Promise<number> {
  const prisma = getPrisma();
  return prisma.operationAuditLog.count({ where });
}

export async function listAuditLogs(
  where: Record<string, unknown>,
  options: { offset?: number; take?: number; orderBy?: boolean },
): Promise<PrismaAuditLog[]> {
  const prisma = getPrisma();
  return prisma.operationAuditLog.findMany({
    where,
    ...(options.orderBy === false ? {} : { orderBy: [{ created_at: 'desc' }, { id: 'desc' }] }),
    ...(options.offset !== undefined ? { skip: options.offset } : {}),
    ...(options.take !== undefined ? { take: options.take } : {}),
  });
}

export async function countComments(): Promise<number> {
  const prisma = getPrisma();
  return prisma.comment.count();
}

export async function countReplyJobs(): Promise<number> {
  const prisma = getPrisma();
  return prisma.replyJob.count();
}

export async function listCommentDatesSince(
  sinceUtc: Date,
  take: number,
  untilUtc?: Date,
): Promise<Array<{ created_at: Date | null }>> {
  const prisma = getPrisma();
  return prisma.comment.findMany({
    where: {
      created_at: untilUtc ? { gte: sinceUtc, lte: untilUtc } : { gte: sinceUtc },
    },
    select: { created_at: true },
    orderBy: { created_at: 'desc' },
    take,
  });
}

export async function listJobDatesStatusSince(
  sinceUtc: Date,
  take: number,
  untilUtc?: Date,
): Promise<Array<{ created_at: Date | null; status: string }>> {
  const prisma = getPrisma();
  return prisma.replyJob.findMany({
    where: {
      created_at: untilUtc ? { gte: sinceUtc, lte: untilUtc } : { gte: sinceUtc },
    },
    select: { created_at: true, status: true },
    orderBy: { created_at: 'desc' },
    take,
  });
}

export async function countReplyJobsByStatus(): Promise<Record<string, number>> {
  const prisma = getPrisma();
  const rows = await prisma.replyJob.groupBy({ by: ['status'], _count: true });
  const result: Record<string, number> = {};
  for (const row of rows) {
    const count = row._count as unknown;
    result[row.status] =
      typeof count === 'number' ? count : Number((count as { _all?: number } | undefined)?._all ?? 0);
  }
  return result;
}

export async function countObservabilityEventsBySubclass(sinceUtc: Date): Promise<Record<string, number>> {
  const prisma = getPrisma();
  const rows = await prisma.observabilityEvent.groupBy({
    by: ['error_subclass'],
    where: {
      event_type: {
        in: ['antirisk_signal_detected', 'reply_visibility_check', 'account_alive_probe_failed'],
      },
      created_at: { gte: sinceUtc },
      error_subclass: { not: null },
    },
    _count: { _all: true },
  });
  const result: Record<string, number> = {};
  for (const row of rows) {
    const count = row._count as unknown;
    const key = row.error_subclass;
    if (key) {
      result[key] = typeof count === 'number' ? count : Number((count as { _all?: number } | undefined)?._all ?? 0);
    }
  }
  return result;
}

export async function countAuditLogsSince(sinceUtc: Date): Promise<number> {
  const prisma = getPrisma();
  return prisma.operationAuditLog.count({ where: { created_at: { gte: sinceUtc } } });
}

export type UnifiedAuditLogSummary = {
  ok: true;
  days: number;
  total: number;
  ok_count: number;
  failed_count: number;
  totals: {
    audit_logs: number;
    ok: number;
    failed: number;
  };
  by_action: Record<string, number>;
  by_status: Record<string, number>;
  by_result: {
    ok: number;
    failed: number;
  };
};

function parseAuditPayloadStatus(raw: unknown): string {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return String((raw as Record<string, unknown>).status ?? '').trim();
  }
  if (typeof raw !== 'string' || !raw.trim()) {
    return '';
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return String((parsed as Record<string, unknown>).status ?? '').trim();
    }
    return '';
  } catch {
    return '';
  }
}

function readGroupCount(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (value && typeof value === 'object') {
    const all = (value as { _all?: unknown })._all;
    if (typeof all === 'number' && Number.isFinite(all)) {
      return all;
    }
  }
  return 0;
}

/**
 * 统一审计汇总聚合：基于 SQL COUNT(*) 与 groupBy(['action', 'ok']) 给出精确总数与分动作/成败计数，
 * 使 /api/admin/audit/summary、/api/admin/audit-logs/summary、/audit-logs/summary 与 /api/audit-logs/summary 口径一致。
 */
export async function summarizeAuditLogsWindow(input: {
  days: number;
  action?: string;
  ok?: boolean;
}): Promise<UnifiedAuditLogSummary> {
  const prisma = getPrisma();
  const startUtc = new Date(Date.now() - input.days * 24 * 3600 * 1000);
  const where: Record<string, unknown> = { created_at: { gte: startUtc } };
  if (input.action) {
    where.action = input.action;
  }
  if (input.ok !== undefined) {
    where.ok = input.ok;
  }

  const sampleLimit = parseEnvInt(process.env.DAILY_METRICS_LIMIT, 50_000, 1, 200_000);
  const hasGroupBy = typeof prisma.operationAuditLog.groupBy === 'function';

  const [rawCount, groupedRows, sampleRows] = await Promise.all([
    typeof prisma.operationAuditLog.count === 'function'
      ? prisma.operationAuditLog.count({ where })
      : Promise.resolve(undefined),
    hasGroupBy
      ? prisma.operationAuditLog.groupBy({
          by: ['action', 'ok'],
          where,
          _count: { _all: true },
        })
      : Promise.resolve(undefined),
    prisma.operationAuditLog.findMany({
      where,
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      take: sampleLimit,
    }),
  ]);

  const items = Array.isArray(sampleRows) ? sampleRows : [];
  const byAction: Record<string, number> = {};
  const byStatus: Record<string, number> = {};
  const byResult = { ok: 0, failed: 0 };

  if (Array.isArray(groupedRows)) {
    for (const row of groupedRows) {
      const count = readGroupCount(row._count);
      byAction[row.action] = (byAction[row.action] ?? 0) + count;
      if (row.ok) {
        byResult.ok += count;
      } else {
        byResult.failed += count;
      }
    }
    for (const item of items) {
      const statusValue = parseAuditPayloadStatus(item.payload);
      if (statusValue) {
        byStatus[statusValue] = (byStatus[statusValue] ?? 0) + 1;
      }
    }
  } else {
    for (const item of items) {
      byAction[item.action] = (byAction[item.action] ?? 0) + 1;
      const statusValue = parseAuditPayloadStatus(item.payload);
      if (statusValue) {
        byStatus[statusValue] = (byStatus[statusValue] ?? 0) + 1;
      }
      if (item.ok) {
        byResult.ok += 1;
      } else {
        byResult.failed += 1;
      }
    }
  }

  const groupedTotal = byResult.ok + byResult.failed;
  const exactTotal =
    typeof rawCount === 'number' && Number.isFinite(rawCount)
      ? rawCount
      : Array.isArray(groupedRows)
        ? groupedTotal
        : items.length;

  return {
    ok: true,
    days: input.days,
    total: exactTotal,
    ok_count: byResult.ok,
    failed_count: byResult.failed,
    totals: {
      audit_logs: exactTotal,
      ok: byResult.ok,
      failed: byResult.failed,
    },
    by_action: Object.fromEntries(Object.entries(byAction).sort()),
    by_status: Object.fromEntries(Object.entries(byStatus).sort()),
    by_result: byResult,
  };
}
