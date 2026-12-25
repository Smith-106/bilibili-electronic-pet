import { createHash } from 'node:crypto';

import { checkDatabaseConnection } from '../../lib/prisma.js';
import { checkRedisConnection } from '../../lib/redis.js';
import { createLogger } from '../../lib/logger.js';
import {
  probeBilibiliAuth as probeBilibiliRuntimeAuth,
  type BilibiliAuthProbeResult,
} from '../../services/bilibili-client.js';
import { loadBilibiliRuntimeConfig, type BilibiliRuntimeConfig } from '../../services/bilibili-runtime-config.js';
import { isCompliancePassive } from '../../services/compliance-mode.js';
import { ensureTraceId, recordObservabilityEvent } from '../../services/observability.js';
import type { BilibiliDiagnostics, ConnectionStatus, RuntimeSettings } from '../contracts.js';
import { hasText } from '../normalizers.js';
import { normalizePublishMode } from '../runtime-platform.js';

const log = createLogger('publish-diagnostics');

const BILIBILI_AUTH_PROBE_CACHE_TTL_MS = 30_000;
let bilibiliAuthProbeCache: { key: string; expiresAt: number; result: BilibiliAuthProbeResult } | null = null;

export function __resetBilibiliAuthProbeCacheForTest(): void {
  bilibiliAuthProbeCache = null;
}

export function computeBilibiliAuthProbeCacheKey(
  credential: Pick<BilibiliRuntimeConfig, 'baseUrl' | 'credentialId' | 'sessdata' | 'biliJct' | 'buvid' | 'buvid4'>,
): string {
  return createHash('sha256')
    .update(
      `${credential.baseUrl}\0${credential.credentialId ?? 'env'}\0${credential.sessdata}\0${credential.biliJct}\0${credential.buvid}\0${credential.buvid4 ?? ''}`,
    )
    .digest('hex');
}

async function runCachedBilibiliAuthProbe(
  credential: BilibiliRuntimeConfig,
  probeFn: (config: BilibiliRuntimeConfig) => Promise<BilibiliAuthProbeResult> | BilibiliAuthProbeResult,
): Promise<BilibiliAuthProbeResult> {
  // Only cache the live default probe (custom test probes run directly) and never cache across credential rotation.
  if (probeFn !== probeBilibiliRuntimeAuth || process.env.NODE_ENV === 'test') {
    return probeFn(credential);
  }
  const cacheKey = computeBilibiliAuthProbeCacheKey(credential);
  const now = Date.now();
  if (bilibiliAuthProbeCache && bilibiliAuthProbeCache.key === cacheKey && bilibiliAuthProbeCache.expiresAt > now) {
    return bilibiliAuthProbeCache.result;
  }
  const result = await probeFn(credential);
  bilibiliAuthProbeCache = {
    key: cacheKey,
    expiresAt: now + BILIBILI_AUTH_PROBE_CACHE_TTL_MS,
    result,
  };
  return result;
}

