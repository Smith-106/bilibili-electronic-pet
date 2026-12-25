import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { createCommentEventQueueMock, tryEnqueueTaskMock, getActivePersonaNameMock, recordObservabilityEventMock } =
  vi.hoisted(() => ({
    createCommentEventQueueMock: vi.fn(),
    tryEnqueueTaskMock: vi.fn(),
    getActivePersonaNameMock: vi.fn(),
    recordObservabilityEventMock: vi.fn(),
  }));

vi.mock('../src/workers/tasks/comment-event.task.js', () => ({
  createCommentEventQueue: createCommentEventQueueMock,
}));

vi.mock('../src/workers/task-queue.js', () => ({
  tryEnqueueTask: tryEnqueueTaskMock,
}));

vi.mock('../src/services/bilibili-runtime-config.js', () => ({
  getActivePersonaName: getActivePersonaNameMock,
}));

vi.mock('../src/services/observability.js', () => ({
  recordObservabilityEvent: recordObservabilityEventMock,
}));

import {
  closeCommentEventQueue,
  createCommentIngestHelpers,
  isPassiveResponseEligible,
} from '../src/server/comment-ingest.js';
import {
  replayPendingCommentBacklog,
  startCommentBacklogReplayer,
} from '../src/services/backlog-replayer.js';
import type { InteractionEvent } from '../src/server/contracts.js';

const trackedEnvKeys = [
  'PASSIVE_RESPONSE_GATE_ENABLED',
  'COMPLIANCE_MODE',
  'WORKER_MAX_RETRIES',
  'WORKER_RETRY_BACKOFF',
  'WORKER_RETRY_JITTER',
  'BACKLOG_REPLAY_BATCH_SIZE',
  'BACKLOG_REPLAY_MAX_ATTEMPTS',
  'BACKLOG_REPLAY_INTERVAL_SECONDS',
] as const;

type FakePrisma = ReturnType<typeof buildPrisma>;

function buildPrisma() {
  return {
    comment: {
      create: vi.fn(),
    },
    commentQueueBacklog: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      upsert: vi.fn(),
      update: vi.fn(),
    },
  };
}

function buildInteractionEvent(overrides: Partial<InteractionEvent> = {}): InteractionEvent {
  return {
    platform: 'qq',
    ingressSource: 'qq-sidecar',
    traceId: 'trace-input',
    actor: { platformUserId: 'user-1' },
    reference: {
      subjectKind: 'comment',
      externalId: 'comment-1',
      canonicalId: 'qq:comment-1',
      containerId: 'group-1',
      parentExternalId: 'message-0',
    },
    content: {
      text: 'hello',
    },
    legacyComment: {
      commentId: 'comment-1',
      videoId: 'group-1',
      parentId: 'message-0',
    },
    ...overrides,
  };
}

