/**
 * Barrel re-export for runtime settings, capability matrix, and Bilibili diagnostics defaults
 * (W2-02 decomposition). Preserves 100% of symbol exports for default-dependencies and `__mainTesting`.
 */

export {
  buildDefaultReadinessSummary,
  buildDefaultSettings,
  buildDeliveryCapabilityMatrix,
  createDeliveryCapability,
  type DeliveryCapability,
  type DeliveryCapabilityMatrix,
  type DeliveryCapabilityName,
  type DeliveryCapabilityStatus,
} from './runtime-settings-capabilities.js';

export {
  __resetBilibiliAuthProbeCacheForTest,
  computeBilibiliAuthProbeCacheKey,
  defaultBilibiliDiagnostics,
  defaultCheckDatabaseConnection,
  defaultCheckRedisConnection,
} from './bilibili-diagnostics-default.js';
