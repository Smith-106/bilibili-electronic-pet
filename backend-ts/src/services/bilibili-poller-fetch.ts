/**
 * Bilibili reply-page HTTP fetch, retry, and video AID resolution helpers
 * extracted from bilibili-poller.ts (ISS-008).
 */

import { createLogger } from '../lib/logger.js';
import { fetchJson } from '../lib/http-client.js';
import { normalizeBaseUrl, resolveBilibiliUrlGuardOptions } from '../lib/outbound-url-guard.js';
import { recordObservabilityEvent, ensureTraceId } from './observability.js';

const log = createLogger('bilibili-poller');

const MAX_RETRY_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5000;

export class HttpStatusError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`HTTP ${status}`);
    this.name = 'HttpStatusError';
    this.status = status;
  }
}

export class BilibiliApiError extends Error {
  readonly code: number;

  constructor(code: number, message?: string) {
    super(message ? `Bilibili API error ${code}: ${message}` : `Bilibili API error ${code}`);
    this.name = 'BilibiliApiError';
    this.code = code;
  }
}

export function parsePositiveBigInt(value: unknown): bigint | null {
  if (typeof value === 'bigint') {
    return value > 0n ? value : null;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) return null;
    return BigInt(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^[1-9]\d*$/.test(trimmed)) return null;
    try {
      const parsed = BigInt(trimmed);
      return parsed > 0n ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function parseNonNegativeBigInt(value: unknown): bigint | null {
  if (typeof value === 'bigint') {
    return value >= 0n ? value : null;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) return null;
    return BigInt(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    try {
      const parsed = BigInt(trimmed);
      return parsed >= 0n ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

export interface BilibiliComment {
  rpid: bigint;
  rpid_str: string;
  mid: bigint;
  content: string;
  parent_rpid: bigint;
  ctime: number;
}

export interface BilibiliFetchConfig {
  baseUrl: string;
  sessdata: string;
  biliJct: string;
  buvid: string;
  buvid4?: string;
  userAgent: string;
  timeout: number;
}

function buildFetchCookieHeader(
  config: Pick<BilibiliFetchConfig, 'sessdata' | 'biliJct' | 'buvid' | 'buvid4'>,
): string | undefined {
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

/**
 * Fetch comments page from Bilibili API (sort=0 chronological newest-first).
 */
export async function fetchCommentsPage(
  aid: number | bigint | string,
  page: number,
  config: BilibiliFetchConfig,
): Promise<BilibiliComment[]> {
  const aidStr = typeof aid === 'bigint' ? aid.toString() : String(aid).trim();
  const url = `${normalizeBaseUrl(config.baseUrl)}/x/v2/reply?type=1&oid=${encodeURIComponent(aidStr)}&pn=${page}&ps=20&sort=0`;
  const headers: Record<string, string> = {
    'User-Agent': config.userAgent,
    Referer: 'https://www.bilibili.com',
  };
  const cookie = buildFetchCookieHeader(config);
  if (cookie) {
    headers.Cookie = cookie;
  }

  const response = await fetchJson<unknown>(url, {
    headers,
    timeoutMs: config.timeout,
    urlGuard: resolveBilibiliUrlGuardOptions(),
    readErrorBody: false,
  });

  if (!response.ok) {
    throw new HttpStatusError(response.status);
  }

  const raw = response.data;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BilibiliApiError(-1, 'invalid_payload');
  }
  const data = raw as Record<string, unknown>;
  if (data.code !== 0) {
    const code = typeof data.code === 'number' && Number.isFinite(data.code) ? data.code : -1;
    const msg = typeof data.message === 'string' && data.message.trim() ? data.message.trim() : undefined;
    throw new BilibiliApiError(code, msg);
  }

  const replies = (data.data as Record<string, unknown> | undefined)?.replies;

  if (!Array.isArray(replies)) return [];

  const parsed: BilibiliComment[] = [];
  for (const r of replies as Array<Record<string, unknown>>) {
    const rpid = parsePositiveBigInt(r.rpid_str) ?? parsePositiveBigInt(r.rpid);
    if (rpid === null) {
      continue;
    }
    const mid = parseNonNegativeBigInt(r.mid_str) ?? parseNonNegativeBigInt(r.mid) ?? 0n;
    const parentRpid = parseNonNegativeBigInt(r.parent_str) ?? parseNonNegativeBigInt(r.parent) ?? 0n;
    const ctime = Number(r.ctime ?? 0);
    parsed.push({
      rpid,
      rpid_str: rpid.toString(),
      mid,
      content: String((r.content as Record<string, unknown>)?.message ?? ''),
      parent_rpid: parentRpid,
      ctime: Number.isFinite(ctime) ? ctime : 0,
    });
  }
  return parsed;
}

export async function fetchCommentsWithRetry(
  aid: number | bigint | string,
  page: number,
  config: BilibiliFetchConfig,
): Promise<BilibiliComment[] | null> {
  const aidStr = typeof aid === 'bigint' ? aid.toString() : String(aid);
  let lastError: Error | undefined;

  for (let attempt = 0; attempt < MAX_RETRY_ATTEMPTS; attempt++) {
    try {
      return await fetchCommentsPage(aid, page, config);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      log.warn(
        `[bilibili-poller] Retry ${attempt + 1}/${MAX_RETRY_ATTEMPTS} for aid=${aidStr} page=${page}: ${lastError.message}`,
      );
      if (error instanceof HttpStatusError && error.status >= 400 && error.status < 500 && error.status !== 429) {
        break;
      }
      if (attempt < MAX_RETRY_ATTEMPTS - 1) {
        const jitterMs = Math.floor(Math.random() * 1000);
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS + jitterMs));
      }
    }
  }

  const traceId = ensureTraceId();
  void recordObservabilityEvent({
    event_type: 'poll_retry_exhausted',
    trace_id: traceId,
    status: 'failed',
    metadata: {
      aid: aidStr,
      page,
      error: lastError?.message ?? 'unknown',
    },
  }).catch((error: unknown) => {
    log.warn('poll_retry_exhausted_event_record_failed', {
      aid: aidStr,
      page,
      error: error instanceof Error ? error.message : String(error),
    });
  });
  log.error(`[bilibili-poller] Retry exhausted for aid=${aidStr} page=${page}: ${lastError?.message}`);
  return null;
}

export async function fetchVideoAidByBvid(
  bvid: string,
  config: Pick<BilibiliFetchConfig, 'baseUrl' | 'userAgent' | 'timeout'>,
): Promise<bigint | null> {
  const infoUrl = `${normalizeBaseUrl(config.baseUrl)}/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`;
  try {
    const resp = await fetchJson<Record<string, unknown>>(infoUrl, {
      headers: {
        'User-Agent': config.userAgent,
        Referer: 'https://www.bilibili.com',
      },
      timeoutMs: config.timeout,
      urlGuard: resolveBilibiliUrlGuardOptions(),
      readErrorBody: false,
    });
    if (!resp.ok || !resp.data || typeof resp.data !== 'object') {
      return null;
    }
    const info = resp.data;
    if (info.code !== undefined && info.code !== 0) {
      return null;
    }
    const data = info.data as Record<string, unknown> | undefined;
    return parsePositiveBigInt(data?.aid);
  } catch {
    return null;
  }
}
