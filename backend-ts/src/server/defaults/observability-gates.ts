import { getPrisma } from '../../lib/prisma.js';
import { parseEnvInt } from '../../lib/env-parse.js';
import { createLogger } from '../../lib/logger.js';
import { ensureTraceId, getSharedObservabilityDropCount, recordObservabilityEvent } from '../../services/observability.js';
import { getGroupCount } from '../normalizers.js';

const log = createLogger('observability-gates');

const CANONICAL_ANTIRISK_SUMMARY_EVENT_TYPES = [
  'antirisk_signal_detected',
  'reply_visibility_check',
  'account_alive_probe_failed',
];

export async function defaultGetObservabilitySummary(input: { windowMinutes: number }): Promise<{
  ok: boolean;
  summary: Record<string, unknown>;
}> {
  // G-002 / W1-02: online eval groupBy antirisk signal subclass using canonical signal events
  // (excluding derived `backoff_applied` rows so a single -352/-429 incident is not double-counted)
  // and cross-process shared observability drop count.
  const windowMs = Math.max(1, input.windowMinutes) * 60 * 1000;
  const since = new Date(Date.now() - windowMs);
  const prisma = getPrisma();
  const [bySubclassRows, dropCount] = await Promise.all([
    prisma.observabilityEvent.groupBy({
      by: ['error_subclass'],
      where: {
        created_at: { gte: since },
        event_type: { in: CANONICAL_ANTIRISK_SUMMARY_EVENT_TYPES },
        error_subclass: { not: null },
      },
      _count: { _all: true },
    }),
    getSharedObservabilityDropCount(),
  ]);

  const byErrorSubclass: Record<string, number> = {};
  for (const row of bySubclassRows) {
    const key = row.error_subclass;
    if (key) {
      byErrorSubclass[key] = getGroupCount(row._count);
    }
  }

  return {
    ok: true,
    summary: {
      window_minutes: input.windowMinutes,
      by_error_subclass: byErrorSubclass,
      observability_drop_count: dropCount,
    },
  };
}

// TASK-007: readiness antirisk signal derivations. These count ObservabilityEvent /
// PublishLog rows over rolling windows to drive the backoff_active_rate and
// passive_response_violation_count readiness gates. Each is awaitable from the
// readiness route; on DB error they resolve false (fail-open) so a transient DB blip
// does not flip the gate red without evidence — the drop_count gate (fail-closed on
// the in-memory counter) covers the DB-down case separately.

// backoff_active_rate threshold (0.3): when >30% of publish attempts in the last
// 600s hit a -352/-429 (backoff_applied), the gate flips red.
const BACKOFF_ACTIVE_RATE_THRESHOLD = 0.3;
// backoff window (600s) matches the behavior_anomaly cap so the rate reflects the
// full backoff-pressure window, not just the last minute.
const BACKOFF_ACTIVE_RATE_WINDOW_SECONDS = 600;

export async function defaultIsBackoffActiveRateExceeded(): Promise<boolean> {
  const prisma = getPrisma();
  const since = new Date(Date.now() - BACKOFF_ACTIVE_RATE_WINDOW_SECONDS * 1000);
  try {
    const [backoffAppliedCount, publishIntentCount] = await Promise.all([
      prisma.observabilityEvent.count({
        where: { event_type: 'backoff_applied', created_at: { gte: since } },
      }),
      // BUG-002 / W1-02: filter denominator to delivery-attempted statuses including
      // 'shadowbanned' (real API posts that were later confirmed invisible). Counting
      // manual_queue 'pending_review' rows would dilute real -352/-429 pressure.
      prisma.publishLog.count({
        where: { created_at: { gte: since }, status: { in: ['published', 'failed', 'shadowbanned'] } },
      }),
    ]);
    // W1-02 fail-closed: if backoff_applied fired despite 0 logged publish attempts in the
    // window, treat rate as exceeded rather than returning false green on div-by-zero.
    if (publishIntentCount === 0) return backoffAppliedCount > 0;
    const rate = backoffAppliedCount / publishIntentCount;
    return rate >= BACKOFF_ACTIVE_RATE_THRESHOLD;
  } catch (error) {
    // BUG-003: fail-closed on DB query error. The generic SELECT 1 ping (foundation gate)
    // can pass while these observability/publishLog queries fail (schema drift, row lock,
    // query timeout) — treating that as "no antirisk pressure" (green) masks real -352/-429
    // pressure. Mirror defaultIsBehaviorAnomalyCountZero: a query-level failure MUST flip red.
    log.warn('backoff_active_rate_derivation_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    // observability fix: readiness-gate DB 查询失败翻红 (fail-closed true) 但仅 log.warn 镜像,
    // 无 ObservabilityEvent — 运营无法从统一 observability 流追踪门控翻红原因. 补 fire-and-forget
    // event (readiness-red-without-event 反模式, H9 pattern). 非阻塞, 不影响 fail-closed 返回值.
    void recordObservabilityEvent({
      event_type: 'readiness_gate_error',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: {
        gate: 'backoff_active_rate',
        error: error instanceof Error ? error.message : String(error),
      },
    }).catch((err: unknown) => {
      log.warn('readiness_gate_error_event_record_failed', {
        gate: 'backoff_active_rate',
        error: err instanceof Error ? err.message : String(err),
      });
    });
    return true;
  }
}

// passive_response_gate reject-count threshold (10): when the C-layer rejects more
// than 10 comments in the window, the gate flips red.
const PASSIVE_RESPONSE_VIOLATION_THRESHOLD = 10;
// Window matches the readiness probe cadence (last 10 min of passive-response activity).
const PASSIVE_RESPONSE_VIOLATION_WINDOW_SECONDS = 600;

export async function defaultIsPassiveResponseViolationExceeded(): Promise<boolean> {
  const prisma = getPrisma();
  const since = new Date(Date.now() - PASSIVE_RESPONSE_VIOLATION_WINDOW_SECONDS * 1000);
  try {
    const rejectedCount = await prisma.observabilityEvent.count({
      where: {
        event_type: 'passive_response_gate',
        status: 'rejected',
        created_at: { gte: since },
      },
    });
    return rejectedCount >= PASSIVE_RESPONSE_VIOLATION_THRESHOLD;
  } catch (error) {
    // BUG-003: fail-closed on DB query error (mirrors backoff_active_rate + behavior_anomaly).
    log.warn('passive_response_violation_derivation_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    void recordObservabilityEvent({
      event_type: 'readiness_gate_error',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: {
        gate: 'passive_response_violation',
        error: error instanceof Error ? error.message : String(error),
      },
    }).catch((err: unknown) => {
      log.warn('readiness_gate_error_event_record_failed', {
        gate: 'passive_response_violation',
        error: err instanceof Error ? err.message : String(err),
      });
    });
    return true;
  }
}

