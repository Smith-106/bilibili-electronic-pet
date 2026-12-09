/**
 * LLM Service - Multi-provider support (OpenAI, Claude, Ollama)
 * Protocol adapters live in ./llm-protocol.ts (ISS-008).
 */

import type { MemoryContext } from '../app/memory/types.js';
import { createLogger } from '../lib/logger.js';
import { recordObservabilityEvent, ensureTraceId } from './observability.js';
import {
  callLLM,
  loadLLMConfig,
  parseLLMResponse,
  type LLMConfig,
  type LLMMessage,
  type LLMResponse,
} from './llm-protocol.js';

const log = createLogger('llm-client');

function buildMessages(
  systemPrompt: string,
  userComment: string,
  knowledgeContext: string,
  searchContext: string,
  roleProfile: string,
  roleCardPrompt: string | undefined,
  lengthMode: string,
  memoryContext?: MemoryContext,
  threeLayerSegment?: string,
): LLMMessage[] {
  const lengthInstruction =
    lengthMode === 'long'
      ? '请详细展开回复，提供更多信息和细节。'
      : lengthMode === 'short'
        ? '简洁精炼地回复。保持简短友好。'
        : '请控制在2-3句话以内。回复像日常聊天一样自然。';

  const roleInstruction = roleCardPrompt ? `角色设定: ${roleCardPrompt}，不要跳出角色。` : '';
  const personaSegment = threeLayerSegment ? `\n${threeLayerSegment}` : '';

  const baseSystem =
    systemPrompt ||
    `你是 ${roleProfile}，一个B站用户。你要自然地回复评论，永远保持角色设定，不要跳出角色。${roleInstruction}`;

  const systemParts: LLMMessage[] = [
    {
      role: 'system',
      content: baseSystem + personaSegment,
    },
  ];

  if (knowledgeContext) {
    systemParts.push({
      role: 'user',
      content: `参考资料: ${knowledgeContext}`,
    });
  }

  if (searchContext) {
    systemParts.push({
      role: 'user',
      content: `搜索结果: ${searchContext}`,
    });
  }

  if (memoryContext && memoryContext.items.length > 0) {
    const memoryLines = memoryContext.items.map((item) => {
      const ts = item.updated_at.toISOString();
      return `- [${ts}] ${item.content}`;
    });
    systemParts.push({
      role: 'user',
      content: `历史记忆 (跨 turn 上下文, 按可信度排序):\n${memoryLines.join('\n')}`,
    });
  }

  if (roleCardPrompt) {
    systemParts.push({
      role: 'user',
      content: `角色卡: ${roleCardPrompt}`,
    });
  }

  systemParts.push({
    role: 'user',
    content: `${userComment}\n\n${lengthInstruction}`,
  });

  return systemParts;
}

async function callLLMWithRetry(messages: LLMMessage[], config: LLMConfig): Promise<LLMResponse> {
  let lastError: Error | undefined;

  for (let attempt = 0; attempt < config.retries; attempt++) {
    try {
      return await callLLM(messages, config);
    } catch (error) {
      lastError = error as Error;
      const errMsg = lastError instanceof Error ? lastError.message : String(lastError);
      const statusMatch = errMsg.match(/LLM API error: (\d{3})/);
      const is4xx = statusMatch !== null && Number(statusMatch[1]) >= 400 && Number(statusMatch[1]) < 500;
      if (is4xx) {
        throw lastError;
      }
      if (attempt < config.retries - 1) {
        const baseDelay = Math.pow(2, attempt) * 1000;
        const delay = Math.floor(Math.random() * baseDelay);
        log.info(`[LLM] Retry ${attempt + 1}/${config.retries} after ${delay}ms (jittered)`, {
          attempt: attempt + 1,
          retries: config.retries,
          delay_ms: delay,
        });
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
  throw lastError;
}

export async function generateWithLLM(params: {
  systemPrompt: string;
  userComment: string;
  knowledgeContext: string;
  searchContext: string;
  memoryContext?: MemoryContext;
  roleProfile: string;
  roleCardPrompt?: string;
  lengthMode: string;
  threeLayerSegment?: string;
}): Promise<{
  reply_text: string;
  provider: string;
  used_fallback: boolean;
}> {
  const config = loadLLMConfig();
  const {
    systemPrompt,
    userComment,
    knowledgeContext,
    searchContext,
    memoryContext,
    roleProfile,
    roleCardPrompt,
    lengthMode,
    threeLayerSegment,
  } = params;
  const messages = buildMessages(
    systemPrompt,
    userComment,
    knowledgeContext,
    searchContext,
    roleProfile,
    roleCardPrompt,
    lengthMode,
    memoryContext,
    threeLayerSegment,
  );

  try {
    const response = await callLLMWithRetry(messages, config);
    return {
      reply_text: response.content.trim(),
      provider: response.provider,
      used_fallback: false,
    };
  } catch (error) {
    log.error('[LLM] Primary provider failed, using fallback', error);
    void recordObservabilityEvent({
      event_type: 'llm_mock_fallback',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: {
        scope: 'llm-client',
        role_profile: roleProfile,
        length_mode: lengthMode,
        error_class: error instanceof Error ? error.name : typeof error,
      },
    }).catch((err: unknown) => {
      log.warn('llm_mock_fallback_event_record_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
    return {
      reply_text: generateFallbackReply(userComment, roleProfile, lengthMode),
      provider: 'fallback',
      used_fallback: true,
    };
  }
}

function generateFallbackReply(_comment: string, _roleProfile: string, _lengthMode: string): string {
  const templates = ['收到你的评论了!谢谢支持~', '你好呀,感谢关注~', '哈哈, 有意思~'];
  return templates[Math.floor(Math.random() * templates.length)];
}

export const __llmClientTesting = {
  buildMessages,
  callLLM,
  callLLMWithRetry,
  generateFallbackReply,
  loadLLMConfig,
  parseLLMResponse,
};
