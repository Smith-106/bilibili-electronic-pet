/**
 * Observability services for tracing and event recording (W2-02 barrel).
 * Migrated from Python: app/services/observability.py
 *
 * BG-002 三件套：
 * - 签名 RecordObservabilityEventService = (...) => Promise<void>（调用方可选 await 或 fire-and-forget）
 * - ensureTraceId 用 crypto.randomUUID 替代 Math.random UUID（L9）
 * - 落库走模块级内存有界缓冲 + 128行/5s 批背景 flush（prisma.observabilityEvent.createMany），
 *   缓冲溢出 / flush 失败递增 dropCount，导出 getObservabilityDropCount() 供 readiness 派生
 *
 * 普通观测事件 fire-and-forget 不阻塞热路径；风控信号同步 await 路径由 TASK-003 落地。
 */

import { randomUUID } from 'node:crypto';
import { createLogger, emitStructuredLog } from '../lib/logger.js';
import type { EnsureTraceIdService, RecordObservabilityEventService, BuildLogContextService } from './interfaces.js';
import { prisma as getPrisma } from './db-queries.js';
import {
  OBSERVABILITY_BUFFER_CAPACITY,
  OBSERVABILITY_FLUSH_BATCH_SIZE,
  OBSERVABILITY_FLUSH_INTERVAL_MS,
  drainObservabilityBuffer,
  flushObservabilityBuffer,
  getObservabilityBufferSize,
  pushToBuffer,
  resetObservabilityBufferStateForTest,
  scheduleDropCountAlert,
  setDropCountAlertEmitter,
} from './observability-buffer.js';
import {
  getObservabilityDropCount,
  getSharedObservabilityDropCount,
  isDropCountThresholdExceeded,
  isSharedDropCountThresholdExceeded,
  recordDrop,
  resetDropBucketsForTest,
  resetObservabilityDropWindow,
} from './observability-drop-tracker.js';

const log = createLogger('observability');

export {
  OBSERVABILITY_BUFFER_CAPACITY,
  OBSERVABILITY_FLUSH_BATCH_SIZE,
  OBSERVABILITY_FLUSH_INTERVAL_MS,
  drainObservabilityBuffer,
  flushObservabilityBuffer,
  getObservabilityBufferSize,
  getObservabilityDropCount,
  getSharedObservabilityDropCount,
  isDropCountThresholdExceeded,
  isSharedDropCountThresholdExceeded,
  resetObservabilityDropWindow,
};

/**
 * Generate or ensure trace ID
 * Migrated from: app.services.observability.ensure_trace_id
 */
export const ensureTraceId: EnsureTraceIdService = (traceId?: string): string => {
  if (traceId && typeof traceId === 'string' && traceId.trim()) {
    return traceId.trim();
  }
  // L9: crypto.randomUUID replaces Math.random UUID
  return randomUUID();
};

/**
 * Reset drop count and buffer. Test-only helper; readiness probes should read
 * getObservabilityDropCount() instead.
 */
export function __resetObservabilityBufferForTest(): void {
  resetObservabilityBufferStateForTest();
  resetDropBucketsForTest();
}

/**
 * Record observability event — persists to database
 * Migrated from: app.services.observability.record_observability_event
 *
 * First landing point: structured JSON console.log (level:info) for immediate visibility.
 * Persistence: pushes into an in-memory bounded buffer; flushes via
 * prisma.observabilityEvent.createMany once 128 events accumulate or on the 5s timer.
 * Overflow / flush failure increments dropCount (exported via getObservabilityDropCount).
 */
export const recordObservabilityEvent: RecordObservabilityEventService = async (event) => {
  // First landing point: structured log for immediate operator visibility
  emitStructuredLog(
    'info',
    {
      message: `observability_event_${event.event_type}`,
      trace_id: event.trace_id,
      comment_id: event.comment_id || null,
      job_id: event.job_id || null,
      status: event.status || null,
      duration_ms: event.duration_ms || null,
      metadata: event.metadata || {},
    },
    'log',
  );

  pushToBuffer({
    event_type: event.event_type,
    trace_id: event.trace_id,
    comment_id: event.comment_id ?? null,
    job_id: event.job_id ?? null,
    status: event.status ?? null,
    duration_ms: event.duration_ms ?? null,
    event_metadata: JSON.stringify(event.metadata ?? {}),
  });
};

