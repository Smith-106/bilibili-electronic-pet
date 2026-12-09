/**
 * Bilibili Comment Poller Service
 * Ported from Python: app/services/bilibili_poller.py
 *
 * Polls enabled videos for new comments and injects them into the processing pipeline.
 */

import type { PrismaClient } from '@prisma/client';
import { Prisma } from '@prisma/client';

import { getPrisma } from '../lib/prisma.js';
import { loadBilibiliRuntimeConfig, type BilibiliRuntimeConfig } from './bilibili-runtime-config.js';
import { recordObservabilityEvent, ensureTraceId } from './observability.js';

const MAX_RETRY_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5000;
const MAX_PAGES = 5;
// PERF-002: pollAllVideos 不再一次 findMany 全部 enabled 视频 (表增长后 OOM).
// 改为按 id 游标分批拉取, 批次大小经 env 可调并加上限守护.
const DEFAULT_POLL_VIDEO_BATCH_SIZE = 200;
const MAX_POLL_VIDEO_BATCH_SIZE = 1000;

function resolvePollVideoBatchSize(): number {
  const raw = Number.parseInt(process.env.POLL_VIDEO_BATCH_SIZE || String(DEFAULT_POLL_VIDEO_BATCH_SIZE), 10);
  return Number.isFinite(raw) && raw > 0 && raw <= MAX_POLL_VIDEO_BATCH_SIZE
    ? raw
    : DEFAULT_POLL_VIDEO_BATCH_SIZE;
}

class HttpStatusError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`HTTP ${status}`);
    this.name = 'HttpStatusError';
    this.status = status;
  }
}

function isPrismaUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

export interface BilibiliComment {
  rpid: number;
  mid: number;
  content: string;
  parent_rpid: number;
  ctime: number;
}

interface PollResult {
  status: string;
  videos: number;
  comments: number;
  events_injected: number;
  details: Array<{
    bvid: string;
    comments: number;
    status: string;
    error?: string;
  }>;
}

interface PollVideoResult {
  status: string;
  new_comments: number;
}

function emptyPollResult(status: string): PollResult {
  return {
    status,
    videos: 0,
    comments: 0,
    events_injected: 0,
    details: [],
  };
}

/**
 * Fetch comments page from Bilibili API.
 *
 * Exported (TASK-002) so verifyReplyVisible in bilibili-client.ts can reuse the
 * /x/v2/reply list fetch + parse logic as the visibility-probe backing call
 * (dual-view sender-cookie path AND seek_rpid fallback). Throws on network /
 * non-2xx HTTP / abort so the probe can classify those as 'probe_failed'
 * (fail-open) distinct from a successful-but-rpid-absent 'shadowbanned'
 * (fail-closed) — see C-004.
 */
export async function fetchCommentsPage(
  aid: number,
  page: number,
  config: { baseUrl: string; sessdata: string; biliJct: string; buvid: string; userAgent: string; timeout: number },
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

/**
 * Fetch comments with retry
 */
async function fetchCommentsWithRetry(
  aid: number,
  page: number,
  config: { baseUrl: string; sessdata: string; biliJct: string; buvid: string; userAgent: string; timeout: number },
): Promise<BilibiliComment[] | null> {
  let lastError: Error | undefined;

  for (let attempt = 0; attempt < MAX_RETRY_ATTEMPTS; attempt++) {
    try {
      return await fetchCommentsPage(aid, page, config);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      console.warn(
        `[bilibili-poller] Retry ${attempt + 1}/${MAX_RETRY_ATTEMPTS} for aid=${aid} page=${page}: ${lastError.message}`,
      );
      // Non-retryable client errors (4xx except 429 rate-limit) fail fast
      if (error instanceof HttpStatusError && error.status >= 400 && error.status < 500 && error.status !== 429) {
        break;
      }
      if (attempt < MAX_RETRY_ATTEMPTS - 1) {
        const jitterMs = Math.floor(Math.random() * 1000);
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS + jitterMs));
      }
    }
  }

  // reliability/observability fix: retry exhausted 仅 console.error 静默丢该页评论,
  // 加 fire-and-forget ObservabilityEvent 使 poll 失败可追溯 (非 antirisk 信号, 走 observation buffer).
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
    console.warn(
      JSON.stringify({
        level: 'warn',
        message: 'poll_retry_exhausted_event_record_failed',
        aid,
        page,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  });
  console.error(`[bilibili-poller] Retry exhausted for aid=${aid} page=${page}: ${lastError?.message}`);
  return null;
}

/**
 * Load bilibili config from environment
 */
async function loadConfig(prisma: PrismaClient): Promise<BilibiliRuntimeConfig | null> {
  return loadBilibiliRuntimeConfig(prisma);
}

/**
 * Poll a single video for new comments
 */
