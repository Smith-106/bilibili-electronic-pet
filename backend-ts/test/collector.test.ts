import { describe, expect, it } from 'vitest';

import {
  COLLECTOR_MAX_LENGTHS,
  collectCommentEvent,
  collectInteractionEvent,
  normalizeCommentEventToInteractionEvent,
  normalizeInteractionEventToCommentEvent,
} from '../src/services/collector.js';
import { isDomainHttpError } from '../src/lib/domain-errors.js';

describe('collector interaction seam', () => {
  it('keeps the legacy comment event shape for existing pipelines', () => {
    expect(
      collectCommentEvent(
        {
          event: {
            rpid: 'reply-1',
            aid: 'BV1xx',
            mid: 'user-9',
            message: 'hello world',
            root: 'root-1',
            trace_id: 'trace-1',
          },
        },
        'bilibili',
        'bilibili',
      ),
    ).toEqual({
      comment_id: 'reply-1',
      video_id: 'BV1xx',
      user_id: 'user-9',
      content: 'hello world',
      parent_id: 'root-1',
      platform: 'bilibili',
      source: 'bilibili',
      trace_id: 'trace-1',
    });
  });

  it('normalizes a collected comment into a platform-agnostic interaction event', () => {
    expect(
      normalizeCommentEventToInteractionEvent({
        comment_id: 'reply-1',
        video_id: 'BV1xx',
        user_id: 'user-9',
        content: 'hello world',
        parent_id: 'root-1',
        platform: 'bilibili',
        source: 'bilibili',
        trace_id: 'trace-1',
      }),
    ).toEqual({
      platform: 'bilibili',
      ingressSource: 'bilibili',
      traceId: 'trace-1',
      actor: { platformUserId: 'user-9' },
      reference: {
        subjectKind: 'comment',
        externalId: 'reply-1',
        canonicalId: 'bilibili:reply-1',
        containerId: 'BV1xx',
        parentExternalId: 'root-1',
      },
      content: { text: 'hello world' },
      legacyComment: {
        commentId: 'reply-1',
        videoId: 'BV1xx',
        parentId: 'root-1',
      },
    });
  });

  it('falls back to an unknown platform for generic ingress sources', () => {
    expect(
      collectInteractionEvent(
        {
          comment_id: 'reply-2',
          content: 'pending platform attribution',
        },
        'webhook',
      ),
    ).toEqual({
      platform: 'unknown',
      ingressSource: 'webhook',
      traceId: undefined,
      actor: undefined,
      reference: {
        subjectKind: 'comment',
        externalId: 'reply-2',
        canonicalId: 'webhook:reply-2',
        containerId: undefined,
        parentExternalId: undefined,
      },
      content: { text: 'pending platform attribution' },
      legacyComment: {
        commentId: 'reply-2',
        videoId: undefined,
        parentId: undefined,
      },
    });
  });

  it('can derive the legacy comment shape back from an interaction event', () => {
    expect(
      normalizeInteractionEventToCommentEvent({
        platform: 'qq',
        ingressSource: 'sidecar',
        traceId: 'trace-2',
        actor: { platformUserId: 'user-2' },
        reference: {
          subjectKind: 'comment',
          externalId: 'external-2',
          canonicalId: 'qq:external-2',
          containerId: 'group-8',
          parentExternalId: 'parent-3',
        },
        content: { text: 'hello from sidecar' },
        legacyComment: {
          commentId: 'comment-compat-2',
          videoId: 'group-compat-8',
          parentId: 'parent-compat-3',
        },
      }),
    ).toEqual({
      comment_id: 'comment-compat-2',
      video_id: 'group-compat-8',
      user_id: 'user-2',
      content: 'hello from sidecar',
      parent_id: 'parent-compat-3',
      platform: 'qq',
      source: 'sidecar',
      trace_id: 'trace-2',
    });
  });

  it('enforces hard maximum field lengths on ingested comment fields', () => {
    // 边界合法长度应通过
    const exactBoundary = collectCommentEvent(
      {
        comment_id: 'c'.repeat(COLLECTOR_MAX_LENGTHS.comment_id),
        video_id: 'v'.repeat(COLLECTOR_MAX_LENGTHS.video_id),
        user_id: 'u'.repeat(COLLECTOR_MAX_LENGTHS.user_id),
        parent_id: 'p'.repeat(COLLECTOR_MAX_LENGTHS.parent_id),
        trace_id: 't'.repeat(COLLECTOR_MAX_LENGTHS.trace_id),
        content: 'x'.repeat(COLLECTOR_MAX_LENGTHS.content),
      },
      'webhook',
      'b'.repeat(COLLECTOR_MAX_LENGTHS.platform),
    );
    expect(exactBoundary.content).toHaveLength(COLLECTOR_MAX_LENGTHS.content);

    const oversizedCases: Array<{ field: keyof typeof COLLECTOR_MAX_LENGTHS; payload: Record<string, unknown>; platform?: string }> = [
      { field: 'comment_id', payload: { comment_id: 'c'.repeat(COLLECTOR_MAX_LENGTHS.comment_id + 1) } },
      { field: 'video_id', payload: { comment_id: 'ok', video_id: 'v'.repeat(COLLECTOR_MAX_LENGTHS.video_id + 1) } },
      { field: 'user_id', payload: { comment_id: 'ok', user_id: 'u'.repeat(COLLECTOR_MAX_LENGTHS.user_id + 1) } },
      { field: 'parent_id', payload: { comment_id: 'ok', parent_id: 'p'.repeat(COLLECTOR_MAX_LENGTHS.parent_id + 1) } },
      { field: 'trace_id', payload: { comment_id: 'ok', trace_id: 't'.repeat(COLLECTOR_MAX_LENGTHS.trace_id + 1) } },
      { field: 'content', payload: { comment_id: 'ok', content: 'x'.repeat(COLLECTOR_MAX_LENGTHS.content + 1) } },
      { field: 'platform', payload: { comment_id: 'ok' }, platform: 'z'.repeat(COLLECTOR_MAX_LENGTHS.platform + 1) },
    ];

    for (const testCase of oversizedCases) {
      let thrown: unknown;
      try {
        collectCommentEvent(testCase.payload, 'webhook', testCase.platform);
      } catch (error) {
        thrown = error;
      }
      expect(isDomainHttpError(thrown)).toBe(true);
      if (isDomainHttpError(thrown)) {
        expect(thrown.statusCode).toBe(400);
        expect(thrown.detail).toContain(`${testCase.field}_too_long`);
      }
    }
  });
});
