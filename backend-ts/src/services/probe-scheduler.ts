/**
 * probeBilibiliAuth 周期调度 + 14 天存活断言/告警 (TASK-005, L8/L6/SC5).
 *
 * 背景：P3 预热 stage config + 信号驱动退出需要"14 天观察期账号存活 observable"。
 * worker-main.ts 启动后 setInterval 周期调用 probeBilibiliAuthScheduler()，
 * F2 默认 3600s (1h) 可配置 (PROBE_AUTH_INTERVAL_SECONDS)。timer.unref() 不阻止
 * 进程退出。
 *
 * not_logged_in 告警分支 (fail-closed 同步 await recordAntiriskSignal)：
 * - setAuthProbeUnhealthy(true) → isAuthProbeHealthy() 返回 false → readiness
 *   auth_probe_healthy gate 标红 (productBlocker `antirisk:auth_probe_healthy`)。
 * - 同步 await recordAntiriskSignal 写 ObservabilityEvent
 *   {event_type:'account_alive_probe_failed', error_subclass:'auth_not_logged_in'}。
 *   依据 L8/Spec：风控信号 MUST 同步持久化 (不可丢)，MUST NOT fire-and-forget。
 *
 * ok 分支：consecutiveHealthyProbes++ + lastHealthyProbeAt=new Date()，
 * isAuthProbeHealthy() 返回 true (readiness gate 绿)。
 *
 * 14 天存活断言器 (L6/DD-03)：
 * isWarmupSurvivalAsserted() = lastHealthyProbeAt !== null &&
 * consecutiveHealthyProbes >= MIN_HEALTHY_PROBES_FOR_WARMUP。
 * WARMUP_WINDOW_DAYS 默认 14 (上限固定)，MIN_HEALTHY_PROBES 保守占位待 SME+运营 调。
 */

import { probeBilibiliAuth } from './bilibili-client.js';
import { parseEnvBoolean, parseEnvInt } from '../lib/env-parse.js';
import { createLogger } from '../lib/logger.js';
import { getSharedJson, incrSharedCounter, setSharedJson } from '../lib/shared-runtime-state.js';
import { loadBilibiliRuntimeConfig } from './bilibili-runtime-config.js';
import { recordAntiriskSignal, recordObservabilityEvent, ensureTraceId } from './observability.js';
import { isCompliancePassive } from './compliance-mode.js';

const log = createLogger('probe-scheduler');
const PROBE_AUTH_STATE_KEY = 'probe:auth';
const PROBE_AUTH_LEASE_KEY = 'probe:auth:lease';

type PersistedAuthProbeState = {
  unhealthy: boolean;
  consecutiveHealthyProbes: number;
  lastHealthyProbeAt: string | null;
  firstHealthyProbeAt: string | null;
  updatedAt: string;
};

// 14 天观察期上限 (L6)：固定作上限 + 信号作提前退出条件。阈值 DD-03 待 SME+运营。
// SEC-003 fix: 下界校验 fail-closed — 非法值 (<1) 退回保守默认 14, 不允许 0/负值使窗口失效.
export const WARMUP_WINDOW_DAYS = parseEnvInt(process.env.WARMUP_WINDOW_DAYS, 14, 1, 365);

// 保守占位：14 天内最小连续健康 probe 次数才断言存活。DD-03 可调。
// SEC-003 fix: 下界校验 — 非法值 (<1 或 >1000) 退回默认 4.
const MIN_HEALTHY_PROBES_FOR_WARMUP = parseEnvInt(process.env.MIN_HEALTHY_PROBES_FOR_WARMUP, 4, 1, 1000);

const WARMUP_WINDOW_MS = WARMUP_WINDOW_DAYS * 24 * 60 * 60 * 1000;

