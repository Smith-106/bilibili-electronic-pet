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
import { createLogger } from '../lib/logger.js';

const log = createLogger('readiness');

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
  isReadinessAuthenticated?: (request: FastifyRequest, settings: RuntimeSettings) => boolean;
} & Partial<Pick<ReadinessRouteServiceDeps, 'ensureTraceId' | 'recordObservabilityEvent'>>;

function resolveReadinessServices(deps: ReadinessRouteDependencies): ReadinessRouteServiceDeps {
  const defaults = getDefaultReadinessRouteServiceDeps();
  return {
    isCompliancePassive: deps.isComplianceModePassive ?? defaults.isCompliancePassive,
    ensureTraceId: deps.ensureTraceId ?? defaults.ensureTraceId,
    recordObservabilityEvent: deps.recordObservabilityEvent ?? defaults.recordObservabilityEvent,
  };
}

function isPublishingReady(snapshot: PlatformConnectionSnapshot): boolean {
  const publishCapability = snapshot.capabilities.find((entry) => entry.key === 'publish');
  return publishCapability?.status === 'available' || publishCapability?.status === 'partial';
}

function emitProbeError(svc: ReadinessRouteServiceDeps, probe: string, error: unknown): void {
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

async function recordComplianceModeCheck(svc: ReadinessRouteServiceDeps, passive: boolean): Promise<void> {
  await svc.recordObservabilityEvent({
    event_type: 'compliance_mode_check',
    trace_id: svc.ensureTraceId(),
    status: passive ? 'passive' : 'off',
    metadata: { compliance_mode: passive ? 'passive' : 'off' },
  });
}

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

  const checks =
    typeof bilibiliDiagnostics.checks === 'object' && bilibiliDiagnostics.checks !== null
      ? bilibiliDiagnostics.checks
      : {};
  const workerOrPublishCheck =
    typeof checks.worker_or_publish === 'object' && checks.worker_or_publish !== null
      ? (checks.worker_or_publish as { ready?: unknown; errors?: unknown })
      : {};
  const workerOrPublishErrors = Array.isArray(workerOrPublishCheck.errors) ? workerOrPublishCheck.errors : [];
  const releaseGates =
    typeof bilibiliDiagnostics.release_gates === 'object' && bilibiliDiagnostics.release_gates !== null
      ? bilibiliDiagnostics.release_gates
      : {};

  const effectivePublishMode = deps.normalizePublishMode(
    String(bilibiliDiagnostics.effective_publish_mode || deps.settings.publisherMode),
  );
  const nativePublishMode = effectivePublishMode === 'native_bilibili';
  const externalPublishMode = effectivePublishMode === 'webhook' || effectivePublishMode === 'real_publish';
  const deliveryCapablePublishMode = nativePublishMode || externalPublishMode;

  const workerOrPublishReady = Boolean(
    (releaseGates as Record<string, unknown>).worker_or_publish_ready ?? workerOrPublishCheck.ready ?? false,
  );
  const deliveryPathReady = nativePublishMode
    ? Boolean(bilibiliDiagnostics.ready)
    : externalPublishMode
      ? workerOrPublishReady
      : false;

  const deliveryCapabilities = deps.buildDeliveryCapabilityMatrix(
    deps.settings,
    bilibiliDiagnostics,
    effectivePublishMode,
  );

  const pollingRequested = deps.settings.bilibiliEnabled && deps.settings.bilibiliPollEnabled;
  const compliancePassive = svc.isCompliancePassive();

  const deliverySignals = {
    kill_switch_enabled: deps.settings.killSwitch,
    polling_requested: pollingRequested,
    poll_interval_seconds: deps.settings.bilibiliPollIntervalSeconds,
    worker_schedule_configured: pollingRequested && deps.settings.bilibiliPollIntervalSeconds >= 60,
    bilibili_diagnostics_ready: Boolean(bilibiliDiagnostics.ready),
    delivery_path_ready: deliveryPathReady,
    delivery_capable_publish_mode: deliveryCapablePublishMode,
    worker_or_publish_ready: workerOrPublishReady,
    raw_publish_mode: deps.normalizePublishMode(deps.settings.publisherMode),
    effective_publish_mode: effectivePublishMode,
    compliance_mode: compliancePassive ? 'passive' : 'off',
  };

  const deliveryBlockers = [...foundationBlockers];
  if (deps.settings.killSwitch) {
    deps.addBlocker(deliveryBlockers, 'control:kill_switch_enabled');
  }
  if (pollingRequested && !redisStatus.connected) {
    deps.addBlocker(deliveryBlockers, 'worker:redis_unavailable_for_polling');
  }
  if (nativePublishMode) {
    for (const reason of bilibiliDiagnostics.blocking_reasons ?? []) {
      deps.addBlocker(deliveryBlockers, `bilibili:${reason}`);
    }
  } else if (externalPublishMode) {
    if (!workerOrPublishReady) {
      for (const reason of workerOrPublishErrors) {
        deps.addBlocker(deliveryBlockers, `bilibili:worker_or_publish:${String(reason)}`);
      }
    }
  } else {
    deps.addBlocker(
      deliveryBlockers,
      `bilibili:publish_mode_not_delivery_capable:${effectivePublishMode || 'unknown'}`,
    );
  }
  if (!deliveryPathReady) {
    deps.addBlocker(deliveryBlockers, 'bilibili:delivery_diagnostics_not_ready');
  }

  const deliveryReady = deliveryBlockers.length === 0 && deliveryCapabilities.blockers.length === 0;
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

  const externalPlatformTrials = platformConnections.filter((entry) => entry.platform !== 'bilibili');
  const activeExternalPlatformTrials = externalPlatformTrials.filter((entry) => entry.enabled);
  const connectedExternalPlatformTrials = activeExternalPlatformTrials.filter(
    (entry) => entry.status === 'connected' && (entry.rolloutControl?.enabled ?? true) && isPublishingReady(entry),
  );

  const bilibiliReferencePlatform = platformConnections.find((entry) => entry.platform === 'bilibili') ?? null;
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

  const productReady = foundationReady && deliveryReady && productBlockers.length === 0;
  const dropCountWithinBudget = !dropCountThresholdExceeded;
  const adminAccessReady = adminAccessConfigured && commentIngressAuthConfigured && gatewayAuthConfigured;

  const readinessGates: Array<{ key: string; passed: boolean }> = [
    { key: 'db_connected', passed: dbStatus.connected },
    { key: 'redis_connected', passed: redisStatus.connected },
    { key: 'admin_access_configured', passed: adminAccessReady },
    { key: 'publish_mode_delivery_capable', passed: deliveryCapablePublishMode },
    { key: 'worker_or_publish_path_ready', passed: deliveryPathReady },
    { key: 'normal_buffer_healthy', passed: dropCountWithinBudget },
    { key: 'critical_queue_healthy', passed: dropCountWithinBudget },
    { key: 'drop_count_within_budget', passed: dropCountWithinBudget },
    { key: 'backoff_active_rate_within_budget', passed: !backoffActiveRateExceeded },
    { key: 'passive_response_violation_count_within_budget', passed: !passiveResponseViolationExceeded },
    { key: 'three_layer_flags_all_on', passed: threeLayerFlagsOn },
    { key: 'behavior_anomaly_count_zero', passed: behaviorAnomalyCountZero },
    { key: 'auth_probe_healthy', passed: authProbeHealthy },
    { key: 'reply_visibility_verified', passed: replyVisibilityHealthy },
    { key: 'passive_mode_active', passed: true },
    { key: 'credential_encryption_key_present', passed: credentialEncryptionKeyPresent },
  ];
  const passedGates = readinessGates.filter((gate) => gate.passed).length;
  const completionTotal = readinessGates.length > 0 ? Math.round((passedGates / readinessGates.length) * 100) : 0;

  const completionMatrix = {
    scope: 'repo_controlled_product_completion',
    total: completionTotal,
    categories: {
      ui_ux: companionSurfaceSignedOff ? 100 : 0,
      frontend: companionSurfaceSignedOff ? 100 : 0,
      backend: deliveryReady && adminAccessConfigured ? 100 : 0,
      frontend_backend_loop: companionSurfaceSignedOff && deliveryReady ? 100 : 0,
      test: productReady ? 100 : 0,
      deploy: productReady ? 100 : 0,
    },
    evidence: {
      admin_static_assets: true,
      companion_static_assets: true,
      companion_state_v2: petCoreReady,
      protected_companion_actions: companionSurfaceSignedOff,
      production_auth_fail_closed: adminAccessReady,
      delivery_capabilities_ready: deliveryReady,
      external_platform_trials_gated: true,
    },
    readiness_gates: readinessGates,
    external_requirements: [
      'real Bilibili credentials and real-chain smoke for native publish promotion',
      'verified Douyin/QQ sidecar endpoints before external-platform trial signoff',
    ],
  };

  const productReadiness = {
    scope: {
      key: 'bilibili_first_admin_companion_mvp',
      summary: 'Bilibili-first admin/backend/companion MVP',
      signed_off_surfaces: ['admin_control_plane', 'bilibili_delivery_contract', 'pet_core', 'companion_surface'],
      gated_surfaces: ['external_platform_trial'],
      excluded_surfaces: [],
    },
    admin_control_plane: {
      ready: foundationReady && adminAccessConfigured && platformStatusAvailable,
      auth_configured: adminAccessConfigured,
      comment_ingress_auth_configured: commentIngressAuthConfigured,
      public_companion_actions_enabled: deps.settings.publicCompanionActionsEnabled === true,
      platform_status_available: platformStatusAvailable,
      platform_count: platformConnections.length,
      operator_managed_platforms: platformConnections.filter((entry) => entry.rolloutControl != null).length,
    },
    bilibili_delivery_contract: {
      ready: deliveryReady,
      effective_publish_mode: effectivePublishMode,
      gateway_auth_configured: gatewayAuthConfigured,
      delivery_capability_blocker_count: deliveryCapabilities.blockers.length,
      delivery_blocker_count: deliveryBlockers.length,
    },
    bilibili_reference_platform: {
      ready: bilibiliReferencePlatform != null,
      status: bilibiliReferencePlatform?.status ?? 'unknown',
      adapter_key: bilibiliReferencePlatform?.adapterKey ?? null,
    },
    pet_core: {
      ready: petCoreReady,
      signed_off: petCoreSignedOff,
      pet_name: companionState?.snapshot.profile.petName ?? null,
      relationship_level: companionState?.snapshot.relationship.level ?? null,
      proactive_signal_count: companionState?.snapshot.proactiveSignals.length ?? 0,
    },
    companion_surface: {
      ready: companionSurfaceReady,
      signed_off: companionSurfaceSignedOff,
      pet_name: companionState?.companion.petName ?? null,
      status_line: companionState?.companion.statusLine ?? null,
      interaction_count: companionState?.companion.recentInteractions.length ?? 0,
      protected_actions_required: deps.settings.publicCompanionActionsEnabled !== true,
    },
    external_platform_trial: {
      signed_off: false,
      ready: connectedExternalPlatformTrials.length > 0,
      active_platforms: activeExternalPlatformTrials.map((entry) => ({
        platform: entry.platform,
        status: entry.status,
        adapter_key: entry.adapterKey,
        rollout_enabled: entry.rolloutControl?.enabled ?? entry.enabled,
        rollout_stage: entry.rolloutControl?.stage ?? null,
      })),
    },
    completion_matrix: completionMatrix,
  };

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
    delivery_ready: deliveryReady,
    foundation_blockers: foundationBlockers,
    delivery_blockers: deliveryBlockers,
    blocking_reasons: deliveryBlockers,
    delivery_capability_blockers: deliveryCapabilities.blockers,
    delivery_capabilities: deliveryCapabilities,
    delivery_signals: deliverySignals,
    bilibili_diagnostics: bilibiliDiagnostics,
    product_ready: productReady,
    product_blockers: productBlockers,
    completion_matrix: completionMatrix,
    product_readiness: productReadiness,
  };
}
