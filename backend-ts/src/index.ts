import type { FastifyInstance } from 'fastify';
import { createServer } from './main.js';
import { disconnectPrisma } from './lib/prisma.js';
import { MAX_INTERVAL_SECONDS, parseEnvInt } from './lib/env-parse.js';
import { createLogger } from './lib/logger.js';
import { closeSharedRuntimeState } from './lib/shared-runtime-state.js';
import { hydratePlatformControlStateFromSharedStore } from './platforms/control-state.js';
import { isEncryptionAvailable } from './services/credential-crypto.js';
import { rebuildBackoffFromDb } from './services/backoff-decision.js';
import { drainObservabilityBuffer } from './services/observability.js';
import { probeBilibiliAuthScheduler } from './services/probe-scheduler.js';
import { setStageReadyResolver } from './services/publisher.js';
import { threeLayerFlagsAllOn } from './services/three-layer-flags.js';
import { closeCommentEventQueue } from './server/comment-ingest.js';

const log = createLogger('server');

// ── 全局错误防护：防止未捕获异常导致进程静默崩溃 ──
process.on('unhandledRejection', (reason) => {
  log.error('[server] Unhandled rejection', reason);
});
process.on('uncaughtException', (error) => {
  log.error('[server] Uncaught exception', error);
  process.exit(1);
});

// ── 优雅关闭：排空在途请求、清理定时探针、刷盘观测缓冲、释放 Prisma 连接 ──
let shuttingDown = false;
let activeApp: FastifyInstance | null = null;
let probeTimer: ReturnType<typeof setInterval> | null = null;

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

async function gracefulShutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  const drainTimeoutMs = resolveShutdownDrainTimeoutMs();
  log.info(`[server] Received ${signal}, shutting down gracefully...`, {
    signal,
    drain_timeout_ms: drainTimeoutMs,
  });
  if (probeTimer) {
    clearInterval(probeTimer);
    probeTimer = null;
  }
  if (activeApp) {
    const rawServer = activeApp.server as
      | { closeIdleConnections?: () => void; closeAllConnections?: () => void }
      | undefined;
    rawServer?.closeIdleConnections?.();
    if (typeof activeApp.close === 'function') {
      try {
        await runBoundedShutdownStep(activeApp.close(), drainTimeoutMs, () => {
          log.warn('[server] Fastify close timed out, forcing remaining connections closed', {
            timeout_ms: drainTimeoutMs,
          });
          rawServer?.closeAllConnections?.();
        });
      } catch (error) {
        log.error('[server] Error closing Fastify server', error);
      }
    }
  }
  try {
    await runBoundedShutdownStep(closeCommentEventQueue(), drainTimeoutMs);
  } catch (error) {
    log.error('[server] Error closing comment event queue', error);
  }
  try {
    await runBoundedShutdownStep(drainObservabilityBuffer(), drainTimeoutMs);
  } catch (error) {
    log.error('[server] Error flushing observability buffer', error);
  }
  try {
    await runBoundedShutdownStep(closeSharedRuntimeState(), drainTimeoutMs);
  } catch (error) {
    log.error('[server] Error closing shared runtime state', error);
  }
  try {
    await runBoundedShutdownStep(disconnectPrisma(), drainTimeoutMs);
    log.info('[server] Prisma disconnected successfully');
  } catch (error) {
    log.error('[server] Error disconnecting Prisma', error);
  }
  process.exit(0);
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

async function start(): Promise<void> {
  if (!isEncryptionAvailable()) {
    log.error('[boot] CREDENTIAL_ENCRYPTION_KEY not configured');
    process.exit(1);
  }

  // W0-02 Gateway parity: register stage-ready resolver on API/Gateway startup (mirrors worker-main.ts)
  // so Gateway real_publish stage gate evaluates STAGE_REAL_PUBLISH_READY && threeLayerFlagsAllOn().
  setStageReadyResolver(() => process.env.STAGE_REAL_PUBLISH_READY === 'true' && threeLayerFlagsAllOn());

  const app = createServer();
  activeApp = app;
  const port = parseEnvInt(process.env.PORT, 8000, 1, 65535);
  const host = process.env.HOST ?? '0.0.0.0';

  void hydratePlatformControlStateFromSharedStore().catch((error) => {
    log.warn('control_state_hydrate_at_boot_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  });

  // A 层 backoff rebuild (TASK-004, F4): fire-and-forget so a slow/unavailable DB
  // does not block boot. The in-memory backoffMap starts empty and rebuilds
  // asynchronously; a brief window of no-backoff is acceptable because antirisk
  // signals will re-trigger applyBackoff at runtime (L1 risk mitigation).
  void rebuildBackoffFromDb().catch((error) => {
    log.error('backoff_rebuild_at_boot_failed', error);
  });

  // BUG-001 (readiness contract): the API server process serves /readiness, but
  // isAuthProbeHealthy() reads in-process module state (authProbeUnhealthy in
  // probe-scheduler.ts). Without scheduling the probe here, the API server's copy of that
  // state stays at its default (false → healthy) forever, so the auth_probe_healthy
  // readiness gate is permanently green on port 8000 even when the account is logged out.
  // Schedule probeBilibiliAuthScheduler in the API server too (mirrors worker-main.ts) so
  // each process maintains its own probe state. unref() keeps the timer from holding the
  // event loop open on its own.
  const probeIntervalSeconds = parseEnvInt(
    process.env.PROBE_AUTH_INTERVAL_SECONDS,
    3600,
    10,
    Math.min(86400, MAX_INTERVAL_SECONDS),
  );
  probeTimer = setInterval(() => {
    void probeBilibiliAuthScheduler().catch((error) => {
      log.error('probe_scheduler_failed', error);
    });
  }, probeIntervalSeconds * 1000);
  probeTimer.unref();

  // F5: setInterval does not fire until probeIntervalSeconds (default 1h) elapse, so without
  // an immediate first probe the API server's authProbeUnhealthy stays at its default (healthy)
  // for ~1h after boot — /readiness would false-green auth_probe_healthy even if the account is
  // already logged out. Fire one probe now (fire-and-forget, does not block app.listen) so the
  // module state reflects real account state on the first /readiness hit.
  void probeBilibiliAuthScheduler().catch((error) => {
    log.error('probe_scheduler_initial_failed', error);
  });

  await app.listen({ port, host });
}

start().catch((error) => {
  log.error('[server] Fatal boot error', error);
  process.exit(1);
});