// TASK-003/P3 SC4 gate: behavior_anomaly count within the rolling window MUST be zero.
// -352 behavior_anomaly is the high-severity subclass (cap 600s backoff). Any occurrence
// in the window blocks full real_publish. Queries ObservabilityEvent rows where
// event_type IN ['backoff_applied','antirisk_signal_detected'] AND error_subclass=
// 'behavior_anomaly' AND created_at >= now - BEHAVIOR_ANOMALY_WINDOW_SECONDS*1000.
// Fail-closed (returns false on DB error): SC4 is the hard full real_publish barrier,
// so a DB blip must NOT be assumed safe — unlike the backoff_active_rate /
// passive_response_violation gates which are soft signals (fail-open). The window
// default (86400s / 24h) is a conservative placeholder tunable by SME DD-03.
function resolveBehaviorAnomalyWindowSeconds(): number {
  return parseEnvInt(process.env.BEHAVIOR_ANOMALY_WINDOW_SECONDS, 86400, 60, 2_592_000);
}

export async function defaultIsBehaviorAnomalyCountZero(): Promise<boolean> {
  const prisma = getPrisma();
  const since = new Date(Date.now() - resolveBehaviorAnomalyWindowSeconds() * 1000);
  try {
    const count = await prisma.observabilityEvent.count({
      where: {
        event_type: { in: ['backoff_applied', 'antirisk_signal_detected'] },
        error_subclass: 'behavior_anomaly',
        created_at: { gte: since },
      },
    });
    return count === 0;
  } catch (error) {
    log.warn('behavior_anomaly_count_query_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    // observability fix: SC4 硬门 (real_publish barrier) DB 查询失败翻红 (fail-closed false) 但无
    // ObservabilityEvent — 最严重遗漏: DB blip 翻红阻止 real_publish 但运营无法从 observability 流
    // 追踪原因. 补 fire-and-forget event (readiness-red-without-event 反模式, H9 pattern).
    void recordObservabilityEvent({
      event_type: 'readiness_gate_error',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: {
        gate: 'behavior_anomaly_count',
        error: error instanceof Error ? error.message : String(error),
      },
    }).catch((err: unknown) => {
      log.warn('readiness_gate_error_event_record_failed', {
        gate: 'behavior_anomaly_count',
        error: err instanceof Error ? err.message : String(err),
      });
    });
    return false;
  }
}

// TASK-002/D1 gate: reply-visibility shadowbanned verdict count within the rolling window.
// A confirmed shadowbanned publish (ObservabilityEvent event_type='reply_visibility_check'
// AND error_subclass='shadowban') means the platform is silently swallowing replies — a
// sustained封号-grade signal. Fail-closed (returns false on ANY shadowbanned event in the
// window OR on DB error): mirrors isBehaviorAnomalyCountZero — a DB blip must NOT be assumed
// safe. probe_failed verdicts are NOT counted here (they record no antirisk signal, C-004
// fail-open), so a transient probe glitch cannot flip this red.
function resolveReplyVisibilityWindowSeconds(): number {
  return parseEnvInt(process.env.REPLY_VISIBILITY_WINDOW_SECONDS, 86400, 60, 2_592_000);
}

export async function defaultIsReplyVisibilityHealthy(): Promise<boolean> {
  const prisma = getPrisma();
  const since = new Date(Date.now() - resolveReplyVisibilityWindowSeconds() * 1000);
  try {
    const count = await prisma.observabilityEvent.count({
      where: {
        event_type: 'reply_visibility_check',
        error_subclass: 'shadowban',
        created_at: { gte: since },
      },
    });
    return count === 0;
  } catch (error) {
    log.warn('reply_visibility_count_query_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    // observability fix: reply_visibility gate DB 查询失败翻红 (fail-closed false) 但无 ObservabilityEvent
    // (readiness-red-without-event 反模式, H9 pattern). 注意: 此处 message 名与 publisher.ts 已修的
    // 'reply_visibility_check' record_failed 不同 — 此处是 isReplyVisibilityHealthy 门控 DB 查询 catch
    // (翻红 reply_visibility gate), publisher.ts:783 是发布侧探针记录失败. 补 fire-and-forget event.
    void recordObservabilityEvent({
      event_type: 'readiness_gate_error',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: {
        gate: 'reply_visibility_count',
        error: error instanceof Error ? error.message : String(error),
      },
    }).catch((err: unknown) => {
      log.warn('readiness_gate_error_event_record_failed', {
        gate: 'reply_visibility_count',
        error: err instanceof Error ? err.message : String(err),
      });
    });
    return false;
  }
}
