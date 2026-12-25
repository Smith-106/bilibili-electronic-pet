/**
 * Bilibili API Client - Comment publishing and verification
 * Phase 3 of Enhancement Plan
 */

import { parseEnvInt } from '../lib/env-parse.js';
import { httpRequest } from '../lib/http-client.js';
import { normalizeBaseUrl, resolveBilibiliUrlGuardOptions } from '../lib/outbound-url-guard.js';
import { loadBilibiliRuntimeConfig, type BilibiliRuntimeConfig } from './bilibili-runtime-config.js';
import { fetchCommentsPage } from './bilibili-poller.js';
import { parsePositiveBigInt } from './bilibili-poller-fetch.js';

// ============================================================
// Configuration
// ============================================================

type BilibiliConfig = BilibiliRuntimeConfig;
const DEFAULT_AUTH_PROBE_TIMEOUT_MS = 5000;

/**
 * BUG-003: thrown by postReply when no Bilibili runtime config is loaded (credentials
 * unconfigured OR decryption failure forced an env fallback that also yielded nothing).
 * Distinct from a Bilibili-side publish failure: a not-configured state is an operator
 * error that MUST surface (credential/decrypt blocker), not be masked as a routine
 * publish_failed. The publisher catch path classifies it as 'not_configured'.
 */
export class NotConfiguredError extends Error {
  constructor(message = 'bilibili_runtime_config_not_loaded') {
    super(message);
    this.name = 'NotConfiguredError';
  }
}

export type BilibiliAuthProbeResult = {
  ok: boolean;
  reason: string;
  status?: number;
};

async function loadBilibiliConfig(): Promise<BilibiliConfig | null> {
  return loadBilibiliRuntimeConfig();
}

// ============================================================
// HTTP Helpers
// ============================================================

function buildCookieHeader(config: {
  sessdata?: string;
  biliJct?: string;
  buvid?: string;
  buvid4?: string;
}): string | undefined {
  const parts: string[] = [];
  const sessdata = config.sessdata?.trim();
  const biliJct = config.biliJct?.trim();
  const buvid = config.buvid?.trim();
  const buvid4 = config.buvid4?.trim();
  if (sessdata) parts.push(`SESSDATA=${sessdata}`);
  if (biliJct) parts.push(`bili_jct=${biliJct}`);
  if (buvid) parts.push(`BUVID3=${buvid}`);
  if (buvid4) parts.push(`buvid4=${buvid4}`);
  return parts.length > 0 ? parts.join('; ') : undefined;
}

function buildHeaders(config: BilibiliConfig): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    'User-Agent': config.userAgent,
    Referer: 'https://www.bilibili.com/',
    Origin: 'https://www.bilibili.com',
  };
  const cookie = buildCookieHeader(config);
  if (cookie) {
    headers.Cookie = cookie;
  }
  return headers;
}

function normalizePositiveIntString(value: string | number | bigint | undefined | null): string | null {
  const parsed = parsePositiveBigInt(value);
  return parsed !== null ? parsed.toString() : null;
}

function resolveAuthProbeTimeoutMs(timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return DEFAULT_AUTH_PROBE_TIMEOUT_MS;
  }
  return Math.min(timeoutMs, DEFAULT_AUTH_PROBE_TIMEOUT_MS);
}

// ============================================================
// Public API
// ============================================================

/**
 * Result of posting a reply to a Bilibili comment.
 *
 * `error_code` carries the structured Bilibili API `code` (e.g. -352 for
 * behavior_anomaly risk-control, -101 for auth failure) so the publisher can
 * classify antirisk signals without parsing error messages. `v_voucher` is
 * surfaced from the -352 response body so the behavior_anomaly subclass is
 * distinguishable from generic rate_limit (coding spec: 错误码352须解析v_voucher子类分流).
 *
 * Network / HTTP errors propagate as thrown Errors so the publisher catch path
 * (publishIntentWithResult) can classify them — postReply no longer swallows
 * them to a bare {success:false} (ISS-20260709-005).
 */
export type PostReplyResult = {
  success: boolean;
  rpid: string;
  error_code?: number;
  v_voucher?: string;
};

/**
 * Mock injection shape for postReply's config param (P3 warmup / L7). The simulated
 * stage passes a mock-only object (no credentials) so postReply short-circuits before
 * issuing any fetch. Distinct from the full BilibiliConfig so callers can't accidentally
 * ship a mock-only object to real_publish.
 */