export async function defaultBilibiliDiagnostics(
  settings: RuntimeSettings,
  probeBilibiliAuth: (
    config: BilibiliRuntimeConfig,
  ) => Promise<BilibiliAuthProbeResult> | BilibiliAuthProbeResult = probeBilibiliRuntimeAuth,
): Promise<BilibiliDiagnostics> {
  const compliancePassive = isCompliancePassive();
  const nativePublishEnabled = !compliancePassive && settings.bilibiliEnabled && settings.bilibiliPublishEnabled;
  const rawPublishMode = normalizePublishMode(settings.publisherMode);
  const effectivePublishMode = compliancePassive
    ? rawPublishMode === 'dry_run'
      ? 'dry_run'
      : 'webhook'
    : nativePublishEnabled
      ? 'native_bilibili'
      : rawPublishMode;
  const pollingWorkerEnabled = !compliancePassive && settings.bilibiliEnabled && settings.bilibiliPollEnabled;
  const bilibiliApiPublishEnabled =
    !compliancePassive && (effectivePublishMode === 'native_bilibili' || effectivePublishMode === 'real_publish');
  const webhookPublishEnabled = effectivePublishMode === 'webhook';
  const deliveryCapablePublishMode = bilibiliApiPublishEnabled || webhookPublishEnabled;
  const credential = compliancePassive ? null : await loadBilibiliRuntimeConfig();
  const credentialPresent = Boolean(credential);
  const credentialComplete = Boolean(credential?.sessdata && credential?.biliJct && credential?.buvid);
  const authRequired = !compliancePassive && (bilibiliApiPublishEnabled || pollingWorkerEnabled);
  const authProbe = compliancePassive
    ? { ok: false, reason: 'compliance_mode_passive' }
    : authRequired && credentialComplete && credential
      ? await runCachedBilibiliAuthProbe(credential, probeBilibiliAuth)
      : { ok: false, reason: 'no_active_credential' };
  const realAuthReady = authRequired ? authProbe.ok : false;
  const webhookConfigured = webhookPublishEnabled ? hasText(process.env.PUBLISHER_WEBHOOK_URL) : false;
  const workerPathReady = pollingWorkerEnabled ? realAuthReady : false;
  const publishPathReady = webhookPublishEnabled
    ? webhookConfigured
    : bilibiliApiPublishEnabled
      ? realAuthReady
      : false;
  const workerOrPublishReady = workerPathReady || publishPathReady;
  const dependencyReady = webhookPublishEnabled ? workerOrPublishReady : true;
  const authErrors =
    authRequired && !realAuthReady
      ? [credentialComplete ? 'credential_validation_failed' : 'no active credential']
      : [];
  // observability L10: auth probe 失败 (credential_validation_failed / no_active_credential) 原只塞
  // 返回值的 blocking_reasons, 模块内 0 event — credential 失效 (cookie 过期) 是高严重度信号,
  // 应同步进 observability 流供在线 eval 与告警, 非只等 readiness route pull. fire-and-forget 非阻塞.
  if (authErrors.length > 0) {
    void recordObservabilityEvent({
      event_type: 'bilibili_auth_probe_failed',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: {
        reason: authProbe.ok ? null : authProbe.reason,
        credential_complete: credentialComplete,
        auth_required: authRequired,
      },
    }).catch((error: unknown) => {
      log.warn('bilibili_auth_probe_failed_event_record_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
  const configErrors =
    webhookPublishEnabled && !webhookConfigured && !workerPathReady ? ['webhook_not_configured'] : [];
  const diagnosticsReady = authRequired ? realAuthReady : publishPathReady;
  const blockingReasons = [
    ...configErrors.map((reason) => `publish:${reason}`),
    ...authErrors.map((reason) => `auth:${reason}`),
  ];
  const preReleaseRealChainReady =
    effectivePublishMode === 'native_bilibili' && nativePublishEnabled && realAuthReady && dependencyReady;

  return {
    ready: diagnosticsReady,
    blocking_reasons: blockingReasons,
    effective_publish_mode: effectivePublishMode,
    checks: {
      config: { ready: configErrors.length === 0, errors: configErrors },
      auth: { ready: !authRequired || realAuthReady, errors: authErrors },
      worker_or_publish: {
        ready: workerOrPublishReady,
        errors: [...configErrors, ...authErrors],
      },
    },
    release_gates: {
      worker_or_publish_ready: workerOrPublishReady,
      native_publish_enabled: nativePublishEnabled,
      credential_present: credentialPresent,
      credential_complete: credentialComplete,
      real_auth_ready: realAuthReady,
      dependency_ready: dependencyReady,
      delivery_capable_publish_mode: deliveryCapablePublishMode,
      effective_publish_mode: effectivePublishMode,
      blocking_reasons: blockingReasons,
      pre_release_real_chain_ready: preReleaseRealChainReady,
    },
    signals: {
      raw_publish_mode: rawPublishMode,
      effective_publish_mode: effectivePublishMode,
      native_publish_enabled: nativePublishEnabled,
      polling_worker_enabled: pollingWorkerEnabled,
      credential_present: credentialPresent,
      credential_complete: credentialComplete,
      auth_probe_reason: compliancePassive
        ? 'compliance_mode_passive'
        : authRequired
          ? authProbe.reason
          : 'not_required',
      compliance_mode: compliancePassive ? 'passive' : 'off',
      publish_mode_config_ready: configErrors.length === 0,
      delivery_capable_publish_mode: deliveryCapablePublishMode,
      webhook_configured: webhookConfigured,
      real_auth_ready: realAuthReady,
      pre_release_real_chain_ready: preReleaseRealChainReady,
    },
  };
}

export async function defaultCheckDatabaseConnection(): Promise<ConnectionStatus> {
  // H4 fix: 委派给 lib/prisma.ts 的 checkDatabaseConnection — entry 不再越层直接 $queryRawUnsafe.
  return checkDatabaseConnection();
}

export async function defaultCheckRedisConnection(): Promise<ConnectionStatus> {
  // H4 fix: 委派给 lib/redis.ts 的 checkRedisConnection — entry 不再越层直接 new Redis().
  return checkRedisConnection();
}