function buildDeps(prisma: FakePrisma, overrides: Record<string, unknown> = {}) {
  return {
    getPrisma: () => prisma as never,
    createTraceId: vi.fn((preferred?: string) => preferred ?? 'trace-generated'),
    parseJsonRecord: vi.fn((value: unknown) =>
      typeof value === 'string' ? (JSON.parse(value) as Record<string, unknown>) : {},
    ),
    writeAuditLog: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('comment ingest helper coverage', () => {
  const savedEnv: Partial<Record<(typeof trackedEnvKeys)[number], string | undefined>> = {};

  beforeEach(async () => {
    await closeCommentEventQueue();
    vi.clearAllMocks();
    for (const key of trackedEnvKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    // The coverage suite exercises queue / backlog mechanics, NOT the passive-response
    // gate (TASK-003). Disable the gate so the default 'hello' content still enqueues,
    // keeping these tests focused on their original assertions. The gate itself is
    // exercised by the dedicated 'passive response gate (TASK-003)' describe below.
    process.env.PASSIVE_RESPONSE_GATE_ENABLED = 'false';
    createCommentEventQueueMock.mockReturnValue({
      name: 'comment-event',
      close: vi.fn(async () => undefined),
    });
    tryEnqueueTaskMock.mockResolvedValue({ queued: true });
    getActivePersonaNameMock.mockResolvedValue(null);
    recordObservabilityEventMock.mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await closeCommentEventQueue();
    for (const key of trackedEnvKeys) {
      const prev = savedEnv[key];
      if (prev === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev;
      }
    }
  });

  it('returns duplicate_ignored when duplicate insert has no pending backlog', async () => {
    const prisma = buildPrisma();
    prisma.comment.create.mockRejectedValue(new Error('UNIQUE constraint failed'));
    prisma.commentQueueBacklog.findUnique.mockResolvedValue(null);
    const deps = buildDeps(prisma);
    const helpers = createCommentIngestHelpers(deps);

    const result = await helpers.ingestInteractionEvent({
      event: buildInteractionEvent(),
      source: 'qq-sidecar',
    });

    expect(result).toEqual({
      ok: true,
      message: 'duplicate_ignored',
      comment_id: 'comment-1',
      trace_id: 'trace-input',
    });
    expect(tryEnqueueTaskMock).not.toHaveBeenCalled();
    expect(deps.writeAuditLog).not.toHaveBeenCalled();
  });

  it('persists recovery backlog when duplicate recovery cannot be requeued', async () => {
    const prisma = buildPrisma();
    prisma.comment.create.mockRejectedValue(new Error('duplicate key'));
    prisma.commentQueueBacklog.findUnique.mockResolvedValue({
      id: 9,
      status: 'pending_requeue',
      payload_json: JSON.stringify({ old: true, trace_id: 'old-trace' }),
    });
    prisma.commentQueueBacklog.upsert.mockResolvedValue({ id: 10 });
    tryEnqueueTaskMock.mockResolvedValue({ queued: false, error: 'redis offline' });
    const deps = buildDeps(prisma);
    const helpers = createCommentIngestHelpers(deps);

    const result = await helpers.ingestInteractionEvent({
      event: buildInteractionEvent(),
      source: 'qq-sidecar',
    });

    expect(result).toEqual({
      ok: false,
      queued: false,
      message: 'queue_unavailable',
      comment_id: 'comment-1',
      trace_id: 'trace-input',
      recovery: {
        backlog_id: 10,
        status: 'pending_requeue',
        recoverable: true,
      },
    });
    expect(prisma.commentQueueBacklog.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { canonical_comment_id: 'qq:comment-1' },
        update: expect.objectContaining({
          platform: 'qq',
          comment_id: 'comment-1',
          source: 'qq-sidecar',
          status: 'pending_requeue',
          last_error: 'redis offline',
        }),
      }),
    );
    expect(deps.writeAuditLog).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        action: 'comment_ingest_recovery',
        ok: false,
        status: 'pending_requeue',
        payload: expect.objectContaining({
          backlog_id: 10,
          queue_error: 'redis offline',
          platform: 'qq',
        }),
      }),
    );
  });

  it('uses fallback queue error text when duplicate recovery enqueue returns no error', async () => {
    const prisma = buildPrisma();
    prisma.comment.create.mockRejectedValue(new Error('duplicate key'));
    prisma.commentQueueBacklog.findUnique.mockResolvedValue({
      id: 9,
      status: 'pending_requeue',
      payload_json: JSON.stringify({ old: true }),
    });
    prisma.commentQueueBacklog.upsert.mockResolvedValue({ id: 10 });
    tryEnqueueTaskMock.mockResolvedValue({ queued: false });
    const deps = buildDeps(prisma);
    const helpers = createCommentIngestHelpers(deps);

    const result = await helpers.ingestInteractionEvent({
      event: buildInteractionEvent(),
      source: 'qq-sidecar',
    });

    expect(result).toMatchObject({
      ok: false,
      queued: false,
      recovery: {
        backlog_id: 10,
        status: 'pending_requeue',
      },
    });
    expect(deps.writeAuditLog).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        payload: expect.objectContaining({
          queue_error: 'queue_unavailable',
        }),
      }),
    );
  });

  it('omits recovery details when duplicate recovery resolves without an updated row', async () => {
    const prisma = buildPrisma();
    prisma.comment.create.mockRejectedValue(new Error('duplicate key'));
    prisma.commentQueueBacklog.findUnique
      .mockResolvedValueOnce({
        id: 9,
        status: 'pending_requeue',
        payload_json: JSON.stringify({ old: true }),
      })
      .mockResolvedValueOnce(null);
    const deps = buildDeps(prisma);
    const helpers = createCommentIngestHelpers(deps);

    const result = await helpers.ingestInteractionEvent({
      event: buildInteractionEvent(),
      source: 'qq-sidecar',
    });

    expect(result).toEqual({
      ok: true,
      queued: true,
      message: 'requeued_from_backlog',
      comment_id: 'comment-1',
      trace_id: 'trace-input',
    });
    expect(deps.writeAuditLog).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        payload: expect.objectContaining({
          backlog_id: 9,
        }),
      }),
    );
  });

  it('resolves pending backlog after duplicate recovery is requeued', async () => {
    const prisma = buildPrisma();
    prisma.comment.create.mockRejectedValue('duplicate');
    prisma.commentQueueBacklog.findUnique
      .mockResolvedValueOnce({
        id: 9,
        status: 'pending_requeue',
        payload_json: JSON.stringify({ old: true }),
      })
      .mockResolvedValueOnce({
        id: 9,
        status: 'pending_requeue',
        payload_json: '{}',
      });
    prisma.commentQueueBacklog.update.mockResolvedValue({ id: 9 });
    const deps = buildDeps(prisma);
    const helpers = createCommentIngestHelpers(deps);

    const result = await helpers.ingestInteractionEvent({
      event: buildInteractionEvent({ traceId: undefined }),
      source: 'qq-sidecar',
    });

    expect(result).toEqual({
      ok: true,
      queued: true,
      message: 'requeued_from_backlog',
      comment_id: 'comment-1',
      trace_id: 'trace-generated',
      recovery: {
        backlog_id: 9,
        status: 'requeued',
        recoverable: true,
        recovered: true,
      },
    });
    expect(prisma.commentQueueBacklog.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { canonical_comment_id: 'qq:comment-1' },
        data: expect.objectContaining({
          status: 'requeued',
          last_error: null,
        }),
      }),
    );
    expect(deps.writeAuditLog).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        action: 'comment_ingest_recovery',
        ok: true,
        status: 'requeued',
      }),
    );
  });

  it('stores a new backlog and audits when a fresh ingest cannot enqueue', async () => {
    const prisma = buildPrisma();
    prisma.comment.create.mockResolvedValue({ id: 1 });
    prisma.commentQueueBacklog.upsert.mockResolvedValue({ id: 11 });
    tryEnqueueTaskMock.mockResolvedValue({ queued: false });
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const deps = buildDeps(prisma);
    const helpers = createCommentIngestHelpers(deps);

    const result = await helpers.ingestCommentEvent({
      event: {
        comment_id: 'comment-2',
        video_id: 'group-2',
        user_id: 'user-2',
        content: 'fresh comment',
        parent_id: '',
        platform: 'qq',
        source: 'qq-sidecar',
      },
      source: 'qq-sidecar',
    });

    expect(result).toEqual({
      ok: false,
      queued: false,
      message: 'queue_unavailable',
      comment_id: 'comment-2',
      trace_id: 'trace-generated',
      recovery: {
        backlog_id: 11,
        status: 'pending_requeue',
        recoverable: true,
      },
    });
    expect(prisma.comment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          platform: 'qq',
          canonical_comment_id: 'qq:comment-2',
          comment_id: 'comment-2',
          parent_id: null,
        }),
      }),
    );
    expect(deps.writeAuditLog).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        action: 'comment_ingest',
        ok: false,
        status: 'pending_requeue',
        payload: expect.objectContaining({
          queue_error: 'queue_unavailable',
          platform: 'qq',
        }),
      }),
    );
    expect(consoleWarnSpy).toHaveBeenCalledWith(expect.stringContaining('comment_event_queue_unavailable'));
    consoleWarnSpy.mockRestore();
  });

  it('returns queued with resolved backlog after a fresh ingest succeeds', async () => {
    const prisma = buildPrisma();
    prisma.comment.create.mockResolvedValue({ id: 1 });
    prisma.commentQueueBacklog.findUnique.mockResolvedValue({
      id: 12,
      status: 'pending_requeue',
      payload_json: '{}',
    });
    prisma.commentQueueBacklog.update.mockResolvedValue({ id: 12 });
    const deps = buildDeps(prisma);
    const helpers = createCommentIngestHelpers(deps);

    const result = await helpers.ingestInteractionEvent({
      event: buildInteractionEvent({
        platform: '',
        reference: {
          subjectKind: 'comment',
          externalId: 'comment-3',
          canonicalId: 'unknown:comment-3',
        },
        content: {},
        legacyComment: undefined,
      }),
      source: 'webhook',
    });

    expect(result).toEqual({
      ok: true,
      queued: true,
      message: 'queued',
      comment_id: 'comment-3',
      trace_id: 'trace-input',
      recovery: {
        backlog_id: 12,
        status: 'requeued',
        recoverable: true,
        recovered: true,
      },
    });
    expect(prisma.comment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          platform: 'unknown',
          canonical_comment_id: 'unknown:comment-3',
          video_id: '',
          user_id: 'user-1',
          content: '',
        }),
      }),
    );
  });

  it('returns queued without recovery when there is no pending backlog', async () => {
    const prisma = buildPrisma();
    prisma.comment.create.mockResolvedValue({ id: 1 });
    prisma.commentQueueBacklog.findUnique.mockResolvedValue(null);
    const deps = buildDeps(prisma, {
      createTraceId: vi.fn(() => 'trace-generated'),
    });
    const helpers = createCommentIngestHelpers(deps);

    const result = await helpers.ingestInteractionEvent({
      event: buildInteractionEvent({
        traceId: undefined,
        platform: '',
        actor: undefined,
        reference: {
          subjectKind: 'comment',
          externalId: 'comment-4',
          canonicalId: 'unknown:comment-4',
        },
        content: { text: undefined },
        legacyComment: undefined,
      }),
      source: 'webhook',
    });

    expect(result).toEqual({
      ok: true,
      queued: true,
      message: 'queued',
      comment_id: 'comment-4',
      trace_id: 'trace-generated',
    });
    expect(prisma.commentQueueBacklog.update).not.toHaveBeenCalled();
    expect(prisma.comment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          platform: 'unknown',
          video_id: '',
          user_id: '',
          content: '',
          parent_id: null,
        }),
      }),
    );
  });

  it('surfaces non-duplicate insert failures', async () => {
    const prisma = buildPrisma();
    prisma.comment.create.mockRejectedValue(new Error('database down'));
    const helpers = createCommentIngestHelpers(buildDeps(prisma));

    await expect(
      helpers.ingestInteractionEvent({
        event: buildInteractionEvent(),
        source: 'qq-sidecar',
      }),
    ).rejects.toThrow('database down');
    expect(tryEnqueueTaskMock).not.toHaveBeenCalled();
  });

  it('enqueues raw payloads with fallback job id fields and ignores queue close failures on shutdown', async () => {
    const closeMock = vi.fn(async () => {
      throw new Error('close failed');
    });
    createCommentEventQueueMock.mockReturnValueOnce({
      name: 'comment-event',
      close: closeMock,
    });
    tryEnqueueTaskMock.mockResolvedValueOnce({ queued: true });
    const helpers = createCommentIngestHelpers(buildDeps(buildPrisma()));

    const result = await helpers.enqueueCommentEventJob({
      content: 'missing platform and id',
    });

    expect(result).toEqual({ queued: true });
    expect(tryEnqueueTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'comment-event' }),
      { content: 'missing platform and id' },
      'comment-event:bilibili:',
      {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000, jitter: 0.5 },
      },
    );
    expect(closeMock).not.toHaveBeenCalled();

    await expect(closeCommentEventQueue()).resolves.toBeUndefined();
    expect(closeMock).toHaveBeenCalledTimes(1);
  });

  it('wires WORKER_MAX_RETRIES, WORKER_RETRY_BACKOFF, and WORKER_RETRY_JITTER into enqueueCommentEventJob (W1-01)', async () => {
    process.env.WORKER_MAX_RETRIES = '5';
    process.env.WORKER_RETRY_BACKOFF = '6';
    process.env.WORKER_RETRY_JITTER = 'false';

    const helpers = createCommentIngestHelpers(buildDeps(buildPrisma()));
    const result = await helpers.enqueueCommentEventJob({
      comment_id: 'c-retry-env',
      platform: 'bilibili',
    });

    expect(result).toEqual({ queued: true });
    expect(tryEnqueueTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'comment-event' }),
      { comment_id: 'c-retry-env', platform: 'bilibili' },
      'comment-event:bilibili:c-retry-env',
      {
        attempts: 5,
        backoff: { type: 'exponential', delay: 6000 },
      },
    );
  });

  it('reuses a single comment-event BullMQ queue instance across enqueue calls until closed (IMP-H17)', async () => {
    const closeMock = vi.fn(async () => undefined);
    createCommentEventQueueMock.mockReturnValue({
      name: 'comment-event',
      close: closeMock,
    });
    tryEnqueueTaskMock.mockResolvedValue({ queued: true });
    const helpers = createCommentIngestHelpers(buildDeps(buildPrisma()));

    await helpers.enqueueCommentEventJob({ comment_id: 'c-1', platform: 'bilibili' });
    await helpers.enqueueCommentEventJob({ comment_id: 'c-2', platform: 'bilibili' });

    expect(createCommentEventQueueMock).toHaveBeenCalledTimes(1);
    expect(closeMock).not.toHaveBeenCalled();

    await closeCommentEventQueue();
    expect(closeMock).toHaveBeenCalledTimes(1);

    await helpers.enqueueCommentEventJob({ comment_id: 'c-3', platform: 'bilibili' });
    expect(createCommentEventQueueMock).toHaveBeenCalledTimes(2);
  });

  it('returns queue_unavailable when raw enqueue setup throws a non-error value', async () => {
    createCommentEventQueueMock.mockImplementationOnce(() => {
      throw 'queue setup failed';
    });
    const helpers = createCommentIngestHelpers(buildDeps(buildPrisma()));

    await expect(helpers.enqueueCommentEventJob({ comment_id: 'c-1', platform: 'qq' })).resolves.toEqual({
      queued: false,
      error: 'queue_unavailable',
    });
    expect(tryEnqueueTaskMock).not.toHaveBeenCalled();
  });

  it('returns setup error messages when raw enqueue setup throws Error instances', async () => {
    createCommentEventQueueMock.mockImplementationOnce(() => {
      throw new Error('redis refused connection');
    });
    const helpers = createCommentIngestHelpers(buildDeps(buildPrisma()));

    await expect(helpers.enqueueCommentEventJob({ comment_id: 'c-1', platform: 'qq' })).resolves.toEqual({
      queued: false,
      error: 'redis refused connection',
    });
    expect(tryEnqueueTaskMock).not.toHaveBeenCalled();
  });

  it('attaches the active persona name to the comment-event queue payload for @self detection (TASK-002)', async () => {
    const prisma = buildPrisma();
    prisma.comment.create.mockResolvedValue({ id: 1 });
    prisma.commentQueueBacklog.findUnique.mockResolvedValue(null);
    getActivePersonaNameMock.mockResolvedValueOnce('bili-active-persona');
    const deps = buildDeps(prisma);
    const helpers = createCommentIngestHelpers(deps);

    const result = await helpers.ingestInteractionEvent({
      event: buildInteractionEvent(),
      source: 'qq-sidecar',
    });

    expect(result).toEqual({
      ok: true,
      queued: true,
      message: 'queued',
      comment_id: 'comment-1',
      trace_id: 'trace-input',
    });
    expect(getActivePersonaNameMock).toHaveBeenCalledTimes(1);
    expect(tryEnqueueTaskMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ persona_id: 'bili-active-persona' }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('does not attach persona_id when getActivePersonaName returns null but still enqueues', async () => {
    const prisma = buildPrisma();
    prisma.comment.create.mockResolvedValue({ id: 1 });
    prisma.commentQueueBacklog.findUnique.mockResolvedValue(null);
    const deps = buildDeps(prisma);
    const helpers = createCommentIngestHelpers(deps);

    await helpers.ingestInteractionEvent({
      event: buildInteractionEvent(),
      source: 'qq-sidecar',
    });

    const enqueuedPayload = tryEnqueueTaskMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(enqueuedPayload).toBeDefined();
    expect('persona_id' in enqueuedPayload).toBe(false);
  });
});

