import { createMemoryRepository, type MemoryRepository } from '../../infra/db/repositories/memory-repository.js';
import { parseEnvFloat, parseEnvInt } from '../../lib/env-parse.js';
import type {
  CreateMemorySpaceInput,
  ListIdentityLinkOptions,
  ListMemoryGrantOptions,
  ListMemoryItemOptions,
  ListMemorySpaceOptions,
  MemoryItemRecord,
  MemoryService,
  RecallMemoryResult,
  UpsertIdentityLinkInput,
  UpsertMemoryGrantInput,
  UpsertMemoryItemInput,
} from './types.js';

// D3 会话记忆召回 (TASK-004 G4, C-003): MEMORY_RECALL_LIMIT 控制注入 LLM 的记忆条目上限,
// 防爆 context window. env 走 process.env 内联读取 (与 llm-client.ts loadLLMConfig 同 pattern,
// 非 env-config 中心列表 — TASK-003 发现). 非正整数/越界回退默认 20.
const DEFAULT_MEMORY_RECALL_LIMIT = 20;
const MAX_MEMORY_RECALL_LIMIT = 1000;

function resolveMemoryRecallLimit(): number {
  return parseEnvInt(process.env.MEMORY_RECALL_LIMIT, DEFAULT_MEMORY_RECALL_LIMIT, 1, MAX_MEMORY_RECALL_LIMIT, {
    overflow: 'clamp-max',
  });
}

// G4 可信度阈值过滤 (TASK-M3-004): MEMORY_CONFIDENCE_THRESHOLD 控制 recall 只召回高可信度记忆.
// 默认 0 → 不过滤, byte-for-byte 全量召回 (backward-compat, 用户 opt-in 设 0.5 启用过滤).
// env 走 process.env 内联读取 (与 resolveMemoryRecallLimit 同 pattern, C-009 零 migration).
// 非有限数/负数回退默认 0 (fail-open, 不阻断召回). >1 视为 1 (只召回 confidence=1).
const DEFAULT_MEMORY_CONFIDENCE_THRESHOLD = 0;
// W2-01: 记忆召回时间衰减半衰期（天，默认 90 天；0 表示关闭衰减）与可选全局 TTL（天，默认 0 表示仅按条目过期字段过滤）
const DEFAULT_MEMORY_DECAY_HALF_LIFE_DAYS = 90;
const DEFAULT_MEMORY_RECALL_TTL_DAYS = 0;
const MAX_MEMORY_TIME_DAYS = 3650;
const MS_PER_DAY = 86_400_000;
const DEFAULT_REPOSITORY_PAGE_LIMIT = 1000;
const MAX_REPOSITORY_PAGE_LIMIT = 10_000;
const MAX_RECALL_CANDIDATE_PAGES = 3;

function resolveConfidenceThreshold(): number {
  return parseEnvFloat(process.env.MEMORY_CONFIDENCE_THRESHOLD, DEFAULT_MEMORY_CONFIDENCE_THRESHOLD, 0, 1, {
    overflow: 'clamp-max',
  });
}

function resolveDecayHalfLifeDays(): number {
  return parseEnvFloat(
    process.env.MEMORY_DECAY_HALF_LIFE_DAYS,
    DEFAULT_MEMORY_DECAY_HALF_LIFE_DAYS,
    0,
    MAX_MEMORY_TIME_DAYS,
    { overflow: 'clamp-max' },
  );
}

function resolveRecallTtlDays(): number {
  return parseEnvFloat(
    process.env.MEMORY_RECALL_TTL_DAYS,
    DEFAULT_MEMORY_RECALL_TTL_DAYS,
    0,
    MAX_MEMORY_TIME_DAYS,
    { overflow: 'clamp-max' },
  );
}

function resolveCandidatePageSize(): number {
  return parseEnvInt(
    process.env.MEMORY_LIST_LIMIT,
    DEFAULT_REPOSITORY_PAGE_LIMIT,
    1,
    MAX_REPOSITORY_PAGE_LIMIT,
  );
}

/**
 * 从 item_metadata.confidence 读取可信度 (number 0-1).
 * 缺失/非有限数视为 0 (低优先级), 不抛错 — recall fail-open 不阻断主流程.
 */
function readConfidence(item: MemoryItemRecord): number {
  const raw = item.item_metadata?.confidence;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return 0;
  }
  return raw;
}

/**
 * 判断单条记忆是否已超出条目级 expires_at / ttl_seconds 或全局 MEMORY_RECALL_TTL_DAYS。
 */
function isMemoryExpired(item: MemoryItemRecord, nowMs: number, globalTtlDays: number): boolean {
  const meta = item.item_metadata;
  if (meta && typeof meta === 'object') {
    const rawExpiresAt = meta.expires_at;
    if (typeof rawExpiresAt === 'number' && Number.isFinite(rawExpiresAt)) {
      if (rawExpiresAt <= nowMs) return true;
    } else if (typeof rawExpiresAt === 'string' && rawExpiresAt.trim() !== '') {
      const parsedMs = Date.parse(rawExpiresAt);
      if (Number.isFinite(parsedMs) && parsedMs <= nowMs) return true;
    }

    const rawTtlSeconds = meta.ttl_seconds;
    if (typeof rawTtlSeconds === 'number' && Number.isFinite(rawTtlSeconds) && rawTtlSeconds > 0) {
      if (item.updated_at.getTime() + rawTtlSeconds * 1000 <= nowMs) return true;
    }
  }

  if (globalTtlDays > 0) {
    const ageMs = nowMs - item.updated_at.getTime();
    if (ageMs > globalTtlDays * MS_PER_DAY) return true;
  }

  return false;
}

