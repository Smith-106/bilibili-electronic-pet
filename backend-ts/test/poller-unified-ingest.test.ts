import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { recordObservabilityEventMock, loadBilibiliRuntimeConfigMock, fetchMock } = vi.hoisted(() => ({
  recordObservabilityEventMock: vi.fn().mockResolvedValue(undefined),
  loadBilibiliRuntimeConfigMock: vi.fn(),
  fetchMock: vi.fn(),
}));

const mockPrisma = {
  bilibiliVideo: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  comment: {
    findMany: vi.fn(),
    create: vi.fn(),
    createMany: vi.fn(),
  },
  commentQueueBacklog: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
    update: vi.fn(),
  },
  memorySpace: {
    findMany: vi.fn(),
  },
};

vi.mock('../src/services/bilibili-runtime-config.js', () => ({
  loadBilibiliRuntimeConfig: loadBilibiliRuntimeConfigMock,
}));

vi.mock('../src/lib/prisma.js', () => ({
  createPrismaClient: () => mockPrisma,
  getPrisma: () => mockPrisma,
}));

vi.mock('../src/services/observability.js', () => ({
  recordObservabilityEvent: recordObservabilityEventMock,
  ensureTraceId: () => 'poller-trace-1',
}));

vi.stubGlobal('fetch', fetchMock);

import { pollVideoById } from '../src/services/bilibili-poller.js';
import {
  clearMemorySpaceCacheForTest,
  setCommentEventEnqueuerForTest,
} from '../src/services/comment-ingest-pipeline.js';

const runtimeConfig = {
  sessdata: 's',
  biliJct: 'j',
  buvid: 'b',
  buvid4: '',
  dedeuserid: '',
  baseUrl: 'https://api.bilibili.com',
  userAgent: 'TestAgent/1.0',
  timeout: 30000,
  retries: 1,
  source: 'database' as const,
  credentialId: 1,
  credentialName: 'doro-bot',
};

