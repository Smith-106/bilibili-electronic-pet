/**
 * Bilibili Comment Poller Service
 * Ported from Python: app/services/bilibili_poller.py
 * HTTP fetch/retry helpers live in ./bilibili-poller-fetch.ts (ISS-008).
 */

import type { PrismaClient } from '@prisma/client';
import { Prisma } from '@prisma/client';

import { getPrisma } from '../lib/prisma.js';
import { parseEnvInt } from '../lib/env-parse.js';
import { createLogger } from '../lib/logger.js';
import { loadBilibiliRuntimeConfig, type BilibiliRuntimeConfig } from './bilibili-runtime-config.js';
import { normalizeCommentEventToInteractionEvent } from './collector.js';
import { buildCommentEventQueuePayload, dispatchPersistedCommentToQueue } from './comment-ingest-pipeline.js';
import { recordObservabilityEvent, ensureTraceId } from './observability.js';
import {
  fetchCommentsPage,
  fetchCommentsWithRetry,
  fetchVideoAidByBvid,
  parseNonNegativeBigInt,
  parsePositiveBigInt,
  type BilibiliComment,
} from './bilibili-poller-fetch.js';

export { fetchCommentsPage, type BilibiliComment };

const log = createLogger('bilibili-poller');

const MAX_PAGES = 5;
const DEFAULT_POLL_VIDEO_BATCH_SIZE = 200;
const MAX_POLL_VIDEO_BATCH_SIZE = 1000;

function resolvePollVideoBatchSize(): number {
  return parseEnvInt(process.env.POLL_VIDEO_BATCH_SIZE, DEFAULT_POLL_VIDEO_BATCH_SIZE, 1, MAX_POLL_VIDEO_BATCH_SIZE);
}

function isPrismaUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

