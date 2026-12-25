/**
 * Web search services for context building
 * Migrated from Python: app/services/search_provider.py
 *
 * Enhanced: Multi-query expansion, result reranking, deduplication,
 * snippet truncation, and enriched SearchResult metadata.
 */

import type { SearchWebService, BuildSearchContextService } from './interfaces.js';
import { computeTokenOverlapScore, tokenizeCjk } from '../lib/cjk-tokenizer.js';
import { parseEnvInt } from '../lib/env-parse.js';
import { fetchJson } from '../lib/http-client.js';
import { createLogger } from '../lib/logger.js';
import { ensureTraceId, recordObservabilityEvent } from './observability.js';

const log = createLogger('search');

function emitSearchProviderFailed(provider: string, error: unknown): void {
  void recordObservabilityEvent({
    event_type: 'search_provider_failed',
    trace_id: ensureTraceId(),
    status: 'failed',
    metadata: {
      provider,
      error_class: error instanceof Error ? error.name : typeof error,
    },
  }).catch(() => {});
}

// ============================================================
// Configuration
// ============================================================

interface SearchConfig {
  provider: 'serpapi' | 'bing' | 'google';
  apiKey: string;
  baseUrl: string;
  maxResults: number;
  timeout: number;
}

function loadSearchConfig(): SearchConfig | null {
  const provider = (process.env.SEARCH_PROVIDER || 'serpapi') as SearchConfig['provider'];
  const apiKey = process.env.SEARCH_API_KEY || '';
  // 守护 env 数值配置：非数字/越界值回退到默认。NaN maxResults 会静默 slice 出空数组，
  // NaN timeout 会即时 abort 导致空结果——两者都是 silent failure，与 llm-client/decider
  // 的 isFinite 守护标准一致。
  // F4: maxResults 加上界 10 (Google CSE num 硬限 10, Bing/SerpAPI 上限更低; 防 num=999999 上游 400/巨量返回 × 3 expand 内存放大)。
  const maxResults = parseEnvInt(process.env.SEARCH_MAX_RESULTS, 5, 1, 10);
  const timeout = parseEnvInt(process.env.SEARCH_TIMEOUT, 10000, 1, 60_000);

  if (!apiKey) {
    return null;
  }

  switch (provider) {
    case 'serpapi':
      return {
        provider: 'serpapi',
        apiKey,
        baseUrl: 'https://serpapi.com/search.json',
        maxResults,
        timeout,
      };
    case 'bing':
      return {
        provider: 'bing',
        apiKey,
        baseUrl: 'https://api.bing.microsoft.com/v7.0/search',
        maxResults,
        timeout,
      };
    case 'google':
      return {
        provider: 'google',
        apiKey,
        baseUrl: 'https://www.googleapis.com/customsearch/v1',
        maxResults,
        timeout,
      };
    default:
      return null;
  }
}

// ============================================================
// Internal types
// ============================================================

interface RawSearchItem {
  source: string;
  title?: string;
  snippet?: string;
}

// ============================================================
// Query expansion (migrated from Python _expand_queries)
// ============================================================

const CJK_ONLY_REGEX = /^[\u3400-\u4dbf\u4e00-\u9fff]+$/u;

function expandQueries(query: string): string[] {
  const cleaned = cleanQuery(query);
  if (!cleaned) return [];

  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length > 2) {
    // Original + first-half and second-half token groups for broader recall
    const queries = [cleaned];
    const mid = Math.ceil(tokens.length / 2);
    const firstHalf = tokens.slice(0, mid).join(' ');
    const secondHalf = tokens.slice(mid).join(' ');
    queries.push(firstHalf);
    if (secondHalf !== firstHalf) queries.push(secondHalf);
    return queries.slice(0, 3); // Max 3 expanded queries
  }

  // Unspaced CJK sentences (length >= 6): split into overlapping halves for multi-term CJK recall.
  if (tokens.length === 1 && CJK_ONLY_REGEX.test(cleaned)) {
    const chars = Array.from(cleaned);
    if (chars.length >= 6) {
      const mid = Math.ceil(chars.length / 2);
      const firstHalf = chars.slice(0, mid).join('');
      const secondHalf = chars.slice(mid).join('');
      const queries = [cleaned, firstHalf];
      if (secondHalf && secondHalf !== firstHalf) queries.push(secondHalf);
      return queries.slice(0, 3);
    }
  }

  return [cleaned];
}

// ============================================================
// Query cleaning (migrated from Python _clean_query)
// ============================================================

