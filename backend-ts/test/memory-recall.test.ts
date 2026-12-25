import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMemoryService, __memoryServiceTesting } from '../src/app/memory/memory-service.js';
import type { MemoryItemRecord } from '../src/app/memory/types.js';
import type { MemoryRepository } from '../src/infra/db/repositories/memory-repository.js';
import { __llmClientTesting } from '../src/services/llm-client.js';

// MEMORY_RECALL_LIMIT + MEMORY_CONFIDENCE_THRESHOLD env (TASK-004 G4 / TASK-M3-004 G4): 与 llm-client.ts
// loadLLMConfig 同 process.env 内联读取 pattern (TASK-003 发现 trackedEnvKeys 是各测试文件本地 const, 非中心列表
// — 故本文件独立维护).
const trackedEnvKeys = [
  'MEMORY_RECALL_LIMIT',
  'MEMORY_CONFIDENCE_THRESHOLD',
  'MEMORY_DECAY_HALF_LIFE_DAYS',
  'MEMORY_RECALL_TTL_DAYS',
  'MEMORY_LIST_LIMIT',
] as const;

const originalEnv = Object.fromEntries(trackedEnvKeys.map((key) => [key, process.env[key]])) as Record<
  (typeof trackedEnvKeys)[number],
  string | undefined
>;

function clearTrackedEnv(): void {
  for (const key of trackedEnvKeys) {
    delete process.env[key];
  }
}

function restoreTrackedEnv(): void {
  clearTrackedEnv();
  for (const key of trackedEnvKeys) {
    if (originalEnv[key] !== undefined) {
      process.env[key] = originalEnv[key];
    }
  }
}

function buildItem(overrides: Partial<MemoryItemRecord> & { id: number }): MemoryItemRecord {
  const base: MemoryItemRecord = {
    id: overrides.id,
    space_id: 1,
    item_key: `item-${overrides.id}`,
    content: `content-${overrides.id}`,
    content_type: 'note',
    source: 'operator',
    item_metadata: {},
    created_at: new Date('2026-01-01T00:00:00.000Z'),
    updated_at: new Date('2026-01-01T00:00:00.000Z'),
  };
  return { ...base, ...overrides };
}

function buildRepository(itemsBySpaceId: Record<number, MemoryItemRecord[]>): MemoryRepository {
  const repo: MemoryRepository = {
    listSpaces: vi.fn(async () => []),
    createSpace: vi.fn(async () => ({}) as never),
    listItems: vi.fn(async (filters) => {
      if (typeof filters?.spaceId === 'number') {
        return itemsBySpaceId[filters.spaceId] ?? [];
      }
      return [];
    }),
    upsertItem: vi.fn(async () => ({}) as never),
    listGrants: vi.fn(async () => []),
    upsertGrant: vi.fn(async () => ({}) as never),
    listIdentityLinks: vi.fn(async () => []),
    upsertIdentityLink: vi.fn(async () => ({}) as never),
  };
  return repo;
}

beforeEach(() => {
  clearTrackedEnv();
});

afterEach(() => {
  restoreTrackedEnv();
});