async function pollVideoComments(
  prisma: PrismaClient,
  video: { id: number; bvid: string; aid: number | null; last_rpid: number },
  config: BilibiliRuntimeConfig,
): Promise<PollVideoResult> {
  // Ensure we have an aid
  let aid = video.aid;
  if (!aid) {
    // Try to fetch video info to get aid. semantic P2: 原此 fetch 无 timeout, 与同文件 sibling
    // fetchCommentsPage (L72 AbortController + setTimeout) 不对称 — Bilibili /x/web-interface/view
    // 挂起 (DNS/conn stall) 会无界阻塞 poller 循环, 卡死整个 comment-poll 周期. 对齐 sibling 模式.
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), config.timeout);
    try {
      const infoUrl = `${config.baseUrl}/x/web-interface/view?bvid=${video.bvid}`;
      const resp = await fetch(infoUrl, {
        headers: {
          'User-Agent': config.userAgent,
          Referer: 'https://www.bilibili.com',
        },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (resp.ok) {
        const info = (await resp.json()) as Record<string, unknown>;
        const data = info.data as Record<string, unknown> | undefined;
        if (data?.aid) {
          aid = Number(data.aid);
          await prisma.bilibiliVideo.update({
            where: { id: video.id },
            data: { aid },
          });
        }
      }
    } catch {
      // ignore — aid fetch is best-effort; missing aid surfaces as 'no_aid' below.
    } finally {
      clearTimeout(timeoutId);
    }

    if (!aid) {
      await prisma.bilibiliVideo.update({
        where: { id: video.id },
        data: { last_poll_status: 'error', last_poll_error: 'no_aid' },
      });
      return { status: 'error', new_comments: 0 };
    }
  }

  const lastRpid = video.last_rpid;
  const commentByRpid = new Map<number, BilibiliComment>();
  let hasMore = true;
  let page = 1;

  while (hasMore && page <= MAX_PAGES) {
    const comments = await fetchCommentsWithRetry(aid, page, config);

    if (comments === null) {
      await prisma.bilibiliVideo.update({
        where: { id: video.id },
        data: { last_poll_status: 'error', last_poll_error: 'retry_exhausted' },
      });
      break;
    }

    if (comments.length === 0) {
      hasMore = false;
      break;
    }

    if (lastRpid > 0) {
      const newOnes = comments.filter((c) => c.rpid > lastRpid);
      if (newOnes.length > 0) {
        for (const comment of newOnes) {
          if (!commentByRpid.has(comment.rpid)) {
            commentByRpid.set(comment.rpid, comment);
          }
        }
      } else {
        hasMore = false;
        break;
      }

      // Check if we've reached older comments
      if (comments.some((c) => c.rpid <= lastRpid)) {
        hasMore = false;
      }
    } else {
      for (const comment of comments) {
        if (!commentByRpid.has(comment.rpid)) {
          commentByRpid.set(comment.rpid, comment);
        }
      }
    }

    page++;
  }

  const allComments = Array.from(commentByRpid.values());

  // Inject new comments into the pipeline BEFORE advancing last_rpid watermark so a
  // transient DB write error cannot silently skip comments on the next poll (IMP-H05).
  let injected = 0;
  if (allComments.length > 0) {
    const candidateIds = allComments.map((c) => `bilibili:${c.rpid}`);
    const existing = await prisma.comment.findMany({
      where: { canonical_comment_id: { in: candidateIds } },
      select: { canonical_comment_id: true },
    });
    const existingSet = new Set(existing.map((e) => e.canonical_comment_id));
    const newComments: Prisma.CommentCreateManyInput[] = allComments
      .filter((c) => !existingSet.has(`bilibili:${c.rpid}`))
      .map((c) => ({
        platform: 'bilibili',
        canonical_comment_id: `bilibili:${c.rpid}`,
        comment_id: String(c.rpid),
        video_id: video.bvid,
        user_id: String(c.mid),
        content: c.content,
        parent_id: c.parent_rpid ? String(c.parent_rpid) : null,
      }));
    if (newComments.length > 0) {
      try {
        const result = await prisma.comment.createMany({ data: newComments });
        injected = result.count;
      } catch (error) {
        if (!isPrismaUniqueViolation(error)) {
          throw error;
        }
        // Concurrent insert raced past pre-filter: fall back to per-row insert ignoring P2002.
        for (const row of newComments) {
          try {
            await prisma.comment.create({ data: row });
            injected += 1;
          } catch (rowError) {
            if (!isPrismaUniqueViolation(rowError)) {
              throw rowError;
            }
          }
        }
      }
    }
    const skipped = allComments.length - injected;
    console.info(
      `[bilibili-poller] bvid=${video.bvid} total=${allComments.length} injected=${injected} duplicates_skipped=${skipped}`,
    );

    const maxRpid = Math.max(...allComments.map((c) => c.rpid));
    await prisma.bilibiliVideo.update({
      where: { id: video.id },
      data: {
        last_rpid: maxRpid,
        last_polled_at: new Date(),
        last_poll_status: 'ok',
        last_poll_error: null,
      },
    });
  } else {
    const current = await prisma.bilibiliVideo.findUnique({ where: { id: video.id } });
    if (current?.last_poll_status !== 'error') {
      await prisma.bilibiliVideo.update({
        where: { id: video.id },
        data: { last_polled_at: new Date(), last_poll_status: 'no_new', last_poll_error: null },
      });
    }
  }

  return { status: 'success', new_comments: injected };
}

