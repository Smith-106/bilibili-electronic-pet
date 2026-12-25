import type {
  BilibiliDiagnostics,
  CompanionStateV2,
  ConnectionStatus,
  PlatformConnectionSnapshot,
} from '../server/contracts.js';
import { createLogger } from '../lib/logger.js';
import {
  COMPLIANCE_CHECK_LOG_INTERVAL_MS,
  __resetComplianceCheckThrottleForTest,
  emitProbeError,
  recordComplianceModeCheck,
  resolveReadinessServices,
  type DeliveryCapabilityMatrix,
  type ReadinessRouteDependencies,
  type ReadinessSummary,
} from './readiness-contracts.js';
import { buildCompletionAndProductReadiness, evaluateDeliverySection } from './readiness-sections.js';

const log = createLogger('readiness');

export {
  COMPLIANCE_CHECK_LOG_INTERVAL_MS,
  __resetComplianceCheckThrottleForTest,
  type DeliveryCapabilityMatrix,
  type ReadinessRouteDependencies,
  type ReadinessSummary,
};

export async function evaluateFullReadiness(
  deps: ReadinessRouteDependencies,
  dbStatus: ConnectionStatus,
  redisStatus: ConnectionStatus,
  foundationBlockers: string[],
  foundationReady: boolean,
): Promise<Record<string, unknown>> {
  const svc = resolveReadinessServices(deps);
  const configStatus = deps.buildDefaultReadinessSummary(deps.settings);

  let bilibiliDiagnostics: BilibiliDiagnostics;
  if (dbStatus.connected) {
    try {
      bilibiliDiagnostics = await deps.buildBilibiliDiagnostics();
    } catch (error) {
      emitProbeError(svc, 'bilibili_diagnostics', error);
      bilibiliDiagnostics = {
        ...(await deps.defaultBilibiliDiagnostics(deps.settings)),
        ready: false,
        blocking_reasons: ['dependency:diagnostics_unavailable'],
      };
    }
  } else {
    bilibiliDiagnostics = await deps.defaultBilibiliDiagnostics(deps.settings);
  }

  const compliancePassive = svc.isCompliancePassive();
  const delivery = evaluateDeliverySection({
    deps,
    bilibiliDiagnostics,
    redisStatus,
    foundationBlockers,
    compliancePassive,
  });

  const productBlockers: string[] = [];
  const adminAccessConfigured = Boolean(deps.settings.apiKey?.trim() || deps.settings.adminSessionSecret?.trim());
  if (!adminAccessConfigured) {
    deps.addBlocker(productBlockers, 'admin_auth:unconfigured');
  }
  if (deps.settings.publicCompanionActionsEnabled === true) {
    deps.addBlocker(productBlockers, 'companion_actions:public_write_enabled');
  }
  const commentIngressAuthConfigured = Boolean(deps.settings.commentIngressToken?.trim());
  if (!commentIngressAuthConfigured) {
    deps.addBlocker(productBlockers, 'comment_ingress_auth:unconfigured');
  }

  let companionState: CompanionStateV2 | null = null;
  try {
    companionState = await deps.getCompanionStateV2();
  } catch (error) {
    emitProbeError(svc, 'companion_state', error);
    companionState = null;
  }

  let platformConnections: PlatformConnectionSnapshot[] = [];
  let platformStatusAvailable = true;
  try {
    const platformResponse = await deps.listPlatformConnections();
    platformConnections = Array.isArray(platformResponse.items) ? platformResponse.items : [];
  } catch (error) {
    emitProbeError(svc, 'platform_connections', error);
    platformStatusAvailable = false;
    deps.addBlocker(productBlockers, 'admin_control_plane:platform_status_unavailable');
  }

  const companionDegraded =
    companionState?.companion?.loopMode === 'Backend companion degraded' ||
    companionState?.companion?.adapterLabel === 'Backend degraded runtime';
  const petCoreReady = companionState?.version === 'v2' && !companionDegraded;
  const companionSurfaceReady = petCoreReady && Boolean(companionState?.companion.petName);
  const petCoreSignedOff = petCoreReady;
  const companionSurfaceSignedOff =
    companionSurfaceReady && adminAccessConfigured && deps.settings.publicCompanionActionsEnabled !== true;
  if (!petCoreSignedOff) {
    deps.addBlocker(productBlockers, 'pet_core:not_ready');
  }
  if (!companionSurfaceSignedOff) {
    deps.addBlocker(productBlockers, 'companion_surface:not_ready');
  }

  const gatewayAuthConfigured = Boolean(
    deps.settings.apiKey?.trim() && deps.settings.gatewayToken?.trim() && deps.settings.gatewayHmacSecret?.trim(),
  );
  if (!gatewayAuthConfigured) {
    deps.addBlocker(productBlockers, 'gateway_auth:unconfigured');
  }
  const credentialEncryptionKeyPresent = deps.isEncryptionAvailable();
  if (!credentialEncryptionKeyPresent) {
    deps.addBlocker(productBlockers, 'credential_encryption:not_configured');
  }

  const [
    dropCountThresholdExceeded,
    backoffActiveRateExceeded,
    passiveResponseViolationExceeded,
    behaviorAnomalyCountZero,
    authProbeHealthy,
    replyVisibilityHealthy,
  ] = await Promise.all([
    deps.isDropCountThresholdExceeded(),
    deps.isBackoffActiveRateExceeded(),
    deps.isPassiveResponseViolationExceeded(),
    deps.isBehaviorAnomalyCountZero(),
    deps.isAuthProbeHealthy(),
    deps.isReplyVisibilityHealthy(),
  ]);

  if (dropCountThresholdExceeded) {
    deps.addBlocker(productBlockers, 'antirisk:drop_count_threshold_exceeded');
  }
  if (backoffActiveRateExceeded) {
    deps.addBlocker(productBlockers, 'antirisk:backoff_active_rate_exceeded');
  }
  if (passiveResponseViolationExceeded) {
    deps.addBlocker(productBlockers, 'antirisk:passive_response_violation_count_exceeded');
  }
  const threeLayerFlagsOn = deps.threeLayerFlagsAllOn();
  if (!threeLayerFlagsOn) {
    deps.addBlocker(productBlockers, 'antirisk:three_layer_flags_all_on');
  }
  if (!behaviorAnomalyCountZero) {
    deps.addBlocker(productBlockers, 'antirisk:behavior_anomaly_count_zero');
  }
  if (!authProbeHealthy) {
    deps.addBlocker(productBlockers, 'antirisk:auth_probe_healthy');
  }
  if (!replyVisibilityHealthy) {
    deps.addBlocker(productBlockers, 'antirisk:reply_visibility_verified');
  }

  void recordComplianceModeCheck(svc, compliancePassive).catch((error: unknown) => {
    log.warn('compliance_mode_check_record_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  });

  const productReady = foundationReady && delivery.deliveryReady && productBlockers.length === 0;
  const { completionMatrix, productReadiness } = buildCompletionAndProductReadiness({
    deps,
    dbStatus,
    redisStatus,
    foundationReady,
    delivery,
    productReady,
    adminAccessConfigured,
    commentIngressAuthConfigured,
    gatewayAuthConfigured,
    credentialEncryptionKeyPresent,
    companionState,
    platformConnections,
    platformStatusAvailable,
    petCoreReady,
    petCoreSignedOff,
    companionSurfaceReady,
    companionSurfaceSignedOff,
    dropCountThresholdExceeded,
    backoffActiveRateExceeded,
    passiveResponseViolationExceeded,
    threeLayerFlagsOn,
    behaviorAnomalyCountZero,
    authProbeHealthy,
    replyVisibilityHealthy,
  });

  return {
    view: 'full',
    authenticated: true,
    database: dbStatus,
    redis: redisStatus,
    config: configStatus.config,
    publish: configStatus.publish,
    kill_switch: configStatus.kill_switch,
    public_companion_actions_enabled: configStatus.public_companion_actions_enabled,
    foundation_ready: foundationReady,
    delivery_ready: delivery.deliveryReady,
    foundation_blockers: foundationBlockers,
    delivery_blockers: delivery.deliveryBlockers,
    blocking_reasons: delivery.deliveryBlockers,
    delivery_capability_blockers: delivery.deliveryCapabilities.blockers,
    delivery_capabilities: delivery.deliveryCapabilities,
    delivery_signals: delivery.deliverySignals,
    bilibili_diagnostics: bilibiliDiagnostics,
    product_ready: productReady,
    product_blockers: productBlockers,
    completion_matrix: completionMatrix,
    product_readiness: productReadiness,
  };
}