describe('D3 memory recall (TASK-004 G4, C-003/C-009)', () => {
  describe('resolveMemoryRecallLimit', () => {
    it('defaults to 20 when env unset', () => {
      expect(__memoryServiceTesting.resolveMemoryRecallLimit()).toBe(20);
    });

    it('honors a positive integer env value', () => {
      process.env.MEMORY_RECALL_LIMIT = '3';
      expect(__memoryServiceTesting.resolveMemoryRecallLimit()).toBe(3);
    });

    it('falls back to 20 for non-positive or NaN values', () => {
      for (const v of ['0', '-5', 'abc', '']) {
        process.env.MEMORY_RECALL_LIMIT = v;
        expect(__memoryServiceTesting.resolveMemoryRecallLimit()).toBe(20);
      }
    });

    it('clamps to MAX (1000) to defeat context-window bypass', () => {
      process.env.MEMORY_RECALL_LIMIT = '99999';
      expect(__memoryServiceTesting.resolveMemoryRecallLimit()).toBe(1000);
    });
  });

  describe('readConfidence', () => {
    it('returns metadata.confidence when it is a finite number', () => {
      expect(__memoryServiceTesting.readConfidence(buildItem({ id: 1, item_metadata: { confidence: 0.8 } }))).toBe(0.8);
    });

    it('returns 0 when confidence missing or non-finite (fail-open, no throw)', () => {
      expect(__memoryServiceTesting.readConfidence(buildItem({ id: 1, item_metadata: {} }))).toBe(0);
      expect(__memoryServiceTesting.readConfidence(buildItem({ id: 1, item_metadata: { confidence: 'high' } }))).toBe(0);
      expect(__memoryServiceTesting.readConfidence(buildItem({ id: 1, item_metadata: { confidence: NaN } }))).toBe(0);
      expect(__memoryServiceTesting.readConfidence(buildItem({ id: 1, item_metadata: { confidence: Infinity } }))).toBe(0);
    });
  });

  describe('resolveConfidenceThreshold (TASK-M3-004 G4)', () => {
    it('defaults to 0 (byte-for-byte full recall) when env unset', () => {
      expect(__memoryServiceTesting.resolveConfidenceThreshold()).toBe(0);
    });

    it('honors a valid threshold in [0, 1]', () => {
      process.env.MEMORY_CONFIDENCE_THRESHOLD = '0.5';
      expect(__memoryServiceTesting.resolveConfidenceThreshold()).toBe(0.5);
      process.env.MEMORY_CONFIDENCE_THRESHOLD = '1';
      expect(__memoryServiceTesting.resolveConfidenceThreshold()).toBe(1);
    });

    it('clamps >1 to 1 (strictest, only confidence=1 recalled)', () => {
      process.env.MEMORY_CONFIDENCE_THRESHOLD = '2';
      expect(__memoryServiceTesting.resolveConfidenceThreshold()).toBe(1);
    });

    it('falls back to 0 for non-finite or negative values (fail-open)', () => {
      for (const v of ['-0.5', 'abc', 'NaN', '']) {
        process.env.MEMORY_CONFIDENCE_THRESHOLD = v;
        expect(__memoryServiceTesting.resolveConfidenceThreshold()).toBe(0);
      }
    });
  });

  describe('recall confidence threshold filtering (TASK-M3-004 G4)', () => {
    it('threshold=0 recalls full set byte-for-byte (backward-compat, no filtering)', async () => {
      // Mixed confidence incl. 0 and low values — threshold=0 MUST recall all.
      const items: MemoryItemRecord[] = [
        buildItem({ id: 1, item_metadata: { confidence: 0 }, updated_at: new Date('2026-01-01T00:00:00.000Z') }),
        buildItem({ id: 2, item_metadata: { confidence: 0.9 }, updated_at: new Date('2026-01-02T00:00:00.000Z') }),
        buildItem({ id: 3, item_metadata: { confidence: 0.1 }, updated_at: new Date('2026-01-03T00:00:00.000Z') }),
      ];
      const repo = buildRepository({ 1: items });
      const service = createMemoryService(repo);

      const result = await service.recall(1);

      // All 3 recalled (sorted by confidence DESC: 0.9, 0.1, 0).
      expect(result.items.map((i) => i.id)).toEqual([2, 3, 1]);
      expect(result.limit).toBe(20);
    });

    it('threshold=0.5 filters out items below threshold (keeps only confidence >= 0.5)', async () => {
      const items: MemoryItemRecord[] = [
        buildItem({ id: 1, item_metadata: { confidence: 0 }, updated_at: new Date('2026-01-01T00:00:00.000Z') }),
        buildItem({ id: 2, item_metadata: { confidence: 0.9 }, updated_at: new Date('2026-01-02T00:00:00.000Z') }),
        buildItem({ id: 3, item_metadata: { confidence: 0.4 }, updated_at: new Date('2026-01-03T00:00:00.000Z') }),
        buildItem({ id: 4, item_metadata: { confidence: 0.5 }, updated_at: new Date('2026-01-04T00:00:00.000Z') }),
        buildItem({ id: 5, item_metadata: { confidence: 0.6 }, updated_at: new Date('2026-01-05T00:00:00.000Z') }),
      ];
      const repo = buildRepository({ 1: items });
      const service = createMemoryService(repo);

      process.env.MEMORY_CONFIDENCE_THRESHOLD = '0.5';
      const result = await service.recall(1);

      // Only confidence >= 0.5 retained (0.9, 0.6, 0.5), sorted DESC.
      expect(result.items.map((i) => i.id)).toEqual([2, 5, 4]);
      expect(result.limit).toBe(20);
    });

    it('threshold>0 returns empty when all items below threshold (fail-open, no throw)', async () => {
      const items: MemoryItemRecord[] = [
        buildItem({ id: 1, item_metadata: { confidence: 0.1 } }),
        buildItem({ id: 2, item_metadata: { confidence: 0.2 } }),
      ];
      const repo = buildRepository({ 1: items });
      const service = createMemoryService(repo);

      process.env.MEMORY_CONFIDENCE_THRESHOLD = '0.5';
      const result = await service.recall(1);

      expect(result.items).toEqual([]);
      expect(result.limit).toBe(20);
    });

    it('threshold=1.0 strictest — only confidence=1 recalled', async () => {
      const items: MemoryItemRecord[] = [
        buildItem({ id: 1, item_metadata: { confidence: 0.99 }, updated_at: new Date('2026-01-01T00:00:00.000Z') }),
        buildItem({ id: 2, item_metadata: { confidence: 1 }, updated_at: new Date('2026-01-02T00:00:00.000Z') }),
        buildItem({ id: 3, item_metadata: { confidence: 0.5 }, updated_at: new Date('2026-01-03T00:00:00.000Z') }),
      ];
      const repo = buildRepository({ 1: items });
      const service = createMemoryService(repo);

      process.env.MEMORY_CONFIDENCE_THRESHOLD = '1';
      const result = await service.recall(1);

      expect(result.items.map((i) => i.id)).toEqual([2]);
    });

    it('threshold>0 filters out items with missing confidence (treated as 0)', async () => {
      const items: MemoryItemRecord[] = [
        buildItem({ id: 1, item_metadata: {}, updated_at: new Date('2026-01-01T00:00:00.000Z') }),
        buildItem({ id: 2, item_metadata: { confidence: 'high' }, updated_at: new Date('2026-01-02T00:00:00.000Z') }),
        buildItem({ id: 3, item_metadata: { confidence: 0.8 }, updated_at: new Date('2026-01-03T00:00:00.000Z') }),
      ];
      const repo = buildRepository({ 1: items });
      const service = createMemoryService(repo);

      process.env.MEMORY_CONFIDENCE_THRESHOLD = '0.5';
      const result = await service.recall(1);

      // Items 1 (missing) and 2 (non-number) read as 0 → filtered. Only id=3 (0.8) survives.
      expect(result.items.map((i) => i.id)).toEqual([3]);
    });

    it('threshold filtering composes with top-K truncation (filter then sort then slice)', async () => {
      // 6 items, 3 below threshold 0.5. Of 3 surviving, top-2 by confidence.
      process.env.MEMORY_RECALL_LIMIT = '2';
      process.env.MEMORY_CONFIDENCE_THRESHOLD = '0.5';
      const items: MemoryItemRecord[] = [
        buildItem({ id: 1, item_metadata: { confidence: 0.1 } }),
        buildItem({ id: 2, item_metadata: { confidence: 0.9 } }),
        buildItem({ id: 3, item_metadata: { confidence: 0.2 } }),
        buildItem({ id: 4, item_metadata: { confidence: 0.7 } }),
        buildItem({ id: 5, item_metadata: { confidence: 0.3 } }),
        buildItem({ id: 6, item_metadata: { confidence: 0.6 } }),
      ];
      const repo = buildRepository({ 1: items });
      const service = createMemoryService(repo);

      const result = await service.recall(1);

      // Surviving: 0.9 (id=2), 0.7 (id=4), 0.6 (id=6). Top-2 by confidence DESC.
      expect(result.items.map((i) => i.id)).toEqual([2, 4]);
      expect(result.limit).toBe(2);
    });
  });

  describe('recall sorting + truncation (C-003)', () => {
    it('returns items sorted by confidence DESC then updated_at DESC then id DESC', async () => {
      // 5 items, mixed confidence + timestamps. Expected order:
      //   id=2 (conf 0.9), id=5 (conf 0.5, latest ts), id=4 (conf 0.5, mid ts), id=3 (conf 0.1), id=1 (conf 0).
      const items: MemoryItemRecord[] = [
        buildItem({ id: 1, item_metadata: { confidence: 0 }, updated_at: new Date('2026-01-05T00:00:00.000Z') }),
        buildItem({ id: 2, item_metadata: { confidence: 0.9 }, updated_at: new Date('2026-01-01T00:00:00.000Z') }),
        buildItem({ id: 3, item_metadata: { confidence: 0.1 }, updated_at: new Date('2026-01-10T00:00:00.000Z') }),
        buildItem({ id: 4, item_metadata: { confidence: 0.5 }, updated_at: new Date('2026-01-08T00:00:00.000Z') }),
        buildItem({ id: 5, item_metadata: { confidence: 0.5 }, updated_at: new Date('2026-01-09T00:00:00.000Z') }),
      ];
      const repo = buildRepository({ 1: items });
      const service = createMemoryService(repo);

      const result = await service.recall(1);

      expect(result.items.map((i) => i.id)).toEqual([2, 5, 4, 3, 1]);
      expect(result.limit).toBe(20);
    });

    it('truncates to top-MEMORY_RECALL_LIMIT (C-003: MUST NOT inject full set)', async () => {
      // 5 items all confidence 0.5 (tie → updated_at DESC + id DESC). Limit=3 → top-3 by recency.
      process.env.MEMORY_RECALL_LIMIT = '3';
      const items: MemoryItemRecord[] = [
        buildItem({ id: 1, updated_at: new Date('2026-01-01T00:00:00.000Z') }),
        buildItem({ id: 2, updated_at: new Date('2026-01-02T00:00:00.000Z') }),
        buildItem({ id: 3, updated_at: new Date('2026-01-03T00:00:00.000Z') }),
        buildItem({ id: 4, updated_at: new Date('2026-01-04T00:00:00.000Z') }),
        buildItem({ id: 5, updated_at: new Date('2026-01-05T00:00:00.000Z') }),
      ];
      const repo = buildRepository({ 1: items });
      const service = createMemoryService(repo);

      const result = await service.recall(1);

      expect(result.items).toHaveLength(3);
      expect(result.limit).toBe(3);
      expect(result.items.map((i) => i.id)).toEqual([5, 4, 3]);
    });

    it('isolates by spaceId (C-009: per-pet space, recall only queries the given space)', async () => {
      const repo = buildRepository({
        1: [buildItem({ id: 1, space_id: 1, content: 'pet-A-memory' })],
        2: [buildItem({ id: 2, space_id: 2, content: 'pet-B-memory' })],
      });
      const service = createMemoryService(repo);

      const resultA = await service.recall(1);
      const resultB = await service.recall(2);

      expect(resultA.items.map((i) => i.content)).toEqual(['pet-A-memory']);
      expect(resultB.items.map((i) => i.content)).toEqual(['pet-B-memory']);
      // spaceId passed through to repository (per-pet isolation enforced at query layer, no schema change).
      expect(repo.listItems).toHaveBeenNthCalledWith(1, { spaceId: 1 });
      expect(repo.listItems).toHaveBeenNthCalledWith(2, { spaceId: 2 });
    });

    it('returns empty items (but valid limit) when space has no memory', async () => {
      const repo = buildRepository({ 1: [] });
      const service = createMemoryService(repo);

      const result = await service.recall(1);

      expect(result.items).toEqual([]);
      expect(result.limit).toBe(20);
    });
  });

  describe('W2-01 TTL filtering, time-decay weighting & multi-page candidate sampling', () => {
    it('filters expired memories by per-item expires_at, ttl_seconds, and global MEMORY_RECALL_TTL_DAYS', async () => {
      const now = new Date('2026-06-10T00:00:00.000Z');
      vi.useFakeTimers();
      vi.setSystemTime(now);

      try {
        process.env.MEMORY_RECALL_TTL_DAYS = '30';
        const items: MemoryItemRecord[] = [
          buildItem({
            id: 1,
            content: 'expired-by-iso',
            item_metadata: { confidence: 0.9, expires_at: '2026-06-01T00:00:00.000Z' },
            updated_at: new Date('2026-06-09T00:00:00.000Z'),
          }),
          buildItem({
            id: 2,
            content: 'expired-by-ttl-seconds',
            item_metadata: { confidence: 0.9, ttl_seconds: 60 },
            updated_at: new Date('2026-06-09T00:00:00.000Z'),
          }),
          buildItem({
            id: 3,
            content: 'expired-by-global-ttl',
            item_metadata: { confidence: 0.9 },
            updated_at: new Date('2026-04-01T00:00:00.000Z'),
          }),
          buildItem({
            id: 4,
            content: 'valid-fresh',
            item_metadata: { confidence: 0.8, expires_at: '2026-06-20T00:00:00.000Z' },
            updated_at: new Date('2026-06-09T00:00:00.000Z'),
          }),
        ];
        const repo = buildRepository({ 1: items });
        const service = createMemoryService(repo);

        const result = await service.recall(1);
        expect(result.items.map((i) => i.id)).toEqual([4]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('applies exponential time-decay weighting so fresh memories outrank stale ones unless disabled', async () => {
      const now = new Date('2026-06-10T00:00:00.000Z');
      vi.useFakeTimers();
      vi.setSystemTime(now);

      try {
        process.env.MEMORY_DECAY_HALF_LIFE_DAYS = '30';
        const items: MemoryItemRecord[] = [
          buildItem({
            id: 1,
            content: 'very-old-high-conf',
            item_metadata: { confidence: 0.95 },
            updated_at: new Date('2025-06-10T00:00:00.000Z'), // 365 days old
          }),
          buildItem({
            id: 2,
            content: 'fresh-mid-conf',
            item_metadata: { confidence: 0.6 },
            updated_at: new Date('2026-06-09T00:00:00.000Z'), // 1 day old
          }),
        ];
        const repo = buildRepository({ 1: items });
        const service = createMemoryService(repo);

        const decayed = await service.recall(1);
        expect(decayed.items.map((i) => i.id)).toEqual([2, 1]);

        // Disabling decay (0) restores raw confidence ordering
        process.env.MEMORY_DECAY_HALF_LIFE_DAYS = '0';
        const undecayed = await service.recall(1);
        expect(undecayed.items.map((i) => i.id)).toEqual([1, 2]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('samples additional pages when page 1 saturates MEMORY_LIST_LIMIT instead of blind truncation', async () => {
      process.env.MEMORY_LIST_LIMIT = '2';
      process.env.MEMORY_RECALL_LIMIT = '2';
      const now = new Date('2026-06-10T00:00:00.000Z');
      vi.useFakeTimers();
      vi.setSystemTime(now);

      try {
        const page1: MemoryItemRecord[] = [
          buildItem({ id: 10, item_metadata: { confidence: 0.1 }, updated_at: now }),
          buildItem({ id: 9, item_metadata: { confidence: 0.2 }, updated_at: now }),
        ];
        const page2: MemoryItemRecord[] = [
          buildItem({ id: 8, item_metadata: { confidence: 0.95 }, updated_at: now }),
        ];
        const repo = buildRepository({ 1: [] });
        vi.mocked(repo.listItems).mockImplementation(async (filters) => {
          if (!filters?.offset) return page1;
          if (filters.offset === 2) return page2;
          return [];
        });
        const service = createMemoryService(repo);

        const result = await service.recall(1);
        expect(repo.listItems).toHaveBeenCalledTimes(2);
        expect(repo.listItems).toHaveBeenNthCalledWith(1, { spaceId: 1 });
        expect(repo.listItems).toHaveBeenNthCalledWith(2, { spaceId: 1, limit: 2, offset: 2 });
        expect(result.items.map((i) => i.id)).toEqual([8, 9]);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe('D3 memoryContext injection into buildMessages (TASK-004 G4, backward-compat)', () => {
  // Build a memoryContext with two items, verify it appears as a user message block.
  it('injects memory items as a 历史记忆 user message when memoryContext provided', () => {
    const memoryContext = {
      items: [
        buildItem({ id: 1, content: 'user said hello', updated_at: new Date('2026-07-01T00:00:00.000Z') }),
        buildItem({ id: 2, content: 'bot replied warmly', updated_at: new Date('2026-07-02T00:00:00.000Z') }),
      ],
      limit: 20,
    };

    const messages = __llmClientTesting.buildMessages(
      'system',
      'comment text',
      'knowledge',
      'search',
      'doro',
      undefined,
      'medium',
      memoryContext,
    );

    const memoryMsg = messages.find((m) => typeof m.content === 'string' && m.content.includes('历史记忆'));
    expect(memoryMsg).toBeDefined();
    expect(memoryMsg?.role).toBe('user');
    expect(memoryMsg?.content).toContain('user said hello');
    expect(memoryMsg?.content).toContain('bot replied warmly');
    expect(memoryMsg?.content).toContain('2026-07-01');
  });

  it('skips memory message when memoryContext is undefined (byte-for-byte single-turn backward-compat)', () => {
    const withoutMemory = __llmClientTesting.buildMessages(
      'system',
      'comment text',
      'knowledge',
      'search',
      'doro',
      undefined,
      'medium',
      undefined,
    );
    const baselineNoMemoryArg = __llmClientTesting.buildMessages(
      'system',
      'comment text',
      'knowledge',
      'search',
      'doro',
      undefined,
      'medium',
    );

    // Passing undefined MUST equal not passing the arg at all (byte-for-byte).
    expect(withoutMemory).toEqual(baselineNoMemoryArg);
    expect(withoutMemory.find((m) => m.content.includes('历史记忆'))).toBeUndefined();
  });

  it('skips memory message when memoryContext.items is empty', () => {
    const messages = __llmClientTesting.buildMessages(
      'system',
      'comment text',
      'knowledge',
      'search',
      'doro',
      undefined,
      'medium',
      { items: [], limit: 20 },
    );

    expect(messages.find((m) => m.content.includes('历史记忆'))).toBeUndefined();
  });
});