/**
 * 计算按指数时间衰减加权后的召回得分: confidence * 0.5^(ageDays / halfLifeDays)。
 * halfLifeDays <= 0 时关闭衰减，直接返回原始 confidence。
 */
function computeDecayedScore(item: MemoryItemRecord, nowMs: number, halfLifeDays: number): number {
  const confidence = readConfidence(item);
  if (confidence <= 0 || halfLifeDays <= 0) {
    return confidence;
  }
  const ageDays = Math.max(0, (nowMs - item.updated_at.getTime()) / MS_PER_DAY);
  return confidence * Math.pow(0.5, ageDays / halfLifeDays);
}

export function createMemoryService(repository: MemoryRepository = createMemoryRepository()): MemoryService {
  return {
    async listSpaces(filters?: ListMemorySpaceOptions) {
      return repository.listSpaces(filters);
    },

    async listAccessibleSpaces(subjectType: string, subjectId: string) {
      const grants = await repository.listGrants({
        subjectType,
        subjectId,
      });

      const spaceIds = [...new Set(grants.map((grant) => grant.space_id))];
      if (!spaceIds.length) {
        return [];
      }

      return repository.listSpaces({ ids: spaceIds });
    },

    async createSpace(input: CreateMemorySpaceInput) {
      return repository.createSpace(input);
    },

    async listItems(filters?: ListMemoryItemOptions) {
      return repository.listItems(filters);
    },

    async listSpaceItems(spaceId: number) {
      return repository.listItems({ spaceId });
    },

    async upsertItem(input: UpsertMemoryItemInput) {
      return repository.upsertItem(input);
    },

    async deleteItem(input: { itemId: number; spaceId?: number }) {
      if (!repository.deleteItem) {
        return null;
      }
      return repository.deleteItem(input);
    },

    // D3 会话记忆召回 (TASK-004 G4 / W2-01):
    // 1. 按时间倒序分页采样候选（首页打满时继续采样有界后继页，避免单页盲截断淘汰高置信度记忆）
    // 2. 应用条目级 TTL (expires_at / ttl_seconds) 与全局 MEMORY_RECALL_TTL_DAYS 过期过滤
    // 3. 应用 MEMORY_CONFIDENCE_THRESHOLD 原始置信度阈值过滤
    // 4. 按时间衰减加权分 (confidence * 0.5^(ageDays / halfLifeDays)) DESC + updated_at DESC + id DESC 排序并取 top-K
    async recall(spaceId: number): Promise<RecallMemoryResult> {
      const limit = resolveMemoryRecallLimit();
      const threshold = resolveConfidenceThreshold();
      const halfLifeDays = resolveDecayHalfLifeDays();
      const globalTtlDays = resolveRecallTtlDays();
      const pageSize = resolveCandidatePageSize();
      const nowMs = Date.now();

      const firstPage = await repository.listItems({ spaceId });
      const candidates: MemoryItemRecord[] = [...firstPage];

      if (firstPage.length >= pageSize) {
        const seenIds = new Set(firstPage.map((item) => item.id));
        for (let page = 1; page < MAX_RECALL_CANDIDATE_PAGES; page += 1) {
          const nextPage = await repository.listItems({
            spaceId,
            offset: page * pageSize,
            limit: pageSize,
          });
          if (nextPage.length === 0) {
            break;
          }
          for (const item of nextPage) {
            if (!seenIds.has(item.id)) {
              seenIds.add(item.id);
              candidates.push(item);
            }
          }
          if (nextPage.length < pageSize) {
            break;
          }
        }
      }

      const activeItems = candidates.filter((item) => !isMemoryExpired(item, nowMs, globalTtlDays));
      const filtered = threshold > 0 ? activeItems.filter((item) => readConfidence(item) >= threshold) : activeItems;
      const scored = filtered.map((item) => ({
        item,
        score: computeDecayedScore(item, nowMs, halfLifeDays),
      }));
      scored.sort((a, b) => {
        const scoreDiff = b.score - a.score;
        if (scoreDiff !== 0) {
          return scoreDiff;
        }
        const timeDiff = b.item.updated_at.getTime() - a.item.updated_at.getTime();
        if (timeDiff !== 0) {
          return timeDiff;
        }
        return b.item.id - a.item.id;
      });
      return {
        items: scored.slice(0, limit).map((entry) => entry.item),
        limit,
      };
    },

    async listGrants(filters?: ListMemoryGrantOptions) {
      return repository.listGrants(filters);
    },

    async listSpaceGrants(spaceId: number) {
      return repository.listGrants({ spaceId });
    },

    async listSubjectGrants(subjectType: string, subjectId: string) {
      return repository.listGrants({
        subjectType,
        subjectId,
      });
    },

    async grantSpaceAccess(input: UpsertMemoryGrantInput) {
      return repository.upsertGrant(input);
    },

    async listIdentityLinks(filters?: ListIdentityLinkOptions) {
      return repository.listIdentityLinks(filters);
    },

    async linkIdentity(input: UpsertIdentityLinkInput) {
      return repository.upsertIdentityLink(input);
    },
  };
}

// Testing exports: recall 排序/截断/阈值过滤/TTL/时间衰减逻辑的纯函数 (memory-recall.test.ts 单测, 不依赖 DB).
export const __memoryServiceTesting = {
  resolveMemoryRecallLimit,
  resolveConfidenceThreshold,
  resolveDecayHalfLifeDays,
  resolveRecallTtlDays,
  readConfidence,
  isMemoryExpired,
  computeDecayedScore,
};