function cleanQuery(query: string): string {
  return query
    .trim()
    .replace(/[^\w\u4e00-\u9fff\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ============================================================
// Reranking (migrated from Python _rerank_items, upgraded with CJK tokenizer)
// ============================================================

function rerankItems(items: RawSearchItem[], query: string): RawSearchItem[] {
  if (items.length === 0) return items;

  const queryTokens = tokenizeCjk(query);
  if (queryTokens.length === 0) return items;

  const scored = items.map((item, index) => {
    const text = `${item.title || ''} ${item.snippet || ''}`;
    const score = computeTokenOverlapScore(query, text);
    return { item, score, index };
  });

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((s) => s.item);
}

// ============================================================
// Deduplication (migrated from Python _dedupe_items)
// ============================================================

function dedupeItems(items: RawSearchItem[]): RawSearchItem[] {
  const seen = new Set<string>();
  const result: RawSearchItem[] = [];

  for (const item of items) {
    const key = `${(item.title || '').trim()}::${item.source}::${(item.snippet || '').trim()}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(item);
    }
  }

  return result;
}

// ============================================================
// Snippet truncation (migrated from Python)
// ============================================================

const MAX_SNIPPET_LENGTH = 220;

function truncateSnippet(snippet: string | undefined): string | undefined {
  if (!snippet || snippet.length <= MAX_SNIPPET_LENGTH) return snippet;
  return snippet.substring(0, MAX_SNIPPET_LENGTH) + '...';
}

// ============================================================
// Provider implementations
// ============================================================

async function searchSerpAPI(query: string, config: SearchConfig): Promise<RawSearchItem[]> {
  try {
    const url = `${config.baseUrl}?api_key=${encodeURIComponent(config.apiKey)}&q=${encodeURIComponent(query)}&num=${config.maxResults}`;
    const response = await fetchJson<{ organic_results?: Array<{ link: string; title?: string; snippet?: string }> }>(
      url,
      {
        timeoutMs: config.timeout,
        urlGuard: { allowPrivate: false, allowHttp: false },
        readErrorBody: false,
      },
    );
    if (!response.ok) return [];
    const data = response.data ?? {};
    return (data.organic_results || []).map((r) => ({
      source: r.link,
      title: r.title,
      snippet: r.snippet,
    }));
  } catch (error) {
    log.error('[search] SerpAPI error', error);
    emitSearchProviderFailed('serpapi', error);
    return [];
  }
}

async function searchBing(query: string, config: SearchConfig): Promise<RawSearchItem[]> {
  try {
    const url = `${config.baseUrl}?q=${encodeURIComponent(query)}&count=${config.maxResults}`;
    const response = await fetchJson<{
      webPages?: { value?: Array<{ url: string; name?: string; snippet?: string }> };
    }>(url, {
      headers: { 'Ocp-Apim-Subscription-Key': config.apiKey },
      timeoutMs: config.timeout,
      urlGuard: { allowPrivate: false, allowHttp: false },
      readErrorBody: false,
    });
    if (!response.ok) return [];
    const data = response.data ?? {};
    if (data.webPages?.value) {
      return data.webPages.value.map((item) => ({
        source: item.url,
        title: item.name,
        snippet: item.snippet,
      }));
    }
    return [];
  } catch (error) {
    log.error('[search] Bing error', error);
    emitSearchProviderFailed('bing', error);
    return [];
  }
}

async function searchGoogle(query: string, config: SearchConfig): Promise<RawSearchItem[]> {
  try {
    const cx = process.env.SEARCH_CX || '';
    const url = `${config.baseUrl}?key=${encodeURIComponent(config.apiKey)}&cx=${encodeURIComponent(cx)}&q=${encodeURIComponent(query)}&num=${config.maxResults}`;
    const response = await fetchJson<{ items?: Array<{ link: string; title?: string; snippet?: string }> }>(url, {
      timeoutMs: config.timeout,
      urlGuard: { allowPrivate: false, allowHttp: false },
      readErrorBody: false,
    });
    if (!response.ok) return [];
    const data = response.data ?? {};
    if (data.items) {
      return data.items.map((item) => ({
        source: item.link,
        title: item.title,
        snippet: item.snippet,
      }));
    }
    return [];
  } catch (error) {
    log.error('[search] Google error', error);
    emitSearchProviderFailed('google', error);
    return [];
  }
}

// ============================================================
// Unified search dispatch
// ============================================================

async function dispatchSearch(query: string, config: SearchConfig): Promise<RawSearchItem[]> {
  switch (config.provider) {
    case 'serpapi':
      return searchSerpAPI(query, config);
    case 'bing':
      return searchBing(query, config);
    case 'google':
      return searchGoogle(query, config);
    default:
      return [];
  }
}

// ============================================================
// Public API
// ============================================================

/**
 * Search web for context
 * Enhanced: multi-query expansion, deduplication, reranking
 */
async function searchWebWithConfig(
  query: string,
  config: SearchConfig,
  searchDispatcher: (q: string, c: SearchConfig) => Promise<RawSearchItem[]> = dispatchSearch,
): ReturnType<SearchWebService> {
  try {
    // Expand queries for better recall and dispatch concurrently preserving original query order (IMP-H18)
    const queries = expandQueries(query);
    const resultsByQuery = await Promise.all(queries.map((q) => searchDispatcher(q, config)));
    let allItems: RawSearchItem[] = resultsByQuery.flat();

    // Deduplicate across expanded queries
    allItems = dedupeItems(allItems);

    // Rerank by relevance to original query
    allItems = rerankItems(allItems, query);

    // Truncate long snippets
    const items = allItems.slice(0, config.maxResults).map((item) => ({
      source: item.source,
      title: item.title,
      snippet: truncateSnippet(item.snippet),
    }));

    return { items };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      items: [],
      error_type: 'search_error',
      error_message: message,
    };
  }
}

export const searchWeb: SearchWebService = async (query) => {
  const config = loadSearchConfig();
  if (!config) {
    return { items: [] };
  }

  return searchWebWithConfig(query, config);
};

/**
 * Build search context from results
 * Format matches Python: "- {title} ({url}): {snippet}"
 */
export const buildSearchContext: BuildSearchContextService = (items) => {
  if (!items || items.length === 0) {
    return '';
  }

  const contextParts: string[] = [];

  for (const item of items) {
    const title = item.title || '';
    const snippet = item.snippet || '';
    const url = item.source || '';

    if (title || snippet) {
      contextParts.push(`- ${title} (${url}): ${snippet}`);
    }
  }

  if (contextParts.length === 0) {
    return '';
  }

  return `Search Context:\n${contextParts.join('\n')}`;
};

export const __searchTesting = {
  buildSearchContext,
  cleanQuery,
  dedupeItems,
  dispatchSearch,
  expandQueries,
  loadSearchConfig,
  rerankItems,
  searchBing,
  searchGoogle,
  searchSerpAPI,
  searchWebWithConfig,
  truncateSnippet,
};
