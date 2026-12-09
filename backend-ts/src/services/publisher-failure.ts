/**
 * Canonical publish failure normalization, antirisk subclass classification,
 * and simulated mock parsing shared by Gateway HTTP and Worker publish engines (ISS-001).
 */

import type { NormalizedFailureReason } from '../domain/publish/types.js';

export const STANDARD_PUBLISH_FAILURE_REASONS = new Set([
  'timeout',
  '5xx',
  'auth',
  'invalid_response',
  'network_error',
  'not_configured',
  'webhook_not_configured',
  'webhook_failed',
  'sidecar_webhook_not_configured',
  'platform_disabled',
  'bilibili_reference_adapter_only',
  'bilibili_not_configured',
  'bilibili_api_error',
  'publish_failed',
  'stage_quota_exceeded',
  'stage_quota_misconfigured',
  'runtime_credentials_required',
  'backoff_active',
  'circuit_breaker_open',
  'stage_gate_blocked',
  'shadowbanned',
  'rate_limited',
]);

export const TIMEOUT_HINTS = ['timeout', 'timedout', 'readtimeout', 'connecttimeout'] as const;

export const NETWORK_HINTS = [
  'fetch failed',
  'network',
  'econn',
  'enotfound',
  'etimedout',
  'eaddr',
  'ehostunreach',
  'enetunreach',
  'epipe',
  'eai',
  'enetreset',
  'abort',
] as const;

export const AUTH_HINTS = ['401', '403', 'unauthorized', 'forbidden', 'token', 'signature', 'auth'] as const;

export const BILIBILI_API_ERROR_HINTS = [
  'bilibili reply api error',
  '-352',
  'behavior_anomaly',
  'v_voucher',
] as const;

export function isPublishLogStorageError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const message = error.message.toLowerCase();
  return (
    message.includes('no such table: main.publish_logs') ||
    (message.includes('no such column') && message.includes('reservation_key'))
  );
}

/**
 * Normalize a thrown publish error into a safe NormalizedFailureReason enum
 * (never persists raw upstream bodies / URLs / tokens to publish_log or audit columns).
 */
export function normalizeFailureReason(error: unknown): NormalizedFailureReason {
  if (error instanceof Error && error.name === 'NotConfiguredError') return 'not_configured';
  if (!(error instanceof Error)) return 'publish_failed';
  const lower = error.message.toLowerCase();
  if (BILIBILI_API_ERROR_HINTS.some((hint) => lower.includes(hint))) {
    return 'bilibili_api_error';
  }
  if (
    error.name === 'AbortError' ||
    error.name === 'TypeError' ||
    NETWORK_HINTS.some((hint) => lower.includes(hint))
  ) {
    return 'network_error';
  }
  return 'publish_failed';
}

/**
 * Normalize a string failure reason (used by Gateway HTTP responses and PublishLog finalization)
 * sharing the exact same hint lists as normalizeFailureReason so Gateway & Worker never drift.
 */
export function normalizePublishFailureReasonString(reason: string | undefined): string {
  const normalized = String(reason ?? '')
    .trim()
    .toLowerCase();
  if (!normalized) {
    return 'invalid_response';
  }
  if (STANDARD_PUBLISH_FAILURE_REASONS.has(normalized)) {
    return normalized;
  }
  if (TIMEOUT_HINTS.some((hint) => normalized.includes(hint))) {
    return 'timeout';
  }
  if (BILIBILI_API_ERROR_HINTS.some((hint) => normalized.includes(hint))) {
    return 'bilibili_api_error';
  }
  if (NETWORK_HINTS.some((hint) => normalized.includes(hint))) {
    return 'network_error';
  }
  if (/(^|\D)5\d\d(\D|$)/.test(normalized)) {
    return '5xx';
  }
  if (AUTH_HINTS.some((hint) => normalized.includes(hint))) {
    return 'auth';
  }
  if (normalized.includes('webhook_not_configured')) {
    return 'webhook_not_configured';
  }
  if (normalized.includes('sidecar') && normalized.includes('not_configured')) {
    return 'sidecar_webhook_not_configured';
  }
  if (normalized.includes('reference_adapter_only')) {
    return 'bilibili_reference_adapter_only';
  }
  if (normalized.includes('runtime_credentials_required')) {
    return 'runtime_credentials_required';
  }
  if (normalized.includes('publish_failed')) {
    return 'publish_failed';
  }
  return 'invalid_response';
}

export type MockPostReplyResult = {
  success?: boolean;
  rpid?: string;
  error_code?: number;
  v_voucher?: string;
};

export function parseMockFromEnv(): MockPostReplyResult | undefined {
  const raw = process.env.PUBLISHER_SIMULATED_RESPONSES;
  if (!raw || !raw.trim()) return undefined;

  const mock: MockPostReplyResult = {};
  for (const pair of raw.split(',')) {
    const sep = pair.indexOf(':');
    if (sep <= 0) {
      throw new Error(`PUBLISHER_SIMULATED_RESPONSES invalid pair (expected key:value): ${pair}`);
    }
    const key = pair.slice(0, sep).trim();
    const value = pair.slice(sep + 1).trim();
    if (!key) {
      throw new Error(`PUBLISHER_SIMULATED_RESPONSES empty key in pair: ${pair}`);
    }
    if (key === 'success') {
      mock.success = value === 'true';
    } else if (key === 'rpid') {
      mock.rpid = value;
    } else if (key === 'error_code') {
      const parsed = Number.parseInt(value, 10);
      if (!Number.isFinite(parsed)) {
        throw new Error(`PUBLISHER_SIMULATED_RESPONSES error_code not finite: ${value}`);
      }
      mock.error_code = parsed;
    } else if (key === 'v_voucher') {
      mock.v_voucher = value;
    } else {
      throw new Error(`PUBLISHER_SIMULATED_RESPONSES unknown key: ${key}`);
    }
  }
  return mock;
}

export type AntiriskSubclass = 'behavior_anomaly' | 'rate_limit' | 'shadowban';

export function classifyAntiriskSubclass(error: unknown): AntiriskSubclass | null {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : String(error ?? '');
  const lower = message.toLowerCase();
  const code = (error as { code?: unknown })?.code;

  if (lower.includes('shadowbanned') || lower.includes('shadowban')) {
    return 'shadowban';
  }

  if (message.includes('-352') || code === -352 || lower.includes('behavior_anomaly') || lower.includes('v_voucher')) {
    return 'behavior_anomaly';
  }

  if (
    message.includes('-429') ||
    code === -429 ||
    lower.includes('429') ||
    lower.includes('rate_limit') ||
    lower.includes('rate limit') ||
    lower.includes('rate-limited') ||
    lower.includes('ratelimited')
  ) {
    return 'rate_limit';
  }

  return null;
}