export interface PollResult {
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

async function loadConfig(prisma: PrismaClient): Promise<BilibiliRuntimeConfig | null> {
  return loadBilibiliRuntimeConfig(prisma);
}

async function pollVideoComments(
  prisma: PrismaClient,
  video: { id: number; bvid: string; aid: bigint | number | null; last_rpid: bigint | number },
  config: BilibiliRuntimeConfig,
): Promise<PollVideoResult> {
  let aid = parsePositiveBigInt(video.aid);
  if (aid === null) {
    aid = await fetchVideoAidByBvid(video.bvid, config);
    if (aid !== null) {
      await prisma.bilibiliVideo.update({
        where: { id: video.id },
        data: { aid },
      });
    } else {
      await prisma.bilibiliVideo.update({
        where: { id: video.id },
        data: { last_poll_status: 'error', last_poll_error: 'no_aid' },
      });
      return { status: 'error', new_comments: 0 };
    }
  }

  const lastRpid = parseNonNegativeBigInt(video.last_rpid) ?? 0n;
  const commentByRpid = new Map<bigint, BilibiliComment>();
  let hasMore = true;
  let page = 1;
  let partialFailure = false;

  while (hasMore && page <= MAX_PAGES) {
    const comments = await fetchCommentsWithRetry(aid, page, config);

    if (comments === null) {
      partialFailure = true;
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

    if (lastRpid > 0n) {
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

  let injected = 0;
  if (allComments.length > 0) {
    const candidateIds = allComments.map((c) => `bilibili:${c.rpid_str}`);
    const existing = await prisma.comment.findMany({
      where: { canonical_comment_id: { in: candidateIds } },
      select: { canonical_comment_id: true },
    });
    const existingSet = new Set(existing.map((e) => e.canonical_comment_id));
    const newComments: Prisma.CommentCreateManyInput[] = allComments
      .filter((c) => !existingSet.has(`bilibili:${c.rpid_str}`))
      .map((c) => ({
        platform: 'bilibili',
        canonical_comment_id: `bilibili:${c.rpid_str}`,
        comment_id: c.rpid_str,
        video_id: video.bvid,
        user_id: c.mid.toString(),
        content: c.content,
        parent_id: c.parent_rpid > 0n ? c.parent_rpid.toString() : null,
      }));
    const persistedRows: Prisma.CommentCreateManyInput[] = [];
    if (newComments.length > 0) {
      try {
        const result = await prisma.comment.createMany({ data: newComments });
        injected = result.count;
        if (result.count > 0) {
          persistedRows.push(...newComments);
        }
      } catch (error) {
        if (!isPrismaUniqueViolation(error)) {
          throw error;
        }
        for (const row of newComments) {
          try {
            await prisma.comment.create({ data: row });
            injected += 1;
            persistedRows.push(row);
          } catch (rowError) {
            if (!isPrismaUniqueViolation(rowError)) {
              throw rowError;
            }
          }
        }
      }
    }

    // ISS-002: route newly persisted comments through the unified ingest pipeline
    // (C-layer passive-response gate + BullMQ comment-event enqueue + backlog fallback)
    // BEFORE advancing the last_rpid watermark so no eligible comment is ever silently dropped.
    const personaId = config.credentialName ?? null;
    let queuedCount = 0;
    let gatedCount = 0;
    let backlogCount = 0;
    for (const row of persistedRows) {
      const traceId = ensureTraceId();
      const interaction = normalizeCommentEventToInteractionEvent({
        comment_id: row.comment_id,
        video_id: row.video_id,
        user_id: row.user_id,
        content: row.content,
        parent_id: row.parent_id ?? undefined,
        platform: 'bilibili',
        source: 'poller',
        trace_id: traceId,
      });
      const queuePayload = buildCommentEventQueuePayload({
        event: interaction,
        source: 'poller',
        traceId,
      });
      if (personaId) {
        queuePayload.persona_id = personaId;
      }
      try {
        const dispatch = await dispatchPersistedCommentToQueue(prisma, {
          platform: 'bilibili',
          canonicalCommentId: row.canonical_comment_id,
          commentId: row.comment_id,
          content: row.content,
          source: 'poller',
          traceId,
          personaId,
          queuePayload,
        });
        if (dispatch.status === 'queued') queuedCount += 1;
        else if (dispatch.status === 'gated_out') gatedCount += 1;
        else backlogCount += 1;
      } catch (dispatchError) {
        log.warn('poller_comment_dispatch_failed', {
          bvid: video.bvid,
          comment_id: row.comment_id,
          error: dispatchError instanceof Error ? dispatchError.message : String(dispatchError),
        });
      }
    }

    const skipped = allComments.length - injected;
    log.info(
      `[bilibili-poller] bvid=${video.bvid} total=${allComments.length} injected=${injected} duplicates_skipped=${skipped} queued=${queuedCount} gated=${gatedCount} backlog=${backlogCount}`,
    );

    // W0-02 watermark guard: on partial page failure (page 2+ retry_exhausted), keep
    // last_poll_status='error' and NEVER advance last_rpid past unpolled pages.
    if (!partialFailure) {
      let maxRpid = lastRpid;
      for (const comment of allComments) {
        if (comment.rpid > maxRpid) {
          maxRpid = comment.rpid;
        }
      }
      await prisma.bilibiliVideo.update({
        where: { id: video.id },
        data: {
          last_rpid: maxRpid,
          last_polled_at: new Date(),
          last_poll_status: 'ok',
          last_poll_error: null,
        },
      });
    }
  } else if (!partialFailure) {
    const current = await prisma.bilibiliVideo.findUnique({ where: { id: video.id } });
    if (current?.last_poll_status !== 'error') {
      await prisma.bilibiliVideo.update({
        where: { id: video.id },
        data: { last_polled_at: new Date(), last_poll_status: 'no_new', last_poll_error: null },
      });
    }
  }

  return {
    status: partialFailure ? (allComments.length > 0 ? 'partial_error' : 'error') : 'success',
    new_comments: injected,
  };
}

export async function pollAllVideos(): Promise<PollResult> {
  const prisma = getPrisma();

  const config = await loadConfig(prisma);
  if (!config) {
    return emptyPollResult('disabled');
  }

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
        log.error(`[bilibili-poller] Error polling bvid=${video.bvid}: ${msg}`);
        void recordObservabilityEvent({
          event_type: 'poll_video_failed',
          trace_id: ensureTraceId(),
          status: 'failed',
          metadata: { bvid: video.bvid, error_class: errorClass },
        }).catch((err: unknown) => {
          log.warn('poll_video_failed_event_record_failed', {
            bvid: video.bvid,
            error: err instanceof Error ? err.message : String(err),
          });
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
    log.error(`[bilibili-poller] Error polling bvid=${video.bvid}: ${msg}`);
    void recordObservabilityEvent({
      event_type: 'poll_video_failed',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: { bvid: video.bvid, scope: 'poll_single', error_class: errorClass },
    }).catch((err: unknown) => {
      log.warn('poll_video_failed_event_record_failed', {
        bvid: video.bvid,
        error: err instanceof Error ? err.message : String(err),
      });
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