// MAINT-003 note: authProbeUnhealthy 采用倒置语义 (true=不健康) 是历史遗留陷阱.
// 外部消费经正向 isAuthProbeHealthy() (= !authProbeUnhealthy), 模块内 setAuthProbeUnhealthy
// 是唯一写点. 重命名为正向 authProbeHealthy 会改 5+ 处调用 + readiness gate 已消费
// isAuthProbeHealthy(), 收益小风险中, 保留倒置 + 此注释消除陷阱.
let authProbeUnhealthy = false;
let consecutiveHealthyProbes = 0;
let lastHealthyProbeAt: Date | null = null;
// CORR-001 fix: 首次健康 probe 时间, 用于 14 天窗口下限校验 (consecutiveHealthyProbes 达标
// 且首次健康距今 >= WARMUP_WINDOW_DAYS 才断言存活, 避免 4h 连续 probe 提前满足 14 天观察期).
let firstHealthyProbeAt: Date | null = null;

/**
 * readiness gate callback：probeBilibiliAuth 是否健康。
 * not_logged_in (或最近一次 probe 失败) → false → readiness 标红。
 */
export function isAuthProbeHealthy(): boolean {
  return !authProbeUnhealthy;
}

function setAuthProbeUnhealthy(value: boolean): void {
  authProbeUnhealthy = value;
}

function persistAuthProbeState(): void {
  const probeIntervalSeconds = parseEnvInt(process.env.PROBE_AUTH_INTERVAL_SECONDS, 3600, 10, 86400);
  const ttlMs = Math.max(probeIntervalSeconds * 3, WARMUP_WINDOW_DAYS * 86_400, 86_400) * 1000;
  const snapshot: PersistedAuthProbeState = {
    unhealthy: authProbeUnhealthy,
    consecutiveHealthyProbes,
    lastHealthyProbeAt: lastHealthyProbeAt ? lastHealthyProbeAt.toISOString() : null,
    firstHealthyProbeAt: firstHealthyProbeAt ? firstHealthyProbeAt.toISOString() : null,
    updatedAt: new Date().toISOString(),
  };
  void setSharedJson(PROBE_AUTH_STATE_KEY, snapshot, ttlMs);
}

function applyRemoteAuthProbeState(remote: PersistedAuthProbeState, preserveEarliestWarmup: boolean): void {
  authProbeUnhealthy = remote.unhealthy;
  if (typeof remote.consecutiveHealthyProbes === 'number' && Number.isFinite(remote.consecutiveHealthyProbes)) {
    consecutiveHealthyProbes = preserveEarliestWarmup && !remote.unhealthy
      ? Math.max(consecutiveHealthyProbes, remote.consecutiveHealthyProbes)
      : remote.consecutiveHealthyProbes;
  }
  if (remote.lastHealthyProbeAt) {
    const parsed = new Date(remote.lastHealthyProbeAt);
    if (!Number.isNaN(parsed.getTime())) {
      if (!preserveEarliestWarmup || !lastHealthyProbeAt || parsed > lastHealthyProbeAt) {
        lastHealthyProbeAt = parsed;
      }
    }
  }
  if (remote.firstHealthyProbeAt && !remote.unhealthy) {
    const parsed = new Date(remote.firstHealthyProbeAt);
    if (!Number.isNaN(parsed.getTime())) {
      if (!preserveEarliestWarmup || !firstHealthyProbeAt || parsed < firstHealthyProbeAt) {
        firstHealthyProbeAt = parsed;
      }
    }
  } else if (remote.unhealthy) {
    firstHealthyProbeAt = null;
  }
}

async function hydrateAuthProbeStateFromSharedStore(): Promise<void> {
  const remote = await getSharedJson<PersistedAuthProbeState>(PROBE_AUTH_STATE_KEY);
  if (remote && typeof remote.unhealthy === 'boolean') {
    applyRemoteAuthProbeState(remote, true);
  }
}

async function acquireProbeCycleLease(): Promise<boolean> {
  const probeIntervalSeconds = parseEnvInt(process.env.PROBE_AUTH_INTERVAL_SECONDS, 3600, 10, 86400);
  const leaseTtlMs = Math.min(Math.max(Math.floor(probeIntervalSeconds * 500), 5_000), 60_000);
  const count = await incrSharedCounter(PROBE_AUTH_LEASE_KEY, 1, leaseTtlMs);
  // Fail-open when shared runtime store / Redis is unconfigured (count === null).
  if (count === null) {
    return true;
  }
  return count === 1;
}

