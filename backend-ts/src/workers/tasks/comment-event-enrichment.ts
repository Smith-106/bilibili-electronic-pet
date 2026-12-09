/**
 * Parallel context enrichment (knowledge, search, memory recall, role cards)
 * and generation risk-flag assembly extracted from comment-event-processor.ts (ISS-008).
 */

import type { WorkerServices } from '../../services/interfaces.js';
import type { MemoryContext } from '../../app/memory/types.js';
import type { KnowledgeEntry, RoleCardValue } from '../../models/entities.js';

export interface ResolvedRoleCard {
  key: string;
  enabled: boolean;
  system_prompt: string;
  tone: RoleCardValue;
  constraints: RoleCardValue;
}

export interface CommentEnrichmentResult {
  knowledgeEntries: Array<Partial<KnowledgeEntry>>;
  knowledgeContext: string;
  knowledgeError: string | null;
  searchItems: Array<{ source: string }>;
  searchContext: string;
  searchError: string | null;
  memoryContext: MemoryContext | undefined;
  memoryRecallError: string | null;
  explicitRoleCard: ResolvedRoleCard | undefined;
  activeRoleCard: ResolvedRoleCard | undefined;
}

export async function enrichCommentContext(params: {
  contentQuery: string;
  commentId: string;
  traceId: string;
  memorySpaceId?: number;
  roleCardKey?: string;
  services: WorkerServices;
}): Promise<CommentEnrichmentResult> {
  const { contentQuery, commentId, traceId, memorySpaceId, roleCardKey, services } = params;

  const recordDegradedStage = (stage: 'knowledge' | 'search' | 'memory_recall', errorClass: string) => {
    void Promise.resolve(
      services.recordObservabilityEvent({
        event_type: 'context_enrichment_degraded',
        trace_id: traceId,
        comment_id: commentId,
        status: 'degraded',
        metadata: { stage, error_class: errorClass },
      }),
    ).catch(() => {});
  };

  const [knowledgeOutcome, searchOutcome, memoryOutcome, explicitCardRow, activeCardRow] = await Promise.all([
    (async () => {
      try {
        const entries = await services.searchKnowledge(contentQuery);
        return {
          entries,
          context: services.buildKnowledgeContext(entries),
          error: null as string | null,
        };
      } catch (exc) {
        recordDegradedStage('knowledge', exc instanceof Error ? exc.name : typeof exc);
        return {
          entries: [] as Array<Partial<KnowledgeEntry>>,
          context: '',
          error: `${(exc as Error).constructor.name}: ${(exc as Error).message}`,
        };
      }
    })(),
    (async () => {
      try {
        const searchResult = await services.searchWeb(contentQuery);
        const items = searchResult.items;
        const context = services.buildSearchContext(items);
        let error: string | null = null;
        if (searchResult.error_type) {
          error = `${searchResult.error_type}: ${searchResult.error_message || ''}`.trim();
          recordDegradedStage('search', searchResult.error_type);
        }
        return { items, context, error };
      } catch (exc) {
        recordDegradedStage('search', exc instanceof Error ? exc.name : typeof exc);
        return {
          items: [] as Array<{ source: string }>,
          context: '',
          error: `${(exc as Error).constructor.name}: ${(exc as Error).message}`,
        };
      }
    })(),
    (async () => {
      if (typeof memorySpaceId !== 'number') {
        return { context: undefined as MemoryContext | undefined, error: null as string | null };
      }
      try {
        const context = await services.recallMemory(memorySpaceId);
        return { context, error: null as string | null };
      } catch (exc) {
        recordDegradedStage('memory_recall', exc instanceof Error ? exc.name : typeof exc);
        return {
          context: undefined as MemoryContext | undefined,
          error: `${(exc as Error).constructor.name}: ${(exc as Error).message}`,
        };
      }
    })(),
    roleCardKey ? services.getRoleCardByKey(roleCardKey) : Promise.resolve(null),
    services.getActiveRoleCard(),
  ]);

  const toResolvedCard = (
    row: { key: string; enabled: boolean; system_prompt: string; tone: RoleCardValue; constraints: RoleCardValue } | null,
  ): ResolvedRoleCard | undefined => {
    if (!row || !row.enabled) return undefined;
    return {
      key: row.key,
      enabled: row.enabled,
      system_prompt: row.system_prompt,
      tone: row.tone,
      constraints: row.constraints,
    };
  };

  return {
    knowledgeEntries: knowledgeOutcome.entries,
    knowledgeContext: knowledgeOutcome.context,
    knowledgeError: knowledgeOutcome.error,
    searchItems: searchOutcome.items,
    searchContext: searchOutcome.context,
    searchError: searchOutcome.error,
    memoryContext: memoryOutcome.context,
    memoryRecallError: memoryOutcome.error,
    explicitRoleCard: toResolvedCard(explicitCardRow),
    activeRoleCard: toResolvedCard(activeCardRow),
  };
}

export function buildGenerationFlags(
  enrichment: CommentEnrichmentResult,
  generation: {
    provider: string;
    used_fallback: boolean;
    resolved_role_profile?: string;
    resolved_role_card_key?: string | null;
    error_type?: string | null;
    error_message?: string | null;
  },
): Record<string, unknown> {
  const flags: Record<string, unknown> = {
    llm_provider: generation.provider,
    llm_fallback: generation.used_fallback,
    knowledge_hit: enrichment.knowledgeEntries.length > 0,
    knowledge_categories: enrichment.knowledgeEntries.map((e) => e.category),
    search_hit: enrichment.searchItems.length > 0,
    search_sources: enrichment.searchItems.map((i) => i.source),
    memory_hit: (enrichment.memoryContext?.items.length ?? 0) > 0,
    memory_recall_count: enrichment.memoryContext?.items.length ?? 0,
    role_profile: generation.resolved_role_profile,
    role_card_key: generation.resolved_role_card_key,
  };
  if (enrichment.knowledgeError) flags.knowledge_error = enrichment.knowledgeError;
  if (enrichment.searchError) flags.search_error = enrichment.searchError;
  if (enrichment.memoryRecallError) flags.memory_recall_error = enrichment.memoryRecallError;
  if (generation.error_type) flags.llm_error_type = generation.error_type;
  if (generation.error_message) flags.llm_error_message = generation.error_message;
  return flags;
}
