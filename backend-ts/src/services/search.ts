/**
 * Web search services for context building
 * Migrated from Python: app/services/search_provider.py
 *
 * Enhanced: Multi-query expansion, result reranking, deduplication,
 * snippet truncation, and enriched SearchResult metadata.
 */

import type { SearchWebService, BuildSearchContextService } from './interfaces.js';
import { ensureTraceId, recordObservabilityEvent } from './observability.js';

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
  const maxResultsRaw = parseInt(process.env.SEARCH_MAX_RESULTS || '5', 10);
  const maxResults = Number.isFinite(maxResultsRaw) && maxResultsRaw > 0 && maxResultsRaw <= 10 ? maxResultsRaw : 5;
  const timeoutRaw = parseInt(process.env.SEARCH_TIMEOUT || '10000', 10);
  const timeout = Number.isFinite(timeoutRaw) && timeoutRaw > 0 && timeoutRaw <= 60_000 ? timeoutRaw : 10000;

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

function expandQueries(query: string): string[] {
  const cleaned = cleanQuery(query);
  if (!cleaned) return [];

  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length <= 2) return [cleaned];

  // Original + first-half and second-half token groups for broader recall
  const queries = [cleaned];
  const mid = Math.ceil(tokens.length / 2);
  const firstHalf = tokens.slice(0, mid).join(' ');
  const secondHalf = tokens.slice(mid).join(' ');
  queries.push(firstHalf);
  if (secondHalf !== firstHalf) queries.push(secondHalf);

  return queries.slice(0, 3); // Max 3 expanded queries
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
// Reranking (migrated from Python _rerank_items)
// ============================================================

function rerankItems(items: RawSearchItem[], query: string): RawSearchItem[] {
  if (items.length === 0) return items;

  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return items;

  const scored = items.map((item) => {
    const text = `${item.title || ''} ${item.snippet || ''}`.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (text.includes(token)) score += 1;
    }
    return { item, score };
  });

  scored.sort((a, b) => b.score - a.score);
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
    const url = `${config.baseUrl}?api_key=${config.apiKey}&q=${encodeURIComponent(query)}&num=${config.maxResults}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), config.timeout);

    try {
      const response = await fetch(url, { signal: controller.signal });
      clearTimeout(timeoutId);
      if (!response.ok) return [];
      const data = await response.json();
      return (data.organic_results || []).map((r: { link: string; title?: string; snippet?: string }) => ({
        source: r.link,
        title: r.title,
        snippet: r.snippet,
      }));
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  } catch (error) {
    console.error('[search] SerpAPI error:', error);
    emitSearchProviderFailed('serpapi', error);
    return [];
  }
}

async function searchBing(query: string, config: SearchConfig): Promise<RawSearchItem[]> {
  try {
    const url = `${config.baseUrl}?q=${encodeURIComponent(query)}&count=${config.maxResults}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), config.timeout);

    try {
      const response = await fetch(url, {
        headers: { 'Ocp-Apim-Subscription-Key': config.apiKey },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (!response.ok) return [];
      const data = await response.json();
      if (data.webPages?.value) {
        return data.webPages.value.map((item: { url: string; name?: string; snippet?: string }) => ({
          source: item.url,
          title: item.name,
          snippet: item.snippet,
        }));
      }
      return [];
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  } catch (error) {
    console.error('[search] Bing error:', error);
    emitSearchProviderFailed('bing', error);
    return [];
  }
}

async function searchGoogle(query: string, config: SearchConfig): Promise<RawSearchItem[]> {
  try {
    const cx = process.env.SEARCH_CX || '';
    const url = `${config.baseUrl}?key=${config.apiKey}&cx=${cx}&q=${encodeURIComponent(query)}&num=${config.maxResults}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), config.timeout);

    try {
      const response = await fetch(url, { signal: controller.signal });
      clearTimeout(timeoutId);
      if (!response.ok) return [];
      const data = await response.json();
      if (data.items) {
        return data.items.map((item: { link: string; title?: string; snippet?: string }) => ({
          source: item.link,
          title: item.title,
          snippet: item.snippet,
        }));
      }
      return [];
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  } catch (error) {
    console.error('[search] Google error:', error);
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