describe('ISS-002 unified poller comment ingest pipeline', () => {
  const originalGateEnv = process.env.PASSIVE_RESPONSE_GATE_ENABLED;
  const originalDefaultSpaceEnv = process.env.DEFAULT_MEMORY_SPACE_ID;

  beforeEach(() => {
    delete process.env.PASSIVE_RESPONSE_GATE_ENABLED;
    delete process.env.DEFAULT_MEMORY_SPACE_ID;
    setCommentEventEnqueuerForTest(null);
    clearMemorySpaceCacheForTest();
    recordObservabilityEventMock.mockClear();
    loadBilibiliRuntimeConfigMock.mockReset();
    fetchMock.mockReset();
    mockPrisma.bilibiliVideo.findUnique.mockReset();
    mockPrisma.bilibiliVideo.update.mockReset();
    mockPrisma.comment.findMany.mockReset();
    mockPrisma.comment.createMany.mockReset();
    mockPrisma.commentQueueBacklog.findUnique.mockReset();
    mockPrisma.commentQueueBacklog.upsert.mockReset();
    mockPrisma.commentQueueBacklog.update.mockReset();
    mockPrisma.memorySpace.findMany.mockReset();

    loadBilibiliRuntimeConfigMock.mockResolvedValue(runtimeConfig);
    mockPrisma.bilibiliVideo.findUnique.mockResolvedValue({
      id: 10,
      bvid: 'BV1xx411c7mD',
      aid: 9001,
      last_rpid: 100,
    });
    mockPrisma.bilibiliVideo.update.mockResolvedValue(undefined);
    mockPrisma.comment.findMany.mockResolvedValue([]);
    mockPrisma.comment.createMany.mockImplementation(async (args: { data: unknown[] }) => ({
      count: args.data.length,
    }));
    mockPrisma.commentQueueBacklog.findUnique.mockResolvedValue(null);
    mockPrisma.commentQueueBacklog.upsert.mockResolvedValue({ id: 77 });
    mockPrisma.memorySpace.findMany.mockResolvedValue([]);
  });

  afterEach(() => {
    setCommentEventEnqueuerForTest(null);
    clearMemorySpaceCacheForTest();
    if (originalGateEnv === undefined) delete process.env.PASSIVE_RESPONSE_GATE_ENABLED;
    else process.env.PASSIVE_RESPONSE_GATE_ENABLED = originalGateEnv;
    if (originalDefaultSpaceEnv === undefined) delete process.env.DEFAULT_MEMORY_SPACE_ID;
    else process.env.DEFAULT_MEMORY_SPACE_ID = originalDefaultSpaceEnv;
  });

  it('enqueues @self and triggerKeyword comments while gating out non-invoking comments', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const enqueued: Array<Record<string, unknown>> = [];
    setCommentEventEnqueuerForTest(async (payload) => {
      enqueued.push(payload);
      return { queued: true };
    });

    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            replies: [
              { rpid: 103, mid: 1, content: { message: '@doro-bot 在不在' }, parent: 0, ctime: 1700000003 },
              { rpid: 102, mid: 2, content: { message: '请问这个怎么配置' }, parent: 0, ctime: 1700000002 },
              { rpid: 101, mid: 3, content: { message: '路过看看风景' }, parent: 0, ctime: 1700000001 },
            ],
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ code: 0, data: { replies: [] } }),
      });

    const result = await pollVideoById(10);

    expect(result).toMatchObject({
      status: 'completed',
      comments: 3,
      events_injected: 3,
    });
    // All 3 comments persisted to DB for audit trail
    expect(mockPrisma.comment.createMany).toHaveBeenCalledTimes(1);
    // Only @self (103) and triggerKeyword (102) enqueued; non-invoking (101) gated out
    expect(enqueued).toHaveLength(2);
    expect(enqueued.map((p) => p.comment_id)).toEqual(['103', '102']);
    expect(enqueued[0]).toMatchObject({
      platform: 'bilibili',
      source: 'poller',
      persona_id: 'doro-bot',
      video_id: 'BV1xx411c7mD',
    });
    expect(recordObservabilityEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        event_type: 'passive_response_gate',
        comment_id: '101',
        status: 'gated_out',
      }),
    );

    infoSpy.mockRestore();
  });

  it('persists CommentQueueBacklog when BullMQ enqueue is unavailable before advancing last_rpid', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setCommentEventEnqueuerForTest(async () => ({
      queued: false,
      error: 'redis_unavailable',
    }));

    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            replies: [
              { rpid: 205, mid: 9, content: { message: '请问如何开启轮询' }, parent: 0, ctime: 1700000005 },
            ],
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ code: 0, data: { replies: [] } }),
      });

    const result = await pollVideoById(10);

    expect(result.status).toBe('completed');
    expect(mockPrisma.commentQueueBacklog.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { canonical_comment_id: 'bilibili:205' },
        create: expect.objectContaining({
          platform: 'bilibili',
          comment_id: '205',
          source: 'poller',
          status: 'pending_requeue',
          last_error: 'redis_unavailable',
        }),
      }),
    );
    // Watermark advanced safely after durable comment + backlog persistence
    expect(mockPrisma.bilibiliVideo.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 10 },
        data: expect.objectContaining({ last_rpid: 205n, last_poll_status: 'ok' }),
      }),
    );

    infoSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('propagates resolved production memory_space_id into enqueued job payloads and backlog records (W2-01)', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const enqueued: Array<Record<string, unknown>> = [];
    setCommentEventEnqueuerForTest(async (payload) => {
      enqueued.push(payload);
      return { queued: true };
    });

    // Persona space takes priority over companion:system
    mockPrisma.memorySpace.findMany.mockResolvedValue([
      { id: 2, space_key: 'companion:system' },
      { id: 9, space_key: 'persona:doro-bot' },
    ]);

    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            replies: [
              { rpid: 301, mid: 1, content: { message: '@doro-bot 记得我吗' }, parent: 0, ctime: 1700000301 },
            ],
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ code: 0, data: { replies: [] } }),
      });

    await pollVideoById(10);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0].memory_space_id).toBe(9);

    // Fallback to DEFAULT_MEMORY_SPACE_ID when DB has no matching space and backlog persists it
    clearMemorySpaceCacheForTest();
    process.env.DEFAULT_MEMORY_SPACE_ID = '42';
    mockPrisma.memorySpace.findMany.mockResolvedValue([]);
    setCommentEventEnqueuerForTest(async () => ({ queued: false, error: 'redis_down' }));

    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            replies: [
              { rpid: 302, mid: 2, content: { message: '请问怎么配置' }, parent: 0, ctime: 1700000302 },
            ],
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ code: 0, data: { replies: [] } }),
      });

    await pollVideoById(10);
    const upsertArg = mockPrisma.commentQueueBacklog.upsert.mock.calls.at(-1)?.[0] as {
      create?: { payload_json?: string };
    };
    const parsedBacklogPayload = JSON.parse(upsertArg.create?.payload_json ?? '{}') as Record<string, unknown>;
    expect(parsedBacklogPayload.memory_space_id).toBe(42);

    infoSpy.mockRestore();
    warnSpy.mockRestore();
  });
});
