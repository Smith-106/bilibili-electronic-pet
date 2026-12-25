import type { FastifyRequest } from 'fastify';
import type {
  BilibiliDiagnostics,
  CompanionStateV2,
  ConnectionStatus,
  PlatformConnectionSnapshot,
  RuntimeSettings,
} from '../server/contracts.js';
import {
  getDefaultReadinessRouteServiceDeps,
  type ReadinessRouteServiceDeps,
} from '../server/route-defaults.js';

export type DeliveryCapabilityMatrix = {
  blockers: string[];
  [key: string]: unknown;
};

export type ReadinessSummary = {
  config: Record<string, unknown>;
  publish: Record<string, unknown>;
  kill_switch: boolean;
  public_companion_actions_enabled: boolean;
};

export type ReadinessRouteDependencies = {
  settings: RuntimeSettings;
  checkDatabaseConnection: () => Promise<ConnectionStatus> | ConnectionStatus;
  checkRedisConnection: () => Promise<ConnectionStatus> | ConnectionStatus;
  buildBilibiliDiagnostics: () => Promise<BilibiliDiagnostics> | BilibiliDiagnostics;
  getCompanionStateV2: () => Promise<CompanionStateV2> | CompanionStateV2;
  listPlatformConnections: () =>
    | Promise<{ ok: boolean; items: PlatformConnectionSnapshot[] }>
    | { ok: boolean; items: PlatformConnectionSnapshot[] };
  buildDefaultReadinessSummary: (settings: RuntimeSettings) => ReadinessSummary;
  defaultBilibiliDiagnostics: (settings: RuntimeSettings) => Promise<BilibiliDiagnostics>;
  normalizePublishMode: (mode: string) => string;
  addBlocker: (target: string[], message: string) => void;
  buildDeliveryCapabilityMatrix: (
    settings: RuntimeSettings,
    diagnostics: BilibiliDiagnostics,
    effectivePublishMode: string,
  ) => DeliveryCapabilityMatrix;
  isEncryptionAvailable: () => boolean;
  isDropCountThresholdExceeded: () => Promise<boolean> | boolean;
  isBackoffActiveRateExceeded: () => Promise<boolean> | boolean;
  isPassiveResponseViolationExceeded: () => Promise<boolean> | boolean;
  threeLayerFlagsAllOn: () => boolean;
  isBehaviorAnomalyCountZero: () => Promise<boolean> | boolean;
  isAuthProbeHealthy: () => Promise<boolean> | boolean;
  isReplyVisibilityHealthy: () => Promise<boolean> | boolean;
  isComplianceModePassive?: () => boolean;
  isReadinessAuthenticated?: (request: FastifyRequest, settings: RuntimeSettings) => Promise<boolean> | boolean;
} & Partial<Pick<ReadinessRouteServiceDeps, 'ensureTraceId' | 'recordObservabilityEvent'>>;

/**
 * W2-02 (F4-1-10): Minimum interval between repeated `compliance_mode_check`
 * observability writes while the compliance mode remains unchanged (15 minutes).
 */
export const COMPLIANCE_CHECK_LOG_INTERVAL_MS = 15 * 60 * 1000;

let lastComplianceCheckLog: { passive: boolean; loggedAtMs: number } | null = null;

/**
 * Test-only reset helper for deterministic `compliance_mode_check` throttle testing.
 */
export function __resetComplianceCheckThrottleForTest(): void {
  lastComplianceCheckLog = null;
}

export function resolveReadinessServices(deps: ReadinessRouteDependencies): ReadinessRouteServiceDeps {
  const defaults = getDefaultReadinessRouteServiceDeps();
  return {
    isCompliancePassive: deps.isComplianceModePassive ?? defaults.isCompliancePassive,
    ensureTraceId: deps.ensureTraceId ?? defaults.ensureTraceId,
    recordObservabilityEvent: deps.recordObservabilityEvent ?? defaults.recordObservabilityEvent,
  };
}

export function isPublishingReady(snapshot: PlatformConnectionSnapshot): boolean {
  const publishCapability = snapshot.capabilities.find((entry) => entry.key === 'publish');
  return publishCapability?.status === 'available' || publishCapability?.status === 'partial';
}

export function emitProbeError(svc: ReadinessRouteServiceDeps, probe: string, error: unknown): void {
  void svc
    .recordObservabilityEvent({
      event_type: 'readiness_probe_error',
      trace_id: svc.ensureTraceId(),
      status: 'failed',
      metadata: {
        probe,
        error_class: error instanceof Error ? error.name : typeof error,
      },
    })
    .catch(() => {});
}

/**
 * Rate-limited `compliance_mode_check` audit event:
 * writes only when compliance mode transitions (`off` <-> `passive`) OR at most once per
 * `COMPLIANCE_CHECK_LOG_INTERVAL_MS` (15 minutes), preventing unbounded write amplification
 * from authenticated `/readiness` polling.
 */
export async function recordComplianceModeCheck(
  svc: ReadinessRouteServiceDeps,
  passive: boolean,
  nowMs = Date.now(),
): Promise<boolean> {
  if (
    lastComplianceCheckLog !== null &&
    lastComplianceCheckLog.passive === passive &&
    nowMs - lastComplianceCheckLog.loggedAtMs < COMPLIANCE_CHECK_LOG_INTERVAL_MS
  ) {
    return false;
  }

  lastComplianceCheckLog = { passive, loggedAtMs: nowMs };
  await svc.recordObservabilityEvent({
    event_type: 'compliance_mode_check',
    trace_id: svc.ensureTraceId(),
    status: passive ? 'passive' : 'off',
    metadata: { compliance_mode: passive ? 'passive' : 'off' },
  });
  return true;
}
