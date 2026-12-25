import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { authorizeAdminRequestWithCookieFallback } from '../server/admin-auth.js';
import type { RuntimeSettings } from '../server/contracts.js';
import {
  getDefaultAdminReportingRouteServiceDeps,
  type AdminReportingRouteServiceDeps,
} from '../server/route-defaults.js';
import { parseEnvInt } from '../lib/env-parse.js';

export type AdminReportingRouteDependencies = {
  settings: RuntimeSettings;
  checkApiKey: (request: FastifyRequest, reply: FastifyReply, settings: RuntimeSettings) => boolean;
  parseAdminString: (value: unknown) => string | undefined;
  parseAdminLimit: (value: unknown, defaultValue: number, min: number, max: number) => number;
  parseAdminOffset: (value: unknown, defaultValue: number, min: number, max: number) => number;
  parseAdminBoolean: (value: unknown) => boolean | undefined;
  parseJsonRecord: (value: unknown) => Record<string, unknown>;
  getAuditLogDetail: (payload: Record<string, unknown>) => string | null;
  csvEscape: (value: string) => string;
  summarizeAdminAuditLogs: (input: {
    days: number;
    action?: string;
    ok?: boolean;
  }) => Promise<Record<string, unknown>> | Record<string, unknown>;
  normalizeAdminAuditSummaryPayload: (summary: Record<string, unknown>) => Record<string, unknown>;
  getObservabilitySummary: (input: {
    windowMinutes: number;
  }) => Promise<{ ok: boolean; summary: Record<string, unknown> }> | { ok: boolean; summary: Record<string, unknown> };
} & Partial<AdminReportingRouteServiceDeps>;

