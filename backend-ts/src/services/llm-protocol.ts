/**
 * LLM protocol adapters, configuration loader, and response/tool-call parsers
 * for OpenAI, Claude, and Ollama providers.
 */

import { parseEnvFloat, parseEnvInt } from '../lib/env-parse.js';
import { fetchJson } from '../lib/http-client.js';
import { normalizeBaseUrl } from '../lib/outbound-url-guard.js';

export interface LLMTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export type LLMToolChoice = 'auto' | 'none' | 'required' | { type: 'function'; name: string };

export interface LLMToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface LLMConfig {
  provider: 'openai' | 'claude' | 'ollama';
  apiKey: string;
  model: string;
  baseUrl: string;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
  retries: number;
  tools?: LLMTool[];
  toolChoice?: LLMToolChoice;
}

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMResponse {
  content: string;
  provider: string;
  model: string;
  toolCalls?: LLMToolCall[];
}

export function loadLLMConfig(): LLMConfig {
  const provider = (process.env.LLM_PROVIDER || 'openai') as LLMConfig['provider'];
  if (!['openai', 'claude', 'ollama'].includes(provider)) {
    throw new Error(`Unsupported LLM_PROVIDER: ${provider}. Use openai, claude, or ollama`);
  }
  const apiKey = process.env.LLM_API_KEY || '';
  const model = process.env.LLM_MODEL || '';
  const baseUrl = process.env.LLM_BASE_URL || '';
  const temperature = parseEnvFloat(process.env.LLM_TEMPERATURE, 0.7, 0, 1);
  const maxTokens = parseEnvInt(process.env.LLM_MAX_TOKENS, 150, 1, 8192);
  const timeoutMs = parseEnvInt(process.env.LLM_TIMEOUT, 30000, 1, 120000);
  const retries = parseEnvInt(process.env.LLM_RETRIES, 2, 1, 4);

  switch (provider) {
    case 'openai':
      return {
        provider: 'openai',
        apiKey,
        model: model || 'gpt-4',
        baseUrl: baseUrl || 'https://api.openai.com/v1',
        temperature,
        maxTokens,
        timeoutMs,
        retries,
      };
    case 'claude':
      return {
        provider: 'claude',
        apiKey,
        model: model || 'claude-sonnet-4-6',
        baseUrl: baseUrl || 'https://api.anthropic.com',
        temperature,
        maxTokens,
        timeoutMs,
        retries,
      };
    case 'ollama':
      return {
        provider: 'ollama',
        apiKey: '',
        model: model || 'llama3.1/latest',
        baseUrl: baseUrl || 'http://localhost:11434/v1',
        temperature,
        maxTokens,
        timeoutMs,
        retries,
      };
  }
}

function resolveOllamaEndpoint(normalizedBaseUrl: string): { url: string; isNativeChat: boolean } {
  if (normalizedBaseUrl.endsWith('/api/chat')) {
    return { url: normalizedBaseUrl, isNativeChat: true };
  }
  if (normalizedBaseUrl.endsWith('/chat/completions')) {
    return { url: normalizedBaseUrl, isNativeChat: false };
  }
  if (normalizedBaseUrl.endsWith('/v1')) {
    return { url: `${normalizedBaseUrl}/chat/completions`, isNativeChat: false };
  }
  return { url: `${normalizedBaseUrl}/v1/chat/completions`, isNativeChat: false };
}

function buildClaudePayloadMessages(messages: LLMMessage[]): {
  system?: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
} {
  const systemParts: string[] = [];
  const mergedMessages: Array<{ role: 'user' | 'assistant'; content: string }> = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      const trimmed = msg.content.trim();
      if (trimmed) {
        systemParts.push(trimmed);
      }
      continue;
    }

    const role = msg.role as 'user' | 'assistant';
    const prev = mergedMessages[mergedMessages.length - 1];
    if (prev && prev.role === role) {
      prev.content = prev.content ? `${prev.content}\n\n${msg.content}` : msg.content;
    } else {
      mergedMessages.push({ role, content: msg.content });
    }
  }

  const system = systemParts.length > 0 ? systemParts.join('\n\n') : undefined;
  if (mergedMessages.length === 0 && system) {
    return {
      system,
      messages: [{ role: 'user', content: system }],
    };
  }

  return {
    ...(system ? { system } : {}),
    messages: mergedMessages,
  };
}

