/**
 * Local Promptfoo ESM provider driving the real backend-ts reply generation pipeline
 * (`generateReplyWithMeta` from `dist/services/generator.js`).
 *
 * Usage:
 *   npm --prefix backend-ts run build
 *   npm --prefix backend-ts run prompt:eval
 *
 * Behavior:
 * - Invokes the compiled `generateReplyWithMeta` directly (C-005 skip_keywords,
 *   prompt_doro.yaml config, three-layer persona, and configured LLM provider).
 * - Fails with an actionable build hint if `backend-ts/dist/services/generator.js`
 *   has not been compiled yet.
 * - Keeps all dependencies local to `backend-ts` (zero external Python/RAG/vector DB deps).
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DIST_GENERATOR_PATH = resolve(__dirname, '../dist/services/generator.js');

let cachedGenerateReplyWithMeta = null;

export async function loadGenerateReplyWithMeta() {
  if (typeof cachedGenerateReplyWithMeta === 'function') {
    return cachedGenerateReplyWithMeta;
  }

  if (!existsSync(DIST_GENERATOR_PATH)) {
    throw new Error(
      `Backend build artifact missing at ${DIST_GENERATOR_PATH}. `
      + 'Run "npm --prefix backend-ts run build" before executing promptfoo eval.',
    );
  }

  const generatorModule = await import(pathToFileURL(DIST_GENERATOR_PATH).href);
  if (typeof generatorModule.generateReplyWithMeta !== 'function') {
    throw new Error(
      `Expected generateReplyWithMeta export in ${DIST_GENERATOR_PATH}, but none was found. `
      + 'Rebuild backend-ts via "npm --prefix backend-ts run build".',
    );
  }

  cachedGenerateReplyWithMeta = generatorModule.generateReplyWithMeta;
  return cachedGenerateReplyWithMeta;
}

export default class DoroReplyProvider {
  constructor(options = {}) {
    this.providerId = options.id || 'doro-generate-reply-with-meta';
    this.config = options.config ?? {};
  }

  id() {
    return this.providerId;
  }

  async callApi(prompt, context = {}) {
    const vars = context?.vars && typeof context.vars === 'object' ? context.vars : {};
    const content = String(vars.userComment ?? vars.content ?? prompt ?? '').trim();
    const styleMode = String(vars.styleMode ?? vars.style_mode ?? this.config.styleMode ?? 'normal').trim() || 'normal';
    const lengthMode = String(vars.lengthMode ?? vars.length_mode ?? this.config.lengthMode ?? 'medium').trim() || 'medium';
    const roleProfile = String(vars.roleProfile ?? vars.role_profile ?? this.config.roleProfile ?? 'auto').trim() || 'auto';
    const knowledgeContext = String(vars.knowledgeContext ?? vars.knowledge_context ?? '').trim();
    const searchContext = String(vars.searchContext ?? vars.search_context ?? '').trim();

    try {
      // Avoid outbound network calls to api.openai.com in offline/PR CI when no LLM
      // credentials or explicit provider are configured; explicit LLM_PROVIDER / LLM_API_KEY
      // overrides remain untouched for live model regressions.
      if (!process.env.LLM_PROVIDER?.trim() && !process.env.LLM_API_KEY?.trim()) {
        process.env.LLM_PROVIDER = 'mock';
      }

      const generateReplyWithMeta = await loadGenerateReplyWithMeta();
      const result = await generateReplyWithMeta({
        content,
        style_mode: styleMode,
        length_mode: lengthMode,
        role_profile: roleProfile,
        knowledge_context: knowledgeContext,
        search_context: searchContext,
      });

      const output = typeof result?.reply_text === 'string' ? result.reply_text : '';
      return {
        output,
        metadata: {
          provider: result?.provider ?? 'unknown',
          skipped: result?.provider === 'skip',
          used_fallback: Boolean(result?.used_fallback),
          resolved_role_profile: result?.resolved_role_profile ?? roleProfile,
          resolved_role_card_key: result?.resolved_role_card_key ?? null,
        },
      };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