export function registerAdminReportingRoutes(app: FastifyInstance, deps: AdminReportingRouteDependencies): void {
  const resolveServices = (): AdminReportingRouteServiceDeps => ({
    ...getDefaultAdminReportingRouteServiceDeps(),
    ...(deps.countAuditLogs ? { countAuditLogs: deps.countAuditLogs } : {}),
    ...(deps.countAuditLogsSince ? { countAuditLogsSince: deps.countAuditLogsSince } : {}),
    ...(deps.countComments ? { countComments: deps.countComments } : {}),
    ...(deps.countObservabilityEventsBySubclass
      ? { countObservabilityEventsBySubclass: deps.countObservabilityEventsBySubclass }
      : {}),
    ...(deps.countReplyJobs ? { countReplyJobs: deps.countReplyJobs } : {}),
    ...(deps.countReplyJobsByStatus ? { countReplyJobsByStatus: deps.countReplyJobsByStatus } : {}),
    ...(deps.listAuditLogs ? { listAuditLogs: deps.listAuditLogs } : {}),
    ...(deps.listCommentDatesSince ? { listCommentDatesSince: deps.listCommentDatesSince } : {}),
    ...(deps.listJobDatesStatusSince ? { listJobDatesStatusSince: deps.listJobDatesStatusSince } : {}),
  });
  app.get('/api/admin/audit/summary', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const query = request.query as Record<string, unknown>;
    const response = await deps.summarizeAdminAuditLogs({
      days: deps.parseAdminLimit(query.days, 7, 1, 90),
      action: deps.parseAdminString(query.action),
      ok: deps.parseAdminBoolean(query.ok),
    });
    return reply.send({ ...deps.normalizeAdminAuditSummaryPayload(response), ok: true });
  });

  app.get('/api/admin/audit-logs/summary', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const query = request.query as Record<string, unknown>;
    const response = await deps.summarizeAdminAuditLogs({
      days: deps.parseAdminLimit(query.days, 7, 1, 90),
      action: deps.parseAdminString(query.action),
      ok: deps.parseAdminBoolean(query.ok),
    });
    return reply.send(response);
  });

  app.get('/api/admin/observability/summary', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const query = request.query as Record<string, unknown>;
    const windowMinutes = deps.parseAdminLimit(query.window_minutes, 60, 1, 1440);
    const response = await deps.getObservabilitySummary({ windowMinutes });
    return reply.send(response);
  });

  const handleListAuditLogsRoute = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const query = request.query as Record<string, unknown>;

    const where: Record<string, unknown> = {};
    const action = deps.parseAdminString(query.action);
    const okFilter = deps.parseAdminBoolean(query.ok);
    const targetId = deps.parseAdminLimit(query.target_id, -1, 0, Number.MAX_SAFE_INTEGER);
    const traceId = deps.parseAdminString(query.trace_id);
    if (action) where.action = action;
    if (okFilter !== undefined) where.ok = okFilter;
    if (targetId >= 0) where.target_id = targetId;

    const limit = deps.parseAdminLimit(query.limit, 200, 1, 5000);
    const offset = deps.parseAdminOffset(query.offset, 0, 0, 100000);

    const svc = resolveServices();
    let total: number;
    let items: Awaited<ReturnType<AdminReportingRouteServiceDeps['listAuditLogs']>>;

    if (traceId) {
      // IMP-H10: OperationAuditLog has no top-level trace_id column (trace_id is stored
      // inside serialized JSON payload). Filter via Prisma-valid `payload.contains` and
      // exact-match post-filter on parsed payload.trace_id to prevent Prisma 500 errors
      // and avoid substring false positives (e.g. trace-1 matching trace-10).
      where.payload = { contains: traceId };
      const candidates = await svc.listAuditLogs(where, { take: Math.min(offset + limit + 500, 10000) });
      const matched = candidates.filter((item) => {
        const payload = deps.parseJsonRecord(item.payload);
        return String(payload.trace_id ?? '').trim() === traceId;
      });
      total = matched.length;
      items = matched.slice(offset, offset + limit);
    } else {
      [total, items] = await Promise.all([
        svc.countAuditLogs(where),
        svc.listAuditLogs(where, { offset, take: limit }),
      ]);
    }

    return reply.send({
      ok: true,
      summary: { total, returned: items.length, limit },
      items: items.map((item) => {
        const payload = deps.parseJsonRecord(item.payload);
        return {
          id: item.id,
          action: item.action,
          target_type: item.target_type,
          target_id: item.target_id,
          ok: item.ok,
          status: String(payload.status ?? '').trim() || null,
          trace_id: String(payload.trace_id ?? '').trim() || null,
          detail: deps.getAuditLogDetail(payload),
          payload,
          created_at: item.created_at?.toISOString() ?? null,
        };
      }),
    });
  };

  app.get('/audit-logs', handleListAuditLogsRoute);
  app.get('/api/audit-logs', handleListAuditLogsRoute);
  app.get('/api/audit-log', handleListAuditLogsRoute);

  app.get('/export/audit-logs.csv', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const query = request.query as Record<string, unknown>;

    const where: Record<string, unknown> = {};
    const action = deps.parseAdminString(query.action);
    const okFilter = deps.parseAdminBoolean(query.ok);
    const targetId = deps.parseAdminLimit(query.target_id, -1, 0, Number.MAX_SAFE_INTEGER);
    const traceId = deps.parseAdminString(query.trace_id);
    if (action) where.action = action;
    if (okFilter !== undefined) where.ok = okFilter;
    if (targetId >= 0) where.target_id = targetId;
    if (traceId) where.payload = { contains: traceId };

    const limit = deps.parseAdminLimit(query.limit, 1000, 1, 5000);
    const rawItems = await resolveServices().listAuditLogs(where, { take: limit });
    const items = traceId
      ? rawItems.filter((item) => String(deps.parseJsonRecord(item.payload).trace_id ?? '').trim() === traceId)
      : rawItems;

    const header = 'id,action,target_type,target_id,ok,status,trace_id,payload,created_at';
    const rows = items.map((item) => {
      const payload = deps.parseJsonRecord(item.payload);
      return [
        item.id,
        deps.csvEscape(item.action),
        deps.csvEscape(item.target_type),
        item.target_id ?? '',
        item.ok,
        deps.csvEscape(String(payload.status ?? '')),
        deps.csvEscape(String(payload.trace_id ?? '')),
        deps.csvEscape(JSON.stringify(payload)),
        item.created_at?.toISOString() ?? '',
      ].join(',');
    });

    const csvBody = [header, ...rows].join('\n');
    const filename = `audit_logs_export_${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z.csv`;
    void reply.header('Content-Disposition', `attachment; filename="${filename}"`);
    return reply.type('text/csv').send(csvBody);
  });

  app.get('/audit-logs/summary', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const query = request.query as Record<string, unknown>;
    const days = deps.parseAdminLimit(query.days, 7, 1, 90);
    const action = deps.parseAdminString(query.action);
    const okFilter = deps.parseAdminBoolean(query.ok);

    const startUtc = new Date(Date.now() - days * 24 * 3600 * 1000);
    const where: Record<string, unknown> = { created_at: { gte: startUtc } };
    if (action) where.action = action;
    if (okFilter !== undefined) where.ok = okFilter;

    const svc = resolveServices();
    const auditSummaryLimit = parseEnvInt(process.env.DAILY_METRICS_LIMIT, 50000, 1, 200000);
    const [rawExactCount, items] = await Promise.all([
      svc.countAuditLogs(where),
      svc.listAuditLogs(where, { take: auditSummaryLimit }),
    ]);

    const byAction: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    const byResult = { ok: 0, failed: 0 };

    for (const item of items) {
      byAction[item.action] = (byAction[item.action] ?? 0) + 1;
      const payload = deps.parseJsonRecord(item.payload);
      const statusValue = String(payload.status ?? '').trim();
      if (statusValue) byStatus[statusValue] = (byStatus[statusValue] ?? 0) + 1;
      if (item.ok) byResult.ok++;
      else byResult.failed++;
    }

    const totalCount =
      typeof rawExactCount === 'number' && Number.isFinite(rawExactCount) ? rawExactCount : items.length;

    return reply.send({
      ok: true,
      days,
      totals: { audit_logs: totalCount },
      by_action: Object.fromEntries(Object.entries(byAction).sort()),
      by_status: Object.fromEntries(Object.entries(byStatus).sort()),
      by_result: byResult,
    });
  });

  const handleDailyMetricsRoute = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const query = request.query as Record<string, unknown>;
    const days = deps.parseAdminLimit(query.days, 7, 1, 60);
    const startUtc = new Date(Date.now() - days * 24 * 3600 * 1000);
    // PERF-003: 双 findMany 无数据依赖, Promise.all 并行化; 加 take env 守护上界防 OOM
    // (spec coding-conventions-012). 完整 SQL GROUP BY date 重构见 issue (复杂, 需 libsql 验证).
    const svc = resolveServices();
    const metricsLimit = parseEnvInt(process.env.DAILY_METRICS_LIMIT, 50000, 1, 200000);
    const [comments, jobs] = await Promise.all([
      svc.listCommentDatesSince(startUtc, metricsLimit),
      svc.listJobDatesStatusSince(startUtc, metricsLimit),
    ]);

    const commentsByDay: Record<string, number> = {};
    const grouped: Record<string, Record<string, number>> = {};
    const totalsByStatus: Record<string, number> = {};

    for (const comment of comments) {
      const dayKey = (comment.created_at ?? new Date()).toISOString().slice(0, 10);
      commentsByDay[dayKey] = (commentsByDay[dayKey] ?? 0) + 1;
    }

    for (const job of jobs) {
      const dayKey = (job.created_at ?? new Date()).toISOString().slice(0, 10);
      if (!grouped[dayKey]) grouped[dayKey] = {};
      const status = job.status;
      grouped[dayKey][status] = (grouped[dayKey][status] ?? 0) + 1;
      totalsByStatus[status] = (totalsByStatus[status] ?? 0) + 1;
    }

    const allDayKeys = [...new Set([...Object.keys(commentsByDay), ...Object.keys(grouped)])].sort();
    const items = allDayKeys.map((dayKey) => {
      const statusMap = grouped[dayKey] ?? {};
      const commentCount = commentsByDay[dayKey] ?? 0;
      const totalJobs = Object.values(statusMap).reduce((a, b) => a + b, 0);
      const publishedCount = statusMap.published ?? 0;
      const failedCount = statusMap.failed ?? 0;
      const skippedCount = statusMap.skipped ?? 0;

      return {
        date: dayKey,
        comments: commentCount,
        comment_count: commentCount,
        jobs: totalJobs,
        job_count: totalJobs,
        queued: statusMap.queued ?? 0,
        published: publishedCount,
        published_count: publishedCount,
        manual_queue: statusMap.manual_queue ?? 0,
        blocked: statusMap.blocked ?? 0,
        failed: failedCount,
        failed_count: failedCount,
        dedupe_skipped: statusMap.dedupe_skipped ?? 0,
        skipped: skippedCount,
        skipped_count: skippedCount,
        status_breakdown: Object.fromEntries(Object.entries(statusMap).sort()),
        total: totalJobs,
      };
    });

    return reply.send({
      ok: true,
      days,
      totals: totalsByStatus,
      items,
    });
  };

  app.get('/metrics/daily', handleDailyMetricsRoute);
  app.get('/api/metrics/daily', handleDailyMetricsRoute);

  app.get('/api/metrics/overview', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    // TASK-007: antirisk subclass aggregation (parallel to by_status). Mirrors the
    // Phase 1 main.ts eval groupBy precedent.
    const svc = resolveServices();
    const since24h = new Date(Date.now() - 24 * 3600 * 1000);
    const [totalJobs, totalComments, byStatus, byAntiriskSubclass] = await Promise.all([
      svc.countReplyJobs(),
      svc.countComments(),
      svc.countReplyJobsByStatus(),
      svc.countObservabilityEventsBySubclass(since24h),
    ]);

    return reply.send({
      ok: true,
      totals: { comments: totalComments, jobs: totalJobs },
      by_status: byStatus,
      by_antirisk_subclass: byAntiriskSubclass,
    });
  });

  app.get('/api/audit-logs/summary', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const query = request.query as Record<string, unknown>;
    const days = deps.parseAdminLimit(query.days, 7, 1, 90);
    const action = deps.parseAdminString(query.action);
    const okFilter = deps.parseAdminBoolean(query.ok);
    const since = new Date(Date.now() - days * 86400000);
    const svc = resolveServices();
    const total =
      action !== undefined || okFilter !== undefined
        ? await svc.countAuditLogs({
            created_at: { gte: since },
            ...(action !== undefined ? { action } : {}),
            ...(okFilter !== undefined ? { ok: okFilter } : {}),
          })
        : await svc.countAuditLogsSince(since);
    return reply.send({ ok: true, days, total });
  });
}