/**
 * Poll all enabled videos — main entry point
 */
export async function pollAllVideos(): Promise<PollResult> {
  const prisma = getPrisma();

  const config = await loadConfig(prisma);
  if (!config) {
    return emptyPollResult('disabled');
  }

  // PERF-002 + IMP-H05: 游标分批拉取并流式处理每批 enabled 视频, 不把全表缓存在内存数组.
  const batchSize = resolvePollVideoBatchSize();
  let cursorId: number | undefined;
  let totalVideos = 0;
  let totalComments = 0;
  let totalEvents = 0;
  const details: PollResult['details'] = [];

  for (;;) {
    const batch = await prisma.bilibiliVideo.findMany({
      where: { poll_enabled: true, ...(cursorId !== undefined ? { id: { gt: cursorId } } : {}) },
      select: { id: true, bvid: true, aid: true, last_rpid: true },
      orderBy: { id: 'asc' },
      take: batchSize,
    });
    totalVideos += batch.length;

    for (const video of batch) {
      try {
        const result = await pollVideoComments(
          prisma,
          { id: video.id, bvid: video.bvid, aid: video.aid, last_rpid: video.last_rpid },
          config,
        );
        totalComments += result.new_comments;
        totalEvents += result.new_comments;

        details.push({
          bvid: video.bvid,
          comments: result.new_comments,
          status: result.status,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        const errorClass = error instanceof Error ? error.name : typeof error;
        console.error(`[bilibili-poller] Error polling bvid=${video.bvid}: ${msg}`);
        void recordObservabilityEvent({
          event_type: 'poll_video_failed',
          trace_id: ensureTraceId(),
          status: 'failed',
          metadata: { bvid: video.bvid, error_class: errorClass },
        }).catch((err: unknown) => {
          console.warn(
            JSON.stringify({
              level: 'warn',
              message: 'poll_video_failed_event_record_failed',
              bvid: video.bvid,
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        });
        details.push({ bvid: video.bvid, comments: 0, status: 'error', error: 'poll_failed' });
      }
    }

    if (batch.length < batchSize) {
      break;
    }
    cursorId = batch[batch.length - 1].id;
  }

  if (totalVideos === 0) {
    return emptyPollResult('no_videos');
  }

  return {
    status: 'completed',
    videos: totalVideos,
    comments: totalComments,
    events_injected: totalEvents,
    details,
  };
}

export async function pollVideoById(videoId: number): Promise<PollResult> {
  const prisma = getPrisma();

  const config = await loadConfig(prisma);
  if (!config) {
    return emptyPollResult('disabled');
  }

  const video = await prisma.bilibiliVideo.findUnique({
    where: { id: videoId },
  });
  if (!video) {
    return emptyPollResult('not_found');
  }

  try {
    const result = await pollVideoComments(
      prisma,
      { id: video.id, bvid: video.bvid, aid: video.aid, last_rpid: video.last_rpid },
      config,
    );

    return {
      status: 'completed',
      videos: 1,
      comments: result.new_comments,
      events_injected: result.new_comments,
      details: [
        {
          bvid: video.bvid,
          comments: result.new_comments,
          status: result.status,
        },
      ],
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const errorClass = error instanceof Error ? error.name : typeof error;
    console.error(`[bilibili-poller] Error polling bvid=${video.bvid}: ${msg}`);
    // syntax P1 sibling: pollSingleVideo 失败原仅 console + 进返回值, 非 observability 流
    // (与已修 :134 retry-exhausted + :355 pollAllVideos 循环 catch 同族). 补 fire-and-forget event.
    void recordObservabilityEvent({
      event_type: 'poll_video_failed',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: { bvid: video.bvid, scope: 'poll_single', error_class: errorClass },
    }).catch((err: unknown) => {
      console.warn(
        JSON.stringify({
          level: 'warn',
          message: 'poll_video_failed_event_record_failed',
          bvid: video.bvid,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    });
    return {
      status: 'error',
      videos: 1,
      comments: 0,
      events_injected: 0,
      details: [
        {
          bvid: video.bvid,
          comments: 0,
          status: 'error',
          error: 'poll_failed',
        },
      ],
    };
  }
}
