import type {
  BilibiliDiagnostics,
  CompanionStateV2,
  ConnectionStatus,
  PlatformConnectionSnapshot,
} from '../server/contracts.js';
import {
  isPublishingReady,
  type DeliveryCapabilityMatrix,
  type ReadinessRouteDependencies,
} from './readiness-contracts.js';

export type DeliverySectionResult = {
  effectivePublishMode: string;
  deliveryCapablePublishMode: boolean;
  deliveryPathReady: boolean;
  deliveryCapabilities: DeliveryCapabilityMatrix;
  deliverySignals: Record<string, unknown>;
  deliveryBlockers: string[];
  deliveryReady: boolean;
};

export function evaluateDeliverySection(input: {
  deps: ReadinessRouteDependencies;
  bilibiliDiagnostics: BilibiliDiagnostics;
  redisStatus: ConnectionStatus;
  foundationBlockers: string[];
  compliancePassive: boolean;
}): DeliverySectionResult {
  const { deps, bilibiliDiagnostics, redisStatus, foundationBlockers, compliancePassive } = input;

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

  return {
    effectivePublishMode,
    deliveryCapablePublishMode,
    deliveryPathReady,
    deliveryCapabilities,
    deliverySignals,
    deliveryBlockers,
    deliveryReady,
  };
}

export function buildCompletionAndProductReadiness(input: {
  deps: ReadinessRouteDependencies;
  dbStatus: ConnectionStatus;
  redisStatus: ConnectionStatus;
  foundationReady: boolean;
  delivery: DeliverySectionResult;
  productReady: boolean;
  adminAccessConfigured: boolean;
  commentIngressAuthConfigured: boolean;
  gatewayAuthConfigured: boolean;
  credentialEncryptionKeyPresent: boolean;
  companionState: CompanionStateV2 | null;
  platformConnections: PlatformConnectionSnapshot[];
  platformStatusAvailable: boolean;
  petCoreReady: boolean;
  petCoreSignedOff: boolean;
  companionSurfaceReady: boolean;
  companionSurfaceSignedOff: boolean;
  dropCountThresholdExceeded: boolean;
  backoffActiveRateExceeded: boolean;
  passiveResponseViolationExceeded: boolean;
  threeLayerFlagsOn: boolean;
  behaviorAnomalyCountZero: boolean;
  authProbeHealthy: boolean;
  replyVisibilityHealthy: boolean;
}): {
  completionMatrix: Record<string, unknown>;
  productReadiness: Record<string, unknown>;
} {
  const {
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
  } = input;

  const dropCountWithinBudget = !dropCountThresholdExceeded;
  const adminAccessReady = adminAccessConfigured && commentIngressAuthConfigured && gatewayAuthConfigured;

  // HARD GUARDRAIL: passive_mode_active MUST remain { key: 'passive_mode_active', passed: true }
  // (informational compliance gate; KB entries/legacy-9e1bbdc1).
  const readinessGates: Array<{ key: string; passed: boolean }> = [
    { key: 'db_connected', passed: dbStatus.connected },
    { key: 'redis_connected', passed: redisStatus.connected },
    { key: 'admin_access_configured', passed: adminAccessReady },
    { key: 'publish_mode_delivery_capable', passed: delivery.deliveryCapablePublishMode },
    { key: 'worker_or_publish_path_ready', passed: delivery.deliveryPathReady },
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
      backend: delivery.deliveryReady && adminAccessConfigured ? 100 : 0,
      frontend_backend_loop: companionSurfaceSignedOff && delivery.deliveryReady ? 100 : 0,
      test: productReady ? 100 : 0,
      deploy: productReady ? 100 : 0,
    },
    evidence: {
      admin_static_assets: true,
      companion_static_assets: true,
      companion_state_v2: petCoreReady,
      protected_companion_actions: companionSurfaceSignedOff,
      production_auth_fail_closed: adminAccessReady,
      delivery_capabilities_ready: delivery.deliveryReady,
      external_platform_trials_gated: true,
    },
    readiness_gates: readinessGates,
    external_requirements: [
      'real Bilibili credentials and real-chain smoke for native publish promotion',
      'verified Douyin/QQ sidecar endpoints before external-platform trial signoff',
    ],
  };

  const externalPlatformTrials = platformConnections.filter((entry) => entry.platform !== 'bilibili');
  const activeExternalPlatformTrials = externalPlatformTrials.filter((entry) => entry.enabled);
  const connectedExternalPlatformTrials = activeExternalPlatformTrials.filter(
    (entry) => entry.status === 'connected' && (entry.rolloutControl?.enabled ?? true) && isPublishingReady(entry),
  );
  const bilibiliReferencePlatform = platformConnections.find((entry) => entry.platform === 'bilibili') ?? null;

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
      ready: delivery.deliveryReady,
      effective_publish_mode: delivery.effectivePublishMode,
      gateway_auth_configured: gatewayAuthConfigured,
      delivery_capability_blocker_count: delivery.deliveryCapabilities.blockers.length,
      delivery_blocker_count: delivery.deliveryBlockers.length,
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

  return { completionMatrix, productReadiness };
}
