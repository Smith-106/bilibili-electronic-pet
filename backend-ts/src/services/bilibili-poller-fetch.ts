/**
 * Bilibili reply-page HTTP fetch, retry, and video AID resolution helpers
 * extracted from bilibili-poller.ts (ISS-008).
 */

import { createLogger } from '../lib/logger.js';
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

export interface BilibiliComment {
  rpid: number;
  mid: number;
  content: string;
  parent_rpid: number;
  ctime: number;
}

export interface BilibiliFetchConfig {
  baseUrl: string;
  sessdata: string;
  biliJct: string;
  buvid: string;
  userAgent: string;
  timeout: number;
}

/**
 * Fetch comments page from Bilibili API.
 */
export async function fetchCommentsPage(
  aid: number,
  page: number,
  config: BilibiliFetchConfig,
): Promise<BilibiliComment[]> {
  const url = `${config.baseUrl}/x/v2/reply?type=1&oid=${aid}&pn=${page}&ps=20&sort=1`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), config.timeout);

  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent': config.userAgent,
        Cookie: `SESSDATA=${config.sessdata}; bili_jct=${config.biliJct}; BUVID3=${config.buvid};`,
        Referer: 'https://www.bilibili.com',
      },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new HttpStatusError(response.status);
    }

    const data = (await response.json()) as Record<string, unknown>;
    const replies = (data.data as Record<string, unknown>)?.replies;

    if (!Array.isArray(replies)) return [];

    const parsed: BilibiliComment[] = [];
    for (const r of replies as Array<Record<string, unknown>>) {
      const rpid = Number(r.rpid);
      if (!Number.isFinite(rpid) || rpid <= 0) {
        continue;
      }
      const mid = Number(r.mid);
      const parentRpid = Number(r.parent ?? 0);
      const ctime = Number(r.ctime ?? 0);
      parsed.push({
        rpid,
        mid: Number.isFinite(mid) ? mid : 0,
        content: String((r.content as Record<string, unknown>)?.message ?? ''),
        parent_rpid: Number.isFinite(parentRpid) ? parentRpid : 0,
        ctime: Number.isFinite(ctime) ? ctime : 0,
      });
    }
    return parsed;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function fetchCommentsWithRetry(
  aid: number,
  page: number,
  config: BilibiliFetchConfig,
): Promise<BilibiliComment[] | null> {
  let lastError: Error | undefined;

  for (let attempt = 0; attempt < MAX_RETRY_ATTEMPTS; attempt++) {
    try {
      return await fetchCommentsPage(aid, page, config);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      log.warn(
        `[bilibili-poller] Retry ${attempt + 1}/${MAX_RETRY_ATTEMPTS} for aid=${aid} page=${page}: ${lastError.message}`,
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
      aid,
      page,
      error: lastError?.message ?? 'unknown',
    },
  }).catch((error: unknown) => {
    log.warn('poll_retry_exhausted_event_record_failed', {
      aid,
      page,
      error: error instanceof Error ? error.message : String(error),
    });
  });
  log.error(`[bilibili-poller] Retry exhausted for aid=${aid} page=${page}: ${lastError?.message}`);
  return null;
}

export async function fetchVideoAidByBvid(
  bvid: string,
  config: Pick<BilibiliFetchConfig, 'baseUrl' | 'userAgent' | 'timeout'>,
): Promise<number | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), config.timeout);
  try {
    const infoUrl = `${config.baseUrl}/x/web-interface/view?bvid=${bvid}`;
    const resp = await fetch(infoUrl, {
      headers: {
        'User-Agent': config.userAgent,
        Referer: 'https://www.bilibili.com',
      },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    if (!resp.ok) {
      return null;
    }
    const info = (await resp.json()) as Record<string, unknown>;
    const data = info.data as Record<string, unknown> | undefined;
    return data?.aid ? Number(data.aid) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}
