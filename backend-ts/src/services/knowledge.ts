/**
 * Knowledge services for context building
 * Migrated from Python: app/services/knowledge.py
 */

import type { SearchKnowledgeService, BuildKnowledgeContextService } from './interfaces.js';
import type { KnowledgeEntry } from '../models/entities.js';
import { computeTokenOverlapScore, extractQueryTerms } from '../lib/cjk-tokenizer.js';
import { searchKnowledge as dbSearchKnowledge } from './db-queries.js';
import { recordObservabilityEvent, ensureTraceId } from './observability.js';
import { createLogger } from '../lib/logger.js';

const log = createLogger('knowledge');

const MAX_KNOWLEDGE_SUB_TERMS = 5;
const KNOWLEDGE_EXPANSION_THRESHOLD = 5;
const MAX_KNOWLEDGE_RESULTS = 10;

function knowledgeEntrySignature(entry: Partial<KnowledgeEntry>): string {
  if (typeof entry.id === 'number') {
    return `id:${entry.id}`;
  }
  const title = 'title' in entry && typeof entry.title === 'string' ? entry.title : '';
  const question = 'question' in entry && typeof entry.question === 'string' ? entry.question : '';
  const answer = 'answer' in entry && typeof entry.answer === 'string' ? entry.answer : '';
  const category = 'category' in entry && typeof entry.category === 'string' ? entry.category : '';
  return `${title}::${question}::${answer}::${category}`;
}

function knowledgeEntrySearchableText(entry: Partial<KnowledgeEntry>): string {
  const parts: string[] = [];
  if ('title' in entry && typeof entry.title === 'string') parts.push(entry.title);
  if ('question' in entry && typeof entry.question === 'string') parts.push(entry.question);
  if ('category' in entry && typeof entry.category === 'string') parts.push(entry.category);
  if ('answer' in entry && typeof entry.answer === 'string') parts.push(entry.answer);
  return parts.join(' ');
}

/**
 * Search knowledge base with CJK multi-term expansion and overlap reranking (W2-01).
 * Migrated from: app.services.knowledge.search_knowledge
 */
export const searchKnowledge: SearchKnowledgeService = async (query) => {
  try {
    const primaryResults = await dbSearchKnowledge(query);
    if (primaryResults.length >= KNOWLEDGE_EXPANSION_THRESHOLD) {
      return primaryResults.slice(0, MAX_KNOWLEDGE_RESULTS);
    }

    const normalizedQuery = query.trim().toLowerCase();
    const subTerms = extractQueryTerms(query, MAX_KNOWLEDGE_SUB_TERMS).filter(
      (term) => term !== normalizedQuery,
    );
    if (subTerms.length === 0) {
      return primaryResults;
    }

    const settled = await Promise.allSettled(subTerms.map((term) => dbSearchKnowledge(term)));
    const seen = new Set<string>();
    const merged: Array<{ entry: Partial<KnowledgeEntry>; index: number }> = [];

    const appendEntries = (entries: Array<Partial<KnowledgeEntry>>) => {
      for (const entry of entries) {
        const sig = knowledgeEntrySignature(entry);
        if (seen.has(sig)) continue;
        seen.add(sig);
        merged.push({ entry, index: merged.length });
      }
    };

    appendEntries(primaryResults);
    for (const outcome of settled) {
      if (outcome.status === 'fulfilled') {
        appendEntries(outcome.value);
      }
    }

    if (merged.length <= 1) {
      return merged.map((m) => m.entry);
    }

    merged.sort((a, b) => {
      const scoreDiff =
        computeTokenOverlapScore(query, knowledgeEntrySearchableText(b.entry)) -
        computeTokenOverlapScore(query, knowledgeEntrySearchableText(a.entry));
      return scoreDiff !== 0 ? scoreDiff : a.index - b.index;
    });

    return merged.slice(0, MAX_KNOWLEDGE_RESULTS).map((m) => m.entry);
  } catch (error) {
    // OBS-005: KB 不可用 fail-open 返回 [] (非 task 路径无 durable 捕获), 原仅 console.
    // 补 fire-and-forget event 使 KB 降级可追踪 (task 路径已捕获 knowledge_error, 此处补流级信号).
    void recordObservabilityEvent({
      event_type: 'knowledge_search_failed',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: { query, error: error instanceof Error ? error.message : String(error) },
    }).catch((err: unknown) => {
      log.warn('knowledge_search_failed_event_record_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
    log.error('Error searching knowledge', error);
    return [];
  }
};

/**
 * Build knowledge context from entries
 * Migrated from: app.services.knowledge.build_knowledge_context
 */
export const buildKnowledgeContext: BuildKnowledgeContextService = (entries) => {
  if (!entries || entries.length === 0) {
    return '';
  }

  // Build context string from knowledge entries
  const contextParts: string[] = [];

  for (const entry of entries) {
    const question = 'question' in entry ? entry.question : null;
    const answer = 'answer' in entry ? entry.answer : null;

    if (question && answer) {
      contextParts.push(`Q: ${question}\nA: ${answer}`);
    } else if (answer && typeof answer === 'string') {
      contextParts.push(answer);
    } else if ('category' in entry && entry.category) {
      contextParts.push(`Category: ${entry.category}`);
    }
  }

  if (contextParts.length === 0) {
    return '';
  }

  return `Knowledge Context:\n${contextParts.join('\n\n')}\n`;
};