describe('passive response gate (TASK-003)', () => {
  let previousPassiveGate: string | undefined;
  let previousComplianceMode: string | undefined;

  beforeEach(async () => {
    await closeCommentEventQueue();
    vi.clearAllMocks();
    previousPassiveGate = process.env.PASSIVE_RESPONSE_GATE_ENABLED;
    previousComplianceMode = process.env.COMPLIANCE_MODE;
    process.env.PASSIVE_RESPONSE_GATE_ENABLED = 'true';
    // TASK-003/G3: clear COMPLIANCE_MODE so a 'passive' value leaked from another suite
    // cannot force the gate on and break the PASSIVE_RESPONSE_GATE_ENABLED=false rollback
    // case below.
    delete process.env.COMPLIANCE_MODE;
    createCommentEventQueueMock.mockReturnValue({
      name: 'comment-event',
      close: vi.fn(async () => undefined),
    });
    tryEnqueueTaskMock.mockResolvedValue({ queued: true });
    getActivePersonaNameMock.mockResolvedValue(null);
    recordObservabilityEventMock.mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await closeCommentEventQueue();
    if (previousPassiveGate === undefined) {
      delete process.env.PASSIVE_RESPONSE_GATE_ENABLED;
    } else {
      process.env.PASSIVE_RESPONSE_GATE_ENABLED = previousPassiveGate;
    }
    if (previousComplianceMode === undefined) {
      delete process.env.COMPLIANCE_MODE;
    } else {
      process.env.COMPLIANCE_MODE = previousComplianceMode;
    }
  });

  it('enqueues when content @mentions the active persona (@self)', async () => {
    const prisma = buildPrisma();
    prisma.comment.create.mockResolvedValue({ id: 1 });
    prisma.commentQueueBacklog.findUnique.mockResolvedValue(null);
    getActivePersonaNameMock.mockResolvedValueOnce('小破站机器人');
    const deps = buildDeps(prisma);
    const helpers = createCommentIngestHelpers(deps);

    const result = await helpers.ingestInteractionEvent({
      event: buildInteractionEvent({ content: { text: '@小破站机器人 帮我看看' } }),
      source: 'qq-sidecar',
    });

    expect(result).toEqual({
      ok: true,
      queued: true,
      message: 'queued',
      comment_id: 'comment-1',
      trace_id: 'trace-input',
    });
    expect(tryEnqueueTaskMock).toHaveBeenCalledTimes(1);
    expect(recordObservabilityEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        event_type: 'passive_response_gate',
        status: 'passed',
        metadata: expect.objectContaining({ reason: '@self' }),
      }),
    );
  });

  it('enqueues when content hits a triggerKeyword even without @self', async () => {
    const prisma = buildPrisma();
    prisma.comment.create.mockResolvedValue({ id: 1 });
    prisma.commentQueueBacklog.findUnique.mockResolvedValue(null);
    const deps = buildDeps(prisma);
    const helpers = createCommentIngestHelpers(deps);

    const result = await helpers.ingestInteractionEvent({
      event: buildInteractionEvent({ content: { text: '请问这个怎么用' } }),
      source: 'qq-sidecar',
    });

    expect(result).toMatchObject({
      ok: true,
      queued: true,
      message: 'queued',
    });
    expect(tryEnqueueTaskMock).toHaveBeenCalledTimes(1);
    expect(recordObservabilityEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        event_type: 'passive_response_gate',
        status: 'passed',
        metadata: expect.objectContaining({ reason: 'trigger_keyword' }),
      }),
    );
  });

  it('does NOT enqueue a non-eligible comment but still persists it to DB', async () => {
    const prisma = buildPrisma();
    prisma.comment.create.mockResolvedValue({ id: 1 });
    prisma.commentQueueBacklog.findUnique.mockResolvedValue(null);
    const deps = buildDeps(prisma);
    const helpers = createCommentIngestHelpers(deps);

    const result = await helpers.ingestInteractionEvent({
      event: buildInteractionEvent({ content: { text: '今天天气不错' } }),
      source: 'qq-sidecar',
    });

    expect(result).toEqual({
      ok: true,
      queued: false,
      message: 'not_passive_eligible',
      comment_id: 'comment-1',
      trace_id: 'trace-input',
    });
    // Comment was still stored (audit trail preserved) — gate only controls enqueue.
    expect(prisma.comment.create).toHaveBeenCalledTimes(1);
    expect(tryEnqueueTaskMock).not.toHaveBeenCalled();
    expect(recordObservabilityEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        event_type: 'passive_response_gate',
        status: 'gated_out',
        metadata: expect.objectContaining({ reason: 'no_trigger' }),
      }),
    );
  });

  it('enqueues all comments when PASSIVE_RESPONSE_GATE_ENABLED=false (L8 rollback)', async () => {
    process.env.PASSIVE_RESPONSE_GATE_ENABLED = 'false';
    const prisma = buildPrisma();
    prisma.comment.create.mockResolvedValue({ id: 1 });
    prisma.commentQueueBacklog.findUnique.mockResolvedValue(null);
    const deps = buildDeps(prisma);
    const helpers = createCommentIngestHelpers(deps);

    // Content has neither @self nor a triggerKeyword — would be rejected with the
    // gate on, but the flag-off fallback enqueues it regardless.
    const result = await helpers.ingestInteractionEvent({
      event: buildInteractionEvent({ content: { text: '今天天气不错' } }),
      source: 'qq-sidecar',
    });

    expect(result).toMatchObject({ ok: true, queued: true, message: 'queued' });
    expect(tryEnqueueTaskMock).toHaveBeenCalledTimes(1);
    // Gate counter is NOT emitted when the flag is off (no gate evaluation occurred).
    expect(recordObservabilityEventMock).not.toHaveBeenCalled();
  });

  it('isPassiveResponseEligible matches @self case-insensitively and tolerates whitespace', () => {
    expect(isPassiveResponseEligible('@  biliBot  你好', 'biliBot').eligible).toBe(true);
    expect(isPassiveResponseEligible('@bilibot help', 'BILIBOT').reason).toBe('@self');
    // @someone_else + triggerKeyword 你好 → eligible via keyword (not @self)
    expect(isPassiveResponseEligible('@someone_else 你好', 'biliBot').eligible).toBe(true);
    expect(isPassiveResponseEligible('没有任何触发词', 'biliBot').eligible).toBe(false);
    expect(isPassiveResponseEligible('content', null).eligible).toBe(false); // no persona, no keyword
  });

  it('enforces the passive compliance gate on duplicate/replayed comments with pending backlog (W1-01)', async () => {
    const prisma = buildPrisma();
    prisma.comment.create.mockRejectedValue(new Error('UNIQUE constraint failed'));
    prisma.commentQueueBacklog.findUnique.mockResolvedValue({
      id: 42,
      status: 'pending_requeue',
      payload_json: JSON.stringify({ content: '今天天气不错', platform: 'qq' }),
    });
    const deps = buildDeps(prisma);
    const helpers = createCommentIngestHelpers(deps);

    const gatedResult = await helpers.ingestInteractionEvent({
      event: buildInteractionEvent({ content: { text: '今天天气不错' } }),
      source: 'qq-sidecar',
    });

    expect(gatedResult).toEqual({
      ok: true,
      queued: false,
      message: 'not_passive_eligible',
      comment_id: 'comment-1',
      trace_id: 'trace-input',
    });
    expect(tryEnqueueTaskMock).not.toHaveBeenCalled();
    expect(recordObservabilityEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        event_type: 'passive_response_gate',
        status: 'gated_out',
        metadata: expect.objectContaining({ reason: 'no_trigger', replay: true }),
      }),
    );
    expect(deps.writeAuditLog).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        action: 'comment_ingest_recovery',
        status: 'gated_out',
        payload: expect.objectContaining({ backlog_id: 42, gate_reason: 'no_trigger' }),
      }),
    );

    // Even if PASSIVE_RESPONSE_GATE_ENABLED=false, COMPLIANCE_MODE=passive still blocks replay.
    vi.clearAllMocks();
    process.env.PASSIVE_RESPONSE_GATE_ENABLED = 'false';
    process.env.COMPLIANCE_MODE = 'passive';
    prisma.comment.create.mockRejectedValue(new Error('UNIQUE constraint failed'));
    prisma.commentQueueBacklog.findUnique.mockResolvedValue({
      id: 42,
      status: 'pending_requeue',
      payload_json: JSON.stringify({ content: '今天天气不错', platform: 'qq' }),
    });
    const complianceGated = await helpers.ingestInteractionEvent({
      event: buildInteractionEvent({ content: { text: '今天天气不错' } }),
      source: 'qq-sidecar',
    });
    expect(complianceGated).toMatchObject({ ok: true, queued: false, message: 'not_passive_eligible' });
    expect(tryEnqueueTaskMock).not.toHaveBeenCalled();

    // Eligible replayed comment (@self or trigger keyword) still recovers cleanly.
    vi.clearAllMocks();
    prisma.comment.create.mockRejectedValue(new Error('UNIQUE constraint failed'));
    prisma.commentQueueBacklog.findUnique
      .mockResolvedValueOnce({
        id: 42,
        status: 'pending_requeue',
        payload_json: JSON.stringify({ content: '请问怎么用', platform: 'qq' }),
      })
      .mockResolvedValueOnce({
        id: 42,
        status: 'pending_requeue',
        payload_json: '{}',
      });
    prisma.commentQueueBacklog.update.mockResolvedValue({ id: 42 });
    tryEnqueueTaskMock.mockResolvedValue({ queued: true });
    const recovered = await helpers.ingestInteractionEvent({
      event: buildInteractionEvent({ content: { text: '请问怎么用' } }),
      source: 'qq-sidecar',
    });
    expect(recovered).toMatchObject({ ok: true, queued: true, message: 'requeued_from_backlog' });
    expect(tryEnqueueTaskMock).toHaveBeenCalledTimes(1);
  });
});