export async function callLLM(messages: LLMMessage[], config: LLMConfig): Promise<LLMResponse> {
  try {
    const normalizedBaseUrl = normalizeBaseUrl(config.baseUrl);
    let url: string;
    let body: string;
    let headers: Record<string, string>;

    if (config.provider === 'openai' || config.provider === 'ollama') {
      const ollamaTarget = config.provider === 'ollama' ? resolveOllamaEndpoint(normalizedBaseUrl) : null;
      url = ollamaTarget ? ollamaTarget.url : `${normalizedBaseUrl}/chat/completions`;
      headers = {
        'Content-Type': 'application/json',
        ...(config.provider === 'openai' || config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      };
      const bodyObj: Record<string, unknown> = {
        model: config.model,
        messages,
        temperature: config.temperature,
        max_tokens: config.maxTokens,
        ...(ollamaTarget?.isNativeChat ? { stream: false } : {}),
      };
      if (config.tools && config.tools.length > 0) {
        bodyObj.tools = config.tools.map((t) => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: t.input_schema },
        }));
        if (config.toolChoice !== undefined) {
          if (typeof config.toolChoice === 'string') {
            bodyObj.tool_choice = config.toolChoice;
          } else {
            bodyObj.tool_choice = {
              type: 'function',
              function: { name: config.toolChoice.name },
            };
          }
        }
      }
      body = JSON.stringify(bodyObj);
    } else if (config.provider === 'claude') {
      url = `${normalizedBaseUrl}/v1/messages`;
      headers = {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
      };
      const claudePayload = buildClaudePayloadMessages(messages);
      const bodyObj: Record<string, unknown> = {
        model: config.model,
        ...(claudePayload.system ? { system: claudePayload.system } : {}),
        messages: claudePayload.messages,
        max_tokens: config.maxTokens,
        temperature: config.temperature,
      };
      if (config.tools && config.tools.length > 0) {
        bodyObj.tools = config.tools.map((t) => ({
          name: t.name,
          description: t.description,
          input_schema: t.input_schema,
        }));
        if (config.toolChoice !== undefined) {
          if (typeof config.toolChoice === 'string') {
            bodyObj.tool_choice =
              config.toolChoice === 'auto'
                ? { type: 'auto' }
                : config.toolChoice === 'none'
                  ? { type: 'none' }
                  : { type: 'any' };
          } else {
            bodyObj.tool_choice = { type: 'tool', name: config.toolChoice.name };
          }
        }
      }
      body = JSON.stringify(bodyObj);
    } else {
      throw new Error(`Unknown provider: ${config.provider}`);
    }

    const response = await fetchJson<Record<string, unknown>>(url, {
      method: 'POST',
      headers,
      body,
      timeoutMs: config.timeoutMs,
      urlGuard:
        config.provider === 'ollama'
          ? { allowPrivate: true, allowHttp: true }
          : { allowPrivate: false, allowHttp: false },
      readErrorBody: true,
    });

    if (!response.ok) {
      throw new Error(`LLM API error: ${response.status} ${response.statusText}: ${response.text}`);
    }
    return parseLLMResponse((response.data ?? {}) as Record<string, unknown>, config);
  } catch (error) {
    if ((error instanceof DOMException || error instanceof Error) && error.name === 'AbortError') {
      throw new Error(`LLM timeout after ${config.timeoutMs}ms`);
    }
    throw new Error(`LLM error: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseLLMResponse(data: Record<string, unknown>, config: LLMConfig): LLMResponse {
  if (!isPlainObject(data)) {
    throw new Error('LLM invalid response structure: expected JSON object');
  }

  // OpenAI / OpenAI-compatible Ollama format
  if ('choices' in data) {
    const choices = data.choices;
    if (!Array.isArray(choices) || choices.length === 0) {
      throw new Error('LLM invalid response structure: empty or invalid choices array');
    }
    const choice = choices[0];
    if (!isPlainObject(choice) || !isPlainObject(choice.message)) {
      throw new Error('LLM invalid response structure: missing choice.message object');
    }
    const msg = choice.message;
    const rawToolCalls = Array.isArray(msg.tool_calls)
      ? (msg.tool_calls as Array<Record<string, unknown>>)
      : undefined;
    const toolCalls = parseOpenAIToolCalls(rawToolCalls);
    if (typeof msg.content === 'string') {
      return {
        content: msg.content,
        provider: config.provider,
        model: config.model,
        ...(toolCalls ? { toolCalls } : {}),
      };
    }
    if ((msg.content === null || msg.content === undefined) && toolCalls) {
      return {
        content: '',
        provider: config.provider,
        model: config.model,
        toolCalls,
      };
    }
    throw new Error('LLM invalid response structure: choice.message.content must be a string or accompanied by tool_calls');
  }

  // Claude format
  if ('content' in data && Array.isArray(data.content)) {
    const contentBlocks = data.content;
    if (!contentBlocks.every((block) => isPlainObject(block) && typeof block.type === 'string')) {
      throw new Error('LLM invalid response structure: Claude content blocks must be objects with string type');
    }
    const typedBlocks = contentBlocks as Array<Record<string, unknown>>;
    const textBlocks = typedBlocks
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text as string)
      .join('');
    const toolCalls = parseClaudeToolUses(typedBlocks);
    return {
      content: textBlocks,
      provider: config.provider,
      model: config.model,
      ...(toolCalls ? { toolCalls } : {}),
    };
  }

  // Ollama native /api/chat format
  if ('message' in data && isPlainObject(data.message)) {
    const msg = data.message;
    const rawToolCalls = Array.isArray(msg.tool_calls)
      ? (msg.tool_calls as Array<Record<string, unknown>>)
      : undefined;
    const toolCalls = parseOpenAIToolCalls(rawToolCalls);
    if (typeof msg.content === 'string') {
      return {
        content: msg.content,
        provider: config.provider,
        model: config.model,
        ...(toolCalls ? { toolCalls } : {}),
      };
    }
    if ((msg.content === null || msg.content === undefined) && toolCalls) {
      return {
        content: '',
        provider: config.provider,
        model: config.model,
        toolCalls,
      };
    }
    throw new Error('LLM invalid response structure: Ollama message.content must be a string or accompanied by tool_calls');
  }

  throw new Error('LLM invalid response structure: unrecognized payload format');
}

function parseOpenAIToolCalls(raw: Array<Record<string, unknown>> | undefined): LLMToolCall[] | undefined {
  if (!raw || !Array.isArray(raw) || raw.length === 0) return undefined;
  const calls: LLMToolCall[] = [];
  for (const tc of raw) {
    const fn = tc.function as Record<string, unknown> | undefined;
    if (!fn) continue;
    const name = fn.name as string | undefined;
    if (!name) continue;
    const argsRaw = fn.arguments;
    let input: Record<string, unknown> = {};
    if (typeof argsRaw === 'string') {
      try {
        const parsed = JSON.parse(argsRaw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          input = parsed as Record<string, unknown>;
        }
      } catch {
        // malformed JSON arguments -> empty input
      }
    } else if (argsRaw && typeof argsRaw === 'object' && !Array.isArray(argsRaw)) {
      input = argsRaw as Record<string, unknown>;
    }
    calls.push({ id: (tc.id as string) || '', name, input });
  }
  return calls.length > 0 ? calls : undefined;
}

function parseClaudeToolUses(blocks: Array<Record<string, unknown>>): LLMToolCall[] | undefined {
  const toolUseBlocks = blocks.filter((b) => b.type === 'tool_use');
  if (toolUseBlocks.length === 0) return undefined;
  const calls: LLMToolCall[] = [];
  for (const b of toolUseBlocks) {
    const name = b.name as string | undefined;
    if (!name) continue;
    const input = (b.input as Record<string, unknown> | undefined) ?? {};
    calls.push({ id: (b.id as string) || '', name, input });
  }
  return calls.length > 0 ? calls : undefined;
}