export type PostReplyMockConfig = {
  mockPostReplyResult: {
    success?: boolean;
    rpid?: string;
    error_code?: number;
    v_voucher?: string;
  };
};

export type PostReplyTargetOptions = {
  oid?: string | number | bigint;
  root?: string | number | bigint;
  parent?: string | number | bigint;
};

/**
 * Post a reply to a comment
 */
export async function postReply(
  commentId: string,
  replyText: string,
  config?: BilibiliConfig | PostReplyMockConfig,
  target?: PostReplyTargetOptions,
): Promise<PostReplyResult> {
  // Mock injection short-circuit (P3 warmup / L7): when config.mockPostReplyResult
  // is set, return the canned PostReplyResult WITHOUT issuing a fetch. Lets the
  // simulated stage drive -352 behavior_anomaly (or success) responses end-to-end
  // through classifyAntiriskSubclass → applyBackoff for online eval without hitting
  // the real Bilibili API. Default undefined in real_publish (no short-circuit).
  if (config?.mockPostReplyResult) {
    const mock = config.mockPostReplyResult;
    return {
      success: mock.success ?? false,
      rpid: mock.rpid ?? '',
      error_code: mock.error_code,
      v_voucher: mock.v_voucher,
    };
  }

  // Past the short-circuit, a mock-only PostReplyMockConfig is impossible (its
  // mockPostReplyResult is required + truthy). Narrow to BilibiliConfig for the fetch path.
  const resolvedConfig: BilibiliConfig | null = (config as BilibiliConfig | undefined) || (await loadBilibiliConfig());
  if (!resolvedConfig) {
    // BUG-003: throw a typed NotConfiguredError instead of returning a bare {success:false}.
    // A not-loaded config (credentials unconfigured / decryption failure) is an operator
    // error that MUST be visible — masking it as success:false makes the publisher record a
    // generic 'publish_failed', hiding the real credential/decrypt root cause.
    throw new NotConfiguredError();
  }
  const url = `${normalizeBaseUrl(resolvedConfig.baseUrl)}/x/v2/reply/add`;
  const hasTargetOid = target?.oid !== undefined && String(target.oid).trim() !== '';
  const resolvedOid = hasTargetOid ? String(target.oid).trim() : String(commentId).trim();
  const params = new URLSearchParams();
  params.set('type', '1');
  params.set('oid', resolvedOid);
  if (hasTargetOid) {
    const resolvedRoot = normalizePositiveIntString(target.root ?? commentId);
    const resolvedParent = normalizePositiveIntString(target.parent ?? commentId);
    if (resolvedRoot) {
      params.set('root', resolvedRoot);
    }
    if (resolvedParent) {
      params.set('parent', resolvedParent);
    }
  } else {
    const resolvedRoot = normalizePositiveIntString(target?.root);
    const resolvedParent = normalizePositiveIntString(target?.parent);
    if (resolvedRoot) {
      params.set('root', resolvedRoot);
    }
    if (resolvedParent) {
      params.set('parent', resolvedParent);
    }
  }
  params.set('message', replyText);
  params.set('csrf', resolvedConfig.biliJct);
  const body = params.toString();

  // retries: 0 (default) — non-idempotent reply POST must never double-post.
  const response = await httpRequest<Record<string, unknown>>(url, {
    method: 'POST',
    headers: buildHeaders(resolvedConfig),
    body,
    timeoutMs: resolvedConfig.timeout,
    urlGuard: resolveBilibiliUrlGuardOptions(),
    responseType: 'auto',
  });

  if (!response.ok) {
    // Handles both API error responses (JSON) and HTML error pages (non-JSON) gracefully (COR-001 fix).
    const errorBody = response.data !== undefined ? response.data : response.text;
    throw new Error(
      `Bilibili reply API error: ${response.status}: ${typeof errorBody === 'object' ? JSON.stringify(errorBody) : errorBody}`,
    );
  }

  if (response.jsonError !== undefined) {
    throw response.jsonError;
  }

  const data = (response.data ?? {}) as {
    code?: number;
    data?: { rpid?: number | string; rpid_str?: string; v_voucher?: unknown };
  };
  const returnedRpid = data.data?.rpid_str ?? data.data?.rpid;
  const returnedRpidStr = returnedRpid !== undefined && returnedRpid !== null ? String(returnedRpid).trim() : '';
  if (data.code === 0 && returnedRpidStr !== '' && returnedRpidStr !== '0') {
    return { success: true, rpid: returnedRpidStr };
  }

  // -352 behavior_anomaly: surface error_code + v_voucher so the publisher can
  // route to classifyAntiriskSubclass and the A-layer backoff can apply the
  // behavior_anomaly cap (600s) distinct from generic rate_limit (60s).
  if (data.code === -352) {
    const voucher = data.data?.v_voucher;
    return {
      success: false,
      rpid: '',
      error_code: -352,
      v_voucher: voucher !== undefined && voucher !== null ? String(voucher) : undefined,
    };
  }

  // Other non-zero API codes: surface error_code so callers can branch on it.
  return { success: false, rpid: '', error_code: data.code };
}

