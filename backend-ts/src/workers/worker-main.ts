/**
 * Worker entry point
 * Runs BullMQ worker to process comment-event jobs
 * + Bilibili polling scheduler (replaces Celery Beat)
 *
 * Usage: node dist/workers/worker-main.js
 */

import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

import { disconnectPrisma } from '../lib/prisma.js';
import { MAX_INTERVAL_SECONDS, parseEnvBoolean, parseEnvInt } from '../lib/env-parse.js';
import { createLogger } from '../lib/logger.js';
import { closeSharedRuntimeState } from '../lib/shared-runtime-state.js';
import { hydratePlatformControlStateFromSharedStore } from '../platforms/control-state.js';
import { resolvePlatformPollingRuntime } from '../platforms/registry.js';
import { buildWorkerServices } from '../services/index.js';
import { hydrateRuntimeProfilesFromSharedStore } from '../services/runtime-profiles.js';
import { isEncryptionAvailable } from '../services/credential-crypto.js';
import { rebuildBackoffFromDb } from '../services/backoff-decision.js';
import { probeBilibiliAuthScheduler } from '../services/probe-scheduler.js';
import { pollAllVideos } from '../services/bilibili-poller.js';
import { startCommentBacklogReplayer } from '../services/backlog-replayer.js';
import { closeCommentEventQueue } from '../services/comment-ingest-pipeline.js';
import { startDataRetentionScheduler } from '../services/data-retention.js';
import { drainObservabilityBuffer, recordObservabilityEvent, ensureTraceId } from '../services/observability.js';
import { setStageReadyResolver } from '../services/publisher.js';
import { threeLayerFlagsAllOn } from '../services/three-layer-flags.js';
import { createCommentEventWorker } from './tasks/comment-event.task.js';

const log = createLogger('worker');

const QUEUE_NAME = 'comment-event';

// F3: worker healthcheck heartbeat window. /healthz is healthy when the worker is running
// AND a job completed within the last HEALTH_HEARTBEAT_MS ms (or no job has been processed
// yet but the worker is still running — covers idle-but-alive state).
const HEALTH_HEARTBEAT_MS = 30_000;
const HEALTH_PORT = 3100;

export function parseBoolean(value: string | undefined, defaultValue: boolean): boolean {
  return parseEnvBoolean(value, defaultValue);
}

export function parseInteger(value: string | undefined, defaultValue: number): number {
  return parseEnvInt(value, defaultValue, 1, MAX_INTERVAL_SECONDS, { overflow: 'clamp-max' });
}

function resolveShutdownDrainTimeoutMs(): number {
  return parseEnvInt(process.env.SHUTDOWN_DRAIN_TIMEOUT_MS, 10_000, 100, 60_000);
}

async function runBoundedShutdownStep(
  task: Promise<unknown>,
  timeoutMs: number,
  onTimeout?: () => void,
): Promise<void> {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<'timeout'>((resolve) => {
    timeoutId = setTimeout(() => {
      onTimeout?.();
      resolve('timeout');
    }, timeoutMs);
    if (typeof timeoutId.unref === 'function') {
      timeoutId.unref();
    }
  });
  try {
    await Promise.race([task, timeoutPromise]);
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }
}

