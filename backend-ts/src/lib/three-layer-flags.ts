/**
 * TASK-003/P3 SC4 gate: antirisk three-layer flag aggregation (pure env predicate,
 * placed in lib/ so routes/, services/, and workers/ can share it without layer violations).
 */
export function threeLayerFlagsAllOn(): boolean {
  return (
    process.env.ANTIRISK_BACKOFF_ENABLED !== 'false' &&
    process.env.TIMING_ENGINE_ENABLED !== 'false' &&
    process.env.PASSIVE_RESPONSE_GATE_ENABLED !== 'false' &&
    process.env.ANTIRISK_C_RATE_LIMIT_ENABLED !== 'false'
  );
}