export async function probeBilibiliAuth(config?: BilibiliConfig): Promise<BilibiliAuthProbeResult> {
  const resolvedConfig = config || (await loadBilibiliConfig());
  if (!resolvedConfig) {
    return { ok: false, reason: 'not_configured' };
  }

  const url = `${normalizeBaseUrl(resolvedConfig.baseUrl)}/x/web-interface/nav`;

  try {
    const response = await httpRequest<{ code?: number; data?: { isLogin?: unknown } }>(url, {
      method: 'GET',
      headers: buildHeaders(resolvedConfig),
      timeoutMs: resolveAuthProbeTimeoutMs(resolvedConfig.timeout),
      urlGuard: resolveBilibiliUrlGuardOptions(),
      responseType: 'json',
      readErrorBody: false,
    });

    if (!response.ok) {
      return { ok: false, reason: `http_${response.status}`, status: response.status };
    }

    if (response.jsonError !== undefined) {
      return { ok: false, reason: 'probe_failed' };
    }

    const payload = response.data;
    if (payload?.code !== 0) {
      // BUG-004 (security): the raw upstream payload.message can contain account-specific
      // context (per the SEC-002 note in probe-scheduler.ts) and flows into /api/admin/
      // bililibi/status diagnostics. Return the safe 'api_error' enum — mirrors the
      // safeReason normalization in probe-scheduler.ts. The raw message is not surfaced.
      return { ok: false, reason: 'api_error', status: response.status };
    }
    if (payload?.data?.isLogin !== true) {
      return { ok: false, reason: 'not_logged_in', status: response.status };
    }

    return { ok: true, reason: 'verified', status: response.status };
  } catch {
    // BUG-004 (security): error.message can contain URL fragments / upstream context —
    // return the safe 'probe_failed' enum instead (mirrors probe-scheduler safeReason).
    return { ok: false, reason: 'probe_failed' };
  }
}

/**
 * Check if Bilibili API is fully configured
 */
export async function isBilibiliConfigured(): Promise<boolean> {
  const config = await loadBilibiliConfig();
  return !!(config?.sessdata && config?.biliJct && config?.buvid);
}

// ============================================================
// Reply visibility self-check (TASK-002 / D1)
// ============================================================

/**
 * Outcome of the post-publish visibility probe. `status` is the fail-closed /
 * fail-open discriminator (C-004):
 *  - 'visible'       — probe succeeded and the rpid is present in the comment list
 *  - 'shadowbanned'  — probe succeeded BUT the rpid is absent (fail-closed: triggers
 *                      'shadowban' antirisk subclass + applyBackoff + readiness red)
 *  - 'probe_failed'  — probe itself faulted (network / 5xx / timeout); fail-open:
 *                      MUST NOT trigger backoff or block readiness (a transient probe
 *                      glitch must not be misclassified as a shadowban and apply a 600s
 *                      backoff that would withhold legitimate publishing).
 *
 * `probe_method` records which view surfaced the verdict:
 *  - 'sender_cookie' — the probe ran with the publisher's own SESSDATA cookie (default
 *                       dual-view path; a missing rpid here is the strong shadowban signal)
 *  - 'seek_rpid'      — the anonymous fallback (no auth cookie) re-listed the page and
 *                       still did not find the rpid, confirming shadowban across views
 */
export type ReplyVisibilityResult = {
  visible: boolean;
  status: 'visible' | 'shadowbanned' | 'probe_failed';
  probe_method: 'sender_cookie' | 'seek_rpid';
  reason?: string;
};

/**
 * Visibility-probe backing config shape. Mirrors the subset of BilibiliRuntimeConfig
 * that fetchCommentsPage consumes (baseUrl / sessdata / biliJct / buvid / userAgent /
 * timeout). Typed as an explicit interface so the probe + its tests can pass a minimal
 * config without constructing a full BilibiliRuntimeConfig (and so the anonymous
 * seek_rpid fallback can pass a cookieless variant).
 */
