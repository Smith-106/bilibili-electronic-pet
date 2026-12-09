/**
 * LLM protocol adapters, configuration loader, and response/tool-call parsers
 * for OpenAI, Claude, and Ollama providers.
 */

import { parseEnvFloat, parseEnvInt } from '../lib/env-parse.js';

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
        baseUrl: baseUrl || 'http://localhost:11434',
        temperature,
        maxTokens,
        timeoutMs,
        retries,
      };
  }
}

export async function callLLM(messages: LLMMessage[], config: LLMConfig): Promise<LLMResponse> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), config.timeoutMs);

  try {
    let url: string;
    let body: string;
    let headers: Record<string, string>;

    if (config.provider === 'openai' || config.provider === 'ollama') {
      url = `${config.baseUrl}/chat/completions`;
      headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      };
      const bodyObj: Record<string, unknown> = {
        model: config.model,
        messages,
        temperature: config.temperature,
        max_tokens: config.maxTokens,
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
      url = `${config.baseUrl}/v1/messages`;
      headers = {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
      };
      const bodyObj: Record<string, unknown> = {
        model: config.model,
        messages: messages.map((m) => ({
          role: (m.role === 'system' ? 'user' : m.role) as 'user' | 'assistant',
          content: m.content,
        })),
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

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body,
      signal: controller.signal,
    });

    clearTimeout(timeoutId);
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`LLM API error: ${response.status} ${response.statusText}: ${errorText}`);
    }
    const data = (await response.json()) as Record<string, unknown>;
    return parseLLMResponse(data, config);
  } catch (error) {
    clearTimeout(timeoutId);
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error(`LLM timeout after ${config.timeoutMs}ms`);
    }
    throw new Error(`LLM error: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function parseLLMResponse(data: Record<string, unknown>, config: LLMConfig): LLMResponse {
  // OpenAI format
  const choices = data.choices as Array<Record<string, unknown>> | undefined;
  if (choices && choices.length > 0) {
    const choice = choices[0];
    const msg = choice.message as Record<string, unknown> | undefined;
    const rawToolCalls = msg?.tool_calls as Array<Record<string, unknown>> | undefined;
    const toolCalls = parseOpenAIToolCalls(rawToolCalls);
    return {
      content: (msg?.content as string) || '',
      provider: config.provider,
      model: config.model,
      ...(toolCalls ? { toolCalls } : {}),
    };
  }

  // Claude format
  if (data.content && Array.isArray(data.content)) {
    const contentBlocks = data.content as Array<Record<string, unknown>>;
    const textBlocks = contentBlocks
      .filter((b: Record<string, unknown>) => b.type === 'text')
      .map((b: Record<string, unknown>) => b.text)
      .join('');
    const toolCalls = parseClaudeToolUses(contentBlocks);
    return {
      content: textBlocks,
      provider: config.provider,
      model: config.model,
      ...(toolCalls ? { toolCalls } : {}),
    };
  }

  // Ollama format
  const msg = data.message as Record<string, unknown> | undefined;
  if (msg?.content) {
    const rawToolCalls = msg.tool_calls as Array<Record<string, unknown>> | undefined;
    const toolCalls = parseOpenAIToolCalls(rawToolCalls);
    return {
      content: msg.content as string,
      provider: config.provider,
      model: config.model,
      ...(toolCalls ? { toolCalls } : {}),
    };
  }

  // Fallback
  return {
    content: typeof data === 'string' ? data : String(data),
    provider: config.provider,
    model: config.model,
  };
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
