/**
 * Shared CJK unigram/bigram + normalized Latin/digit tokenizer and lexical
 * similarity helpers (W2-01).
 *
 * Pure TypeScript, zero runtime dependencies. Replaces naive whitespace
 * splitting across style-rag, consistency-metrics, search, and knowledge so
 * unspaced Chinese text achieves reliable multi-term recall and scoring.
 */

const SEGMENT_REGEX = /[a-z0-9]+|[\u3400-\u4dbf\u4e00-\u9fff]+/gu;
const CJK_RUN_REGEX = /^[\u3400-\u4dbf\u4e00-\u9fff]+$/u;

const CJK_STOP_CHARS = new Set([
  '的',
  '了',
  '吗',
  '呢',
  '吧',
  '呀',
  '啊',
  '哦',
  '嗯',
  '哈',
  '是',
  '在',
  '我',
  '你',
  '他',
  '她',
  '它',
  '这',
  '那',
  '个',
  '就',
  '也',
  '都',
  '很',
  '还',
  '和',
  '与',
  '着',
  '过',
  '把',
  '被',
  '让',
  '给',
]);

export interface TokenizeCjkOptions {
  /** Include single CJK characters (default: true). */
  includeUnigrams?: boolean;
  /** Include adjacent CJK character pairs for runs of length >= 2 (default: true). */
  includeBigrams?: boolean;
}

/**
 * Tokenize mixed Latin/digit + CJK text into lowercase Latin/digit words plus
 * CJK unigrams and bigrams.
 */
export function tokenizeCjk(text: string, options?: TokenizeCjkOptions): string[] {
  if (typeof text !== 'string' || text.length === 0) {
    return [];
  }

  const includeUnigrams = options?.includeUnigrams !== false;
  const includeBigrams = options?.includeBigrams !== false;
  const normalized = text.toLowerCase();
  const tokens: string[] = [];

  for (const match of normalized.matchAll(SEGMENT_REGEX)) {
    const segment = match[0];
    if (!segment) continue;

    if (!CJK_RUN_REGEX.test(segment)) {
      tokens.push(segment);
      continue;
    }

    const chars = Array.from(segment);
    if (chars.length === 1) {
      tokens.push(chars[0]);
      continue;
    }

    if (includeUnigrams) {
      for (const ch of chars) {
        tokens.push(ch);
      }
    }
    if (includeBigrams) {
      for (let i = 0; i < chars.length - 1; i += 1) {
        tokens.push(chars[i] + chars[i + 1]);
      }
    }
  }

  return tokens;
}

/**
 * Extract bounded, deduplicated multi-term recall queries from mixed CJK/Latin
 * input. Suitable for SQL LIKE / substring lookups and query expansion.
 */
export function extractQueryTerms(query: string, maxTerms = 6): string[] {
  if (typeof query !== 'string' || maxTerms <= 0) {
    return [];
  }

  const normalized = query.toLowerCase().trim();
  if (!normalized) {
    return [];
  }

  const primaryTerms: string[] = [];
  const secondaryTerms: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (target: string[], term: string) => {
    if (!term || seen.has(term)) return;
    seen.add(term);
    target.push(term);
  };

  for (const match of normalized.matchAll(SEGMENT_REGEX)) {
    const segment = match[0];
    if (!segment) continue;

    if (!CJK_RUN_REGEX.test(segment)) {
      if (segment.length >= 2) {
        pushUnique(primaryTerms, segment);
      } else {
        pushUnique(secondaryTerms, segment);
      }
      continue;
    }

    const chars = Array.from(segment);
    if (chars.length <= 2) {
      if (chars.length === 2 || !CJK_STOP_CHARS.has(chars[0])) {
        pushUnique(primaryTerms, segment);
      } else {
        pushUnique(secondaryTerms, segment);
      }
      continue;
    }

    // For longer CJK runs, prioritize non-stopword bigrams for multi-term recall.
    for (let i = 0; i < chars.length - 1; i += 1) {
      const left = chars[i];
      const right = chars[i + 1];
      const bigram = left + right;
      if (!CJK_STOP_CHARS.has(left) && !CJK_STOP_CHARS.has(right)) {
        pushUnique(primaryTerms, bigram);
      } else {
        pushUnique(secondaryTerms, bigram);
      }
    }
  }

  const merged = primaryTerms.length > 0 ? [...primaryTerms, ...secondaryTerms] : secondaryTerms;
  return merged.slice(0, maxTerms);
}

/**
 * Set-based Jaccard similarity over raw strings (tokenized via `tokenizeCjk`)
 * or precomputed token iterables. Both empty -> 1; one empty -> 0.
 */
export function jaccardTokenSimilarity(
  a: string | Iterable<string>,
  b: string | Iterable<string>,
): number {
  const setA = typeof a === 'string' ? new Set(tokenizeCjk(a)) : a instanceof Set ? a : new Set(a);
  const setB = typeof b === 'string' ? new Set(tokenizeCjk(b)) : b instanceof Set ? b : new Set(b);

  if (setA.size === 0 && setB.size === 0) return 1;
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) {
      intersection += 1;
    }
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Score how well `targetText` matches `query` using CJK unigram/bigram + Latin
 * tokens. Multi-character tokens (Latin words and CJK bigrams) carry weight 2;
 * single CJK unigrams carry weight 1.
 */
export function computeTokenOverlapScore(query: string, targetText: string): number {
  const queryTokens = Array.from(new Set(tokenizeCjk(query)));
  if (queryTokens.length === 0 || typeof targetText !== 'string' || targetText.length === 0) {
    return 0;
  }

  const targetLower = targetText.toLowerCase();
  let score = 0;
  for (const token of queryTokens) {
    if (targetLower.includes(token)) {
      score += token.length >= 2 ? 2 : 1;
    }
  }
  return score;
}