/**
 * Cross-process auth probe health check (ISS-002): reads Redis shared state
 * written by either Worker or API probe schedulers, falling back to local state.
 */
export async function isAuthProbeHealthyShared(): Promise<boolean> {
  const remote = await getSharedJson<PersistedAuthProbeState>(PROBE_AUTH_STATE_KEY);
  if (remote && typeof remote.unhealthy === 'boolean') {
    applyRemoteAuthProbeState(remote, false);
    return !remote.unhealthy;
  }
  return !authProbeUnhealthy;
}

/**
 * 14 天存活断言器 (SC5/L6/DD-03)：lastHealthyProbeAt 非 null AND
 * consecutiveHealthyProbes >= MIN_HEALTHY_PROBES_FOR_WARMUP AND
 * 首次健康 probe 距今 >= WARMUP_WINDOW_DAYS (CORR-001 fix: 时间窗下限, 避免 4h
 * 连续 probe 提前满足 14 天观察期). 保守占位阈值, SME+运营 可调.
 *
 * 注: 本函数逻辑已正确消费 WARMUP_WINDOW_DAYS (非 dead export). 接入 readiness gate
 * 作退出信号判定待 DD-03 SME 裁决退出阈值后单独实现 (ARCH-003 二分裁决: 接入留 DD-03).
 */
export function isWarmupSurvivalAsserted(): boolean {
  if (lastHealthyProbeAt === null || firstHealthyProbeAt === null) {
    return false;
  }
  if (consecutiveHealthyProbes < MIN_HEALTHY_PROBES_FOR_WARMUP) {
    return false;
  }
  const elapsedMs = lastHealthyProbeAt.getTime() - firstHealthyProbeAt.getTime();
  return elapsedMs >= WARMUP_WINDOW_MS;
}

/**
 * 周期调度入口：loadBilibiliRuntimeConfig → probeBilibiliAuth → 分流。
 *
 * not_logged_in: setAuthProbeUnhealthy(true) + 同步 await recordAntiriskSignal
 * (fail-closed 风控信号，L8 不可丢) + console.error JSON 告警。
 *
 * ok: setAuthProbeUnhealthy(false) + consecutiveHealthyProbes++ +
 * lastHealthyProbeAt=new Date() + console.log info。
 *
 * 其他失败 (网络/probe_failed/http_*): setAuthProbeUnhealthy(true) 但不写
 * antirisk signal (非风控类账号状态信号)；仅 console.error 告警。
 */