export interface VisibilityProbeConfig {
  baseUrl: string;
  sessdata: string;
  biliJct: string;
  buvid: string;
  buvid4?: string;
  userAgent: string;
  timeout: number;
}

const VISIBILITY_PROBE_PAGE_SIZE = 20;

function resolveMaxProbePages(): number {
  return parseEnvInt(process.env.VISIBILITY_PROBE_MAX_PAGES, 5, 1, 20);
}

/**
 * Verify a freshly-posted reply is actually publicly visible on the Bilibili comment
 * list (D1 platform-side semantic closure, W0-01 inverted Avalon dual-view order).
 * Returns a fail-closed/fail-open-classified result; NEVER throws.
 *
 * Dual-view order (W0-01):
 *  1. seek_rpid (primary anonymous public view — NO Cookie header): check whether
 *     anonymous readers can actually see the reply. Present on any page → 'visible'.
 *     Early-breaks pagination when `replies.length === 0 || replies.length < 20`.
 *     Fetch/network/HTTP/non-zero API code fault → 'probe_failed' (fail-open, C-004).
 *  2. sender_cookie (secondary diagnostic view): ONLY runs when the anonymous public
 *     view succeeded without finding the rpid (already confirmed 'shadowbanned').
 *     Distinguishes `reason: 'self_visible_shadowban'` (classic Avalon "仅自己可见")
 *     from `reason: 'rpid_absent_dual_view'`. Errors here are swallowed so a confirmed
 *     shadowban never flips back to visible or probe_failed.
 */
export async function verifyReplyVisible(
  rpid: string | number | bigint,
  oidOrCommentId: string | number | bigint,
  config: VisibilityProbeConfig,
): Promise<ReplyVisibilityResult> {
  const targetRpid = parsePositiveBigInt(rpid);
  if (targetRpid === null) {
    return {
      visible: false,
      status: 'probe_failed',
      probe_method: 'seek_rpid',
      reason: 'invalid_rpid',
    };
  }

  const targetOid = parsePositiveBigInt(oidOrCommentId);
  if (targetOid === null) {
    return {
      visible: false,
      status: 'probe_failed',
      probe_method: 'seek_rpid',
      reason: 'invalid_oid',
    };
  }

  const targetRpidStr = targetRpid.toString();
  const maxProbePages = resolveMaxProbePages();

  // View 1 (Primary): anonymous public view (no auth Cookie header).
  const anonymousConfig: VisibilityProbeConfig = {
    ...config,
    sessdata: '',
    biliJct: '',
    buvid: '',
    buvid4: '',
  };
  try {
    for (let page = 1; page <= maxProbePages; page++) {
      const replies = await fetchCommentsPage(targetOid, page, anonymousConfig);
      if (replies.some((r) => r.rpid_str === targetRpidStr)) {
        return { visible: true, status: 'visible', probe_method: 'seek_rpid' };
      }
      if (replies.length === 0 || replies.length < VISIBILITY_PROBE_PAGE_SIZE) {
        break;
      }
    }
  } catch {
    // Fail-open (C-004): infrastructure / upstream error JSON / mid-scan fault is
    // probe_failed, never shadowbanned.
    return {
      visible: false,
      status: 'probe_failed',
      probe_method: 'seek_rpid',
      reason: 'seek_fetch_failed',
    };
  }

  // View 2 (Diagnostic-only): sender_cookie view solely to differentiate
  // self-visible Avalon shadowban from dual-view absence. Never overrides shadowbanned.
  let selfVisible = false;
  const hasSenderAuth = Boolean(config.sessdata?.trim() || config.biliJct?.trim() || config.buvid?.trim());
  if (hasSenderAuth) {
    try {
      for (let page = 1; page <= maxProbePages; page++) {
        const replies = await fetchCommentsPage(targetOid, page, config);
        if (replies.some((r) => r.rpid_str === targetRpidStr)) {
          selfVisible = true;
          break;
        }
        if (replies.length === 0 || replies.length < VISIBILITY_PROBE_PAGE_SIZE) {
          break;
        }
      }
    } catch {
      // Diagnostic-only secondary view: ignore errors without changing verdict.
    }
  }

  return {
    visible: false,
    status: 'shadowbanned',
    probe_method: 'seek_rpid',
    reason: selfVisible ? 'self_visible_shadowban' : 'rpid_absent_dual_view',
  };
}