// Wire periodic drop-count alert back into the normal observation buffer path without circular imports.
setDropCountAlertEmitter((count, threshold) => {
  void recordObservabilityEvent({
    event_type: 'observability_drop_count',
    trace_id: ensureTraceId(),
    metadata: { count, threshold },
  }).catch((error: unknown) => {
    recordDrop(1);
    log.warn('observability_drop_count_alert_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  });
});

/**
 * Antirisk signal input. error_subclass is the subclass classifier
 * (-352 behavior_anomaly / -429 rate_limit / 'shadowban' for TASK-002 D1 reply
 * visibility probe shadowbanned verdicts per coding spec). persona_id is the
 * optional persona attribution.
 */
export type RecordAntiriskSignalInput = {
  event_type: string;
  trace_id: string;
  comment_id?: string | null;
  job_id?: number | null;
  status?: string | null;
  duration_ms?: number | null;
  metadata?: Record<string, unknown>;
  error_subclass: string;
  persona_id?: string | null;
};

/**
 * Record antirisk signal — synchronous fail-closed persistence (L3, BG-P1-001).
 *
 * Unlike recordObservabilityEvent (普通观测，内存有界缓冲 fire-and-forget),
 * antirisk signals (-352 behavior_anomaly / -429 rate_limit) MUST be persisted
 * synchronously via await prisma.observabilityEvent.create so they are never
 * dropped (LD-04 > LD-02, user ruling).
 */
export const recordAntiriskSignal = async (event: RecordAntiriskSignalInput): Promise<void> => {
  emitStructuredLog(
    'warn',
    {
      message: `antirisk_signal_${event.event_type}`,
      trace_id: event.trace_id,
      comment_id: event.comment_id || null,
      job_id: event.job_id || null,
      status: event.status || null,
      duration_ms: event.duration_ms || null,
      error_subclass: event.error_subclass,
      persona_id: event.persona_id || null,
      metadata: event.metadata || {},
    },
    'log',
  );

  const prisma = getPrisma();
  try {
    await prisma.observabilityEvent.create({
      data: {
        event_type: event.event_type,
        trace_id: event.trace_id,
        comment_id: event.comment_id ?? null,
        job_id: event.job_id ?? null,
        status: event.status ?? null,
        duration_ms: event.duration_ms ?? null,
        event_metadata: JSON.stringify(event.metadata ?? {}),
        error_subclass: event.error_subclass,
        persona_id: event.persona_id ?? null,
      },
    });
  } catch (error) {
    // Fail-closed containment: DB-down must NOT become an unhandledRejection escaping
    // publisher.ts's catch block. Account the lost signal into the rolling drop window
    // AND always emit an immediate critical structured alert on every synchronous antirisk
    // write failure (never wait for the 100-drop normal-buffer threshold).
    recordDrop(1);
    scheduleDropCountAlert();
    emitStructuredLog(
      'error',
      {
        module: 'observability',
        message: 'antirisk_signal_persist_failed',
        alert: true,
        severity: 'critical',
        event_type: event.event_type,
        trace_id: event.trace_id,
        error_subclass: event.error_subclass,
        persona_id: event.persona_id ?? null,
        drop_count: getObservabilityDropCount(),
        error: error instanceof Error ? error.message : String(error),
      },
      'error',
    );
  }
};

/**
 * Build log context for structured logging
 * Migrated from: app.services.observability.build_log_context
 */
export const buildLogContext: BuildLogContextService = (params) => {
  const context: Record<string, unknown> = {
    trace_id: params.trace_id,
  };

  if (params.comment_id !== undefined) {
    context.comment_id = params.comment_id;
  }
  if (params.job_id !== undefined) {
    context.job_id = params.job_id;
  }
  if (params.status !== undefined) {
    context.status = params.status;
  }
  if (params.error_type !== undefined) {
    context.error_type = params.error_type;
  }
  if (params.error_message !== undefined) {
    context.error_message = params.error_message;
  }

  for (const [key, value] of Object.entries(params)) {
    if (!['trace_id', 'comment_id', 'job_id', 'status', 'error_type', 'error_message'].includes(key)) {
      context[key] = value;
    }
  }

  return JSON.stringify(context);
};