export async function probeBilibiliAuthScheduler(): Promise<void> {
  // BILIBILI_ENABLED=false (不采集 bilibili 评论, 通常配合 webhook 发布模式) 时不依赖
  // bilibili 账号存活 — probe 跳过探活并保持 healthy, readiness auth_probe_healthy gate
  // 不红. BILIBILI_ENABLED=true (采集开) 时账号存活是采集前置, probe 照常探活, 失效即 red.
  // 这样 webhook-only 预发布环境无需有效 bilibili cookie 即可通过 strict smoke.
  //
  // COMPLIANCE_MODE='passive' (TASK-003, G3 ISS-001): 合规被动模式同样跳过主动探活 —
  // 主动探活 (周期性访问 Bilibili API 验证账号) 是主动行为, 被动模式下不实现. 复用同一
  // skip 分支语义 (setAuthProbeUnhealthy(false) 保持 healthy, readiness 不红), webhook
  // 被动响应不依赖账号存活探活.
  if (!parseEnvBoolean(process.env.BILIBILI_ENABLED, false) || isCompliancePassive()) {
    setAuthProbeUnhealthy(false);
    persistAuthProbeState();
    return;
  }

  // Hydrate persisted warmup clock (firstHealthyProbeAt / consecutiveHealthyProbes) so container
  // restarts do not wipe the 14-day survival window, then coordinate multi-process runs via lease.
  await hydrateAuthProbeStateFromSharedStore();
  const leaseAcquired = await acquireProbeCycleLease();
  if (!leaseAcquired) {
    await isAuthProbeHealthyShared();
    return;
  }

  const config = await loadBilibiliRuntimeConfig();
  if (!config) {
    setAuthProbeUnhealthy(true);
    persistAuthProbeState();
    // H6 fix: readiness-red-without-event — no_credential 仅 console 不持久化, 加 fire-and-forget
    // ObservabilityEvent 使 readiness red 有 event trail 可追溯 (非 antirisk 信号, 走 observation buffer).
    void recordObservabilityEvent({
      event_type: 'probe_scheduler_no_credential',
      trace_id: ensureTraceId(),
      status: 'no_credential',
    }).catch((error: unknown) => {
      log.warn('probe_scheduler_no_credential_event_record_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    log.error('probe_scheduler_no_credential');
    return;
  }

  const personaId = config.credentialName ?? null;
  const result = await probeBilibiliAuth(config);

  if (result.ok) {
    setAuthProbeUnhealthy(false);
    consecutiveHealthyProbes += 1;
    const now = new Date();
    lastHealthyProbeAt = now;
    // CORR-001: 记录首次健康 probe 时间作 14 天窗口下限基准 (断言器消费).
    if (firstHealthyProbeAt === null) {
      firstHealthyProbeAt = now;
    }
    persistAuthProbeState();
    log.info('probe_scheduler_healthy', {
      consecutive_healthy_probes: consecutiveHealthyProbes,
      persona_id: personaId,
    });
    return;
  }

  if (result.reason === 'not_logged_in') {
    // L8 fail-closed：风控信号 MUST 同步 await 持久化 (不可丢)。
    setAuthProbeUnhealthy(true);
    consecutiveHealthyProbes = 0;
    // CORR-001: 连续性中断重置 14 天窗口基准.
    firstHealthyProbeAt = null;
    persistAuthProbeState();
    log.error('probe_scheduler_not_logged_in', {
      persona_id: personaId,
    });
    await recordAntiriskSignal({
      event_type: 'account_alive_probe_failed',
      trace_id: ensureTraceId(),
      error_subclass: 'auth_not_logged_in',
      persona_id: personaId,
    });
    return;
  }

  // 其他失败分支：标红但不写 antirisk signal (非账号存活类信号)。
  setAuthProbeUnhealthy(true);
  consecutiveHealthyProbes = 0;
  // CORR-001: 连续性中断重置 14 天窗口基准.
  firstHealthyProbeAt = null;
  persistAuthProbeState();
  // SEC-002 fix: reason 归一化为枚举类别, 不泄露 Bilibili API 原始 message
  // (payload.message 可能含账号上下文; fetch error.message 可能含 URL 片段).
  // 已知枚举 (not_logged_in/http_*/api_error/probe_failed) 保留; 未知原始文本归一为 'api_error'.
  const rawReason = result.reason;
  const safeReason =
    rawReason === 'not_logged_in' ||
    rawReason === 'api_error' ||
    rawReason === 'probe_failed' ||
    (typeof rawReason === 'string' && rawReason.startsWith('http_'))
      ? rawReason
      : 'api_error';
  // H6 fix: readiness-red-without-event — probe_scheduler_failed 仅 console 不持久化, 加
  // fire-and-forget ObservabilityEvent 使 readiness red 有 event trail (非 antirisk 信号,
  // 探针失败 fail-open C-004, 走 observation buffer 非 recordAntiriskSignal 同步持久化路径).
  void recordObservabilityEvent({
    event_type: 'probe_scheduler_failed',
    trace_id: ensureTraceId(),
    status: safeReason,
    metadata: {
      persona_id: personaId,
      reason: safeReason,
    },
  }).catch((error: unknown) => {
    log.warn('probe_scheduler_failed_event_record_failed', {
      persona_id: personaId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
  log.error('probe_scheduler_failed', {
    reason: safeReason,
    persona_id: personaId,
  });
}

/**
 * 测试辅助：重置 probe scheduler 状态。仅在测试中使用。
 */
export function __resetProbeSchedulerForTest(): void {
  authProbeUnhealthy = false;
  consecutiveHealthyProbes = 0;
  lastHealthyProbeAt = null;
  firstHealthyProbeAt = null;
}