describe('CommentQueueBacklog replayPendingCommentBacklog (W1-01)', () => {
  const savedEnv: Partial<Record<(typeof trackedEnvKeys)[number], string | undefined>> = {};

  beforeEach(async () => {
    await closeCommentEventQueue();
    vi.clearAllMocks();
    for (const key of trackedEnvKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    recordObservabilityEventMock.mockResolvedValue(undefined);
    createCommentEventQueueMock.mockReturnValue({
      name: 'comment-event',
      close: vi.fn(async () => undefined),
    });
    tryEnqueueTaskMock.mockResolvedValue({ queued: true });
  });

  afterEach(async () => {
    await closeCommentEventQueue();
    for (const key of trackedEnvKeys) {
      const prev = savedEnv[key];
      if (prev === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev;
      }
    }
  });

  it('queries bounded pending_requeue rows oldest-first, requeues recovered rows, and dead-letters rows exceeding maxAttempts', async () => {
    const fixedNow = new Date('2026-12-25T12:30:00.000Z');
    const prisma = buildPrisma();
    prisma.commentQueueBacklog.findMany.mockResolvedValue([
      {
        id: 1,
        platform: 'bilibili',
        canonical_comment_id: 'bilibili:c-ok',
        comment_id: 'c-ok',
        source: 'poller',
        payload_json: JSON.stringify({ comment_id: 'c-ok', platform: 'bilibili', content: '请问', trace_id: 't-ok' }),
        status: 'pending_requeue',
        last_error: 'queue_timeout',
        queue_attempts: 1,
      },
      {
        id: 2,
        platform: 'bilibili',
        canonical_comment_id: 'bilibili:c-retry',
        comment_id: 'c-retry',
        source: 'poller',
        payload_json: JSON.stringify({ comment_id: 'c-retry', platform: 'bilibili', content: '请问', trace_id: 't-retry' }),
        status: 'pending_requeue',
        last_error: 'redis_down',
        queue_attempts: 2,
      },
      {
        id: 3,
        platform: 'bilibili',
        canonical_comment_id: 'bilibili:c-dead',
        comment_id: 'c-dead',
        source: 'poller',
        payload_json: JSON.stringify({ comment_id: 'c-dead', platform: 'bilibili', content: '请问', trace_id: 't-dead' }),
        status: 'pending_requeue',
        last_error: 'redis_down',
        queue_attempts: 4,
      },
      {
        id: 4,
        platform: 'bilibili',
        canonical_comment_id: 'bilibili:c-corrupt',
        comment_id: 'c-corrupt',
        source: 'poller',
        payload_json: '{bad json',
        status: 'pending_requeue',
        last_error: 'redis_down',
        queue_attempts: 1,
      },
      {
        id: 5,
        platform: 'bilibili',
        canonical_comment_id: 'bilibili:c-already-max',
        comment_id: 'c-already-max',
        source: 'poller',
        payload_json: JSON.stringify({ comment_id: 'c-already-max', platform: 'bilibili', content: '请问' }),
        status: 'pending_requeue',
        last_error: 'redis_down',
        queue_attempts: 5,
      },
    ]);
    prisma.commentQueueBacklog.update.mockResolvedValue({});

    const enqueueMock = vi
      .fn()
      .mockResolvedValueOnce({ queued: true })
      .mockResolvedValueOnce({ queued: false, error: 'redis_still_down' })
      .mockResolvedValueOnce({ queued: false, error: 'redis_still_down' });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const summary = await replayPendingCommentBacklog({
      batchSize: 10,
      maxAttempts: 5,
      prismaClient: prisma as never,
      enqueue: enqueueMock,
      now: () => fixedNow,
    });
    warnSpy.mockRestore();

    expect(prisma.commentQueueBacklog.findMany).toHaveBeenCalledWith({
      where: { status: 'pending_requeue' },
      orderBy: { created_at: 'asc' },
      take: 10,
    });
    expect(summary).toEqual({
      scanned: 5,
      requeued: 1,
      failed: 1,
      deadLettered: 3,
      gatedOut: 0,
    });

    // Row 1 recovered -> status 'requeued', recovered_at set, queue_attempts incremented
    expect(prisma.commentQueueBacklog.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: expect.objectContaining({
        status: 'requeued',
        last_error: null,
        recovered_at: fixedNow,
        queue_attempts: { increment: 1 },
      }),
    });
    // Row 2 failed below maxAttempts (2+1=3 < 5) -> stays pending_requeue
    expect(prisma.commentQueueBacklog.update).toHaveBeenCalledWith({
      where: { id: 2 },
      data: expect.objectContaining({
        status: 'pending_requeue',
        last_error: 'redis_still_down',
        queue_attempts: { increment: 1 },
      }),
    });
    // Row 3 failed reaching maxAttempts (4+1=5 >= 5) -> moved to dead_letter
    expect(prisma.commentQueueBacklog.update).toHaveBeenCalledWith({
      where: { id: 3 },
      data: expect.objectContaining({
        status: 'dead_letter',
        last_error: 'redis_still_down',
        queue_attempts: { increment: 1 },
      }),
    });
    // Row 4 invalid JSON -> dead_letter immediately without enqueue
    expect(prisma.commentQueueBacklog.update).toHaveBeenCalledWith({
      where: { id: 4 },
      data: expect.objectContaining({
        status: 'dead_letter',
        last_error: 'invalid_payload_json',
      }),
    });
    // Row 5 already at queue_attempts=5 -> dead_letter without calling enqueue
    expect(prisma.commentQueueBacklog.update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: expect.objectContaining({
        status: 'dead_letter',
      }),
    });
    expect(enqueueMock).toHaveBeenCalledTimes(3);
  });

  it('gates out non-passive backlog rows under COMPLIANCE_MODE=passive and supports scheduler handle stop', async () => {
    process.env.COMPLIANCE_MODE = 'passive';
    const prisma = buildPrisma();
    prisma.commentQueueBacklog.findMany.mockResolvedValue([
      {
        id: 21,
        platform: 'bilibili',
        canonical_comment_id: 'bilibili:c-passive-block',
        comment_id: 'c-passive-block',
        source: 'poller',
        payload_json: JSON.stringify({ comment_id: 'c-passive-block', content: '普通评论无触发词' }),
        status: 'pending_requeue',
        last_error: 'redis_down',
        queue_attempts: 1,
      },
    ]);
    prisma.commentQueueBacklog.update.mockResolvedValue({});
    const enqueueMock = vi.fn().mockResolvedValue({ queued: true });

    const handle = startCommentBacklogReplayer({
      intervalMs: 60_000,
      prismaClient: prisma as never,
      enqueue: enqueueMock,
    });
    try {
      const summary = await handle.runOnce();
      expect(summary).toEqual({
        scanned: 1,
        requeued: 0,
        failed: 0,
        deadLettered: 0,
        gatedOut: 1,
      });
      expect(enqueueMock).not.toHaveBeenCalled();
      expect(prisma.commentQueueBacklog.update).toHaveBeenCalledWith({
        where: { id: 21 },
        data: expect.objectContaining({
          status: 'gated_out',
          last_error: 'compliance_mode_passive',
        }),
      });
    } finally {
      handle.stop();
    }
  });
});