export async function main(): Promise<void> {
  // ── boot guard：凭据加密 key 缺失则拒启动（fail-closed） ──
  if (!isEncryptionAvailable()) {
    log.error('[boot] CREDENTIAL_ENCRYPTION_KEY not configured');
    process.exit(1);
  }

  // ── 全局错误防护：防止未捕获异常导致进程静默崩溃 ──
  process.on('unhandledRejection', (reason) => {
    log.error('[worker] Unhandled rejection', reason);
  });
  process.on('uncaughtException', (error) => {
    log.error('[worker] Uncaught exception', error);
    // uncaughtException 后进程状态不可靠，安全退出
    process.exit(1);
  });

  log.info('[worker] Starting worker process...');

  void hydratePlatformControlStateFromSharedStore().catch((error) => {
    log.warn('worker_control_state_hydrate_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  });

  void hydrateRuntimeProfilesFromSharedStore().catch((error) => {
    log.warn('worker_runtime_profiles_hydrate_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  });

  // A 层 backoff rebuild (TASK-004, F4): fire-and-forget so a slow/unavailable DB
  // does not block boot. The in-memory backoffMap starts empty and rebuilds
  // asynchronously; a brief window of no-backoff is acceptable because antirisk
  // signals will re-trigger applyBackoff at runtime (L1 risk mitigation).
  void rebuildBackoffFromDb().catch((error) => {
    // OBS-002: boot-path backoff rebuild 失败原仅 console, drop_count 不增, 运营无流级信号.
    // 补 fire-and-forget event 使 boot DB 失败可追踪 (对齐 probe-scheduler pattern).
    void recordObservabilityEvent({
      event_type: 'worker_boot_backoff_rebuild_failed',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: { error: error instanceof Error ? error.message : String(error) },
    }).catch((err: unknown) => {
      log.warn('worker_boot_backoff_rebuild_failed_event_record_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
    log.error('worker_backoff_rebuild_at_boot_failed', error);
  });

  // L8/SC5: probeBilibiliAuth 周期调度 — 14 天观察期账号存活 observable。
  // Default 3600s (1h), tunable via PROBE_AUTH_INTERVAL_SECONDS. unref() so the timer
  // never keeps the event loop alive on its own (worker keeps itself alive via the
  // BullMQ worker + polling scheduler below). not_logged_in → fail-closed
  // recordAntiriskSignal + readiness auth_probe_healthy gate red.
  const probeIntervalSeconds = parseEnvInt(process.env.PROBE_AUTH_INTERVAL_SECONDS, 3600, 10, 86400);
  const probeTimer = setInterval(() => {
    void probeBilibiliAuthScheduler().catch((error) => {
      // OBS-002: probe scheduler wrapper catch 原仅 console (probe-scheduler 内部已发 event,
      // 但 worker 级调度 wrapper 失败无流级信号). 补 fire-and-forget event.
      void recordObservabilityEvent({
        event_type: 'worker_probe_scheduler_failed',
        trace_id: ensureTraceId(),
        status: 'failed',
        metadata: { error: error instanceof Error ? error.message : String(error) },
      }).catch((err: unknown) => {
        log.warn('worker_probe_scheduler_failed_event_record_failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
      log.error('probe_scheduler_failed', error);
    });
  }, probeIntervalSeconds * 1000);
  probeTimer.unref();

  const killSwitch = parseEnvBoolean(process.env.KILL_SWITCH, false);
  const roleProfileDefault = process.env.ROLE_PROFILE_DEFAULT || 'doro';

  const services = buildWorkerServices({
    killSwitch,
    roleProfileDefault,
  });

  // ISS-20260710-001 fix-landed: inject the stage-ready resolver so publisher's stage
  // gate reads a DI callback instead of process.env directly (cross-layer env coupling
  // removed). The resolver AND-gates the operator ACK env (STAGE_REAL_PUBLISH_READY,
  // set only when /readiness is fully green) with the live threeLayerFlagsAllOn() so a
  // stale ACK cannot blind-fly past a readiness flip — even if the operator forgets to
  // clear the env, any antirisk flag dropping blocks real_publish. publisher still
  // independently requires drop_count=0 (SC4 hard barrier, kept in publisher.ts).
  setStageReadyResolver(() => process.env.STAGE_REAL_PUBLISH_READY === 'true' && threeLayerFlagsAllOn());

  // Start the comment-event worker (Redis config handled internally)
  const worker = createCommentEventWorker(QUEUE_NAME, services);
  log.info(`[worker] Comment-event worker started (queue: ${QUEUE_NAME})`, { queue: QUEUE_NAME });

  // W1-01 / W1-03: bounded unref'd periodic backlog replay and data-retention schedulers
  const backlogReplayer = startCommentBacklogReplayer();
  const dataRetentionScheduler = startDataRetentionScheduler({ runOnStart: false });

  // L6/F3: functional healthcheck. Replaces the previous pgrep-based docker healthcheck
  // (which only verified the process existed, not that it was actually processing jobs).
  // /healthz returns 200 when worker.isRunning() AND lastCompletedAt is within
  // HEALTH_HEARTBEAT_MS (or no job has completed yet but worker is running — idle-alive).
  let lastCompletedAt: number | null = null;
  let activeJobStartedAt: number | null = null;
  const STUCK_JOB_MS = Math.max(HEALTH_HEARTBEAT_MS * 4, 120_000);
  // Reuse task-queue.ts:101 worker event hooks — register additional listeners on the
  // same EventEmitter (BullMQ Worker) to track active/completed/failed transitions.
  worker.on('active', () => {
    activeJobStartedAt = Date.now();
  });
  worker.on('completed', () => {
    lastCompletedAt = Date.now();
    activeJobStartedAt = null;
  });
  worker.on('failed', () => {
    // A failed job still proves the worker loop is alive (it picked up and processed a job).
    lastCompletedAt = Date.now();
    activeJobStartedAt = null;
  });

  const healthServer = createServer((req, res) => {
    if (req.url !== '/healthz') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'not_found' }));
      return;
    }
    const running = typeof worker.isRunning === 'function' ? worker.isRunning() : false;
    const now = Date.now();
    // IMP-H12: an idle worker (>30s since last completed job with no active job stuck) is
    // healthy — only flag unhealthy if worker stopped or an active job is stuck > STUCK_JOB_MS.
    const jobStuck = activeJobStartedAt !== null && now - activeJobStartedAt > STUCK_JOB_MS;
    const heartbeatFresh = running && !jobStuck;
    const healthy = running && heartbeatFresh;
    const body = {
      ok: healthy,
      worker_running: running,
      last_completed_at: lastCompletedAt,
      heartbeat_ms: HEALTH_HEARTBEAT_MS,
      heartbeat_fresh: heartbeatFresh,
    };
    res.writeHead(healthy ? 200 : 503, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  healthServer.on('error', (error) => {
    log.error('[worker] Health server error', error);
  });
  log.info(`[worker] Health server listening on :${HEALTH_PORT}/healthz`, { port: HEALTH_PORT });
  healthServer.listen(HEALTH_PORT);

  const closeHealthServer = async (timeoutMs: number): Promise<void> => {
    const serverWithConnections = healthServer as unknown as {
      closeIdleConnections?: () => void;
      closeAllConnections?: () => void;
    };
    serverWithConnections.closeIdleConnections?.();
    const closePromise = new Promise<void>((resolve) => {
      healthServer.close(() => resolve());
    });
    await runBoundedShutdownStep(closePromise, timeoutMs, () => {
      log.warn('[worker] Health server close timed out, forcing connections closed', {
        timeout_ms: timeoutMs,
      });
      serverWithConnections.closeAllConnections?.();
    });
  };

  // ── Bilibili polling scheduler via platform adapter registry ──
  const bilibiliPollingRuntime = resolvePlatformPollingRuntime('bilibili', process.env);
  const pollEnabled = bilibiliPollingRuntime.enabled;
  const pollIntervalSeconds = parseEnvInt(
    String(bilibiliPollingRuntime.intervalSeconds),
    300,
    1,
    MAX_INTERVAL_SECONDS,
    { overflow: 'clamp-max' },
  );

  let initialPollTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let inFlightPoll: Promise<void> | null = null;
  let shuttingDown = false;

  if (pollEnabled) {
    let polling = false;

    const runPoll = async (): Promise<void> => {
      if (shuttingDown) {
        return;
      }
      if (polling) {
        log.info('[worker] Bilibili poll already in progress, skipping');
        return;
      }
      polling = true;
      const pollPromise = (async () => {
        try {
          const result = await pollAllVideos();
          log.info(
            `[worker] Bilibili poll completed: ${result.videos} videos, ${result.events_injected} events injected`,
            { videos: result.videos, events_injected: result.events_injected },
          );
        } catch (error) {
          log.error('[worker] Bilibili poll failed', error);
          void recordObservabilityEvent({
            event_type: 'worker_poll_failed',
            trace_id: ensureTraceId(),
            status: 'failed',
            metadata: { error_class: error instanceof Error ? error.constructor.name : typeof error },
          }).catch(() => undefined);
        } finally {
          polling = false;
          inFlightPoll = null;
        }
      })();
      inFlightPoll = pollPromise;
      await pollPromise;
    };

    // Initial delay of 10s to let worker warm up
    const initialDelayMs = 10_000;
    log.info(
      `[worker] Bilibili polling scheduled every ${pollIntervalSeconds}s (initial delay: ${initialDelayMs / 1000}s)`,
      { interval_seconds: pollIntervalSeconds },
    );

    initialPollTimer = setTimeout(() => {
      initialPollTimer = null;
      // Run first poll immediately after delay
      void runPoll();

      // Schedule recurring polls
      pollTimer = setInterval(runPoll, pollIntervalSeconds * 1000);
    }, initialDelayMs);
  } else {
    log.info('[worker] Bilibili polling disabled (BILIBILI_POLL_ENABLED not set)');
  }

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    const drainTimeoutMs = resolveShutdownDrainTimeoutMs();
    clearInterval(probeTimer);
    backlogReplayer.stop();
    dataRetentionScheduler.stop();
    if (initialPollTimer) {
      clearTimeout(initialPollTimer);
      initialPollTimer = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    log.info(`[worker] Received ${signal}, shutting down gracefully...`, {
      signal,
      drain_timeout_ms: drainTimeoutMs,
    });

    await closeHealthServer(drainTimeoutMs);

    if (inFlightPoll) {
      await runBoundedShutdownStep(inFlightPoll, drainTimeoutMs, () => {
        log.warn('[worker] In-flight Bilibili poll did not finish before shutdown timeout', {
          timeout_ms: drainTimeoutMs,
        });
      });
    }

    try {
      await runBoundedShutdownStep(worker.close(), drainTimeoutMs, () => {
        log.warn('[worker] BullMQ worker close timed out', { timeout_ms: drainTimeoutMs });
      });
      log.info('[worker] Worker closed successfully');
    } catch (error) {
      log.error('[worker] Error closing worker', error);
    }

    try {
      await runBoundedShutdownStep(closeCommentEventQueue(), drainTimeoutMs);
    } catch (error) {
      log.error('[worker] Error closing comment event queue', error);
    }

    try {
      await runBoundedShutdownStep(drainObservabilityBuffer(), drainTimeoutMs);
    } catch (error) {
      log.error('[worker] Error flushing observability buffer', error);
    }

    try {
      await runBoundedShutdownStep(closeSharedRuntimeState(), drainTimeoutMs);
    } catch (error) {
      log.error('[worker] Error closing shared runtime state', error);
    }

    try {
      await runBoundedShutdownStep(disconnectPrisma(), drainTimeoutMs);
      log.info('[worker] Prisma disconnected successfully');
    } catch (error) {
      log.error('[worker] Error disconnecting Prisma', error);
    }

    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // Keep process alive
  await new Promise<void>(() => {});
}

const isDirectRun = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main().catch((error) => {
    log.error('[worker] Fatal error', error);
    process.exit(1);
  });
}
