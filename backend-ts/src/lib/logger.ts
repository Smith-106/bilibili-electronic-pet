/**
 * 结构化日志工具（ISS-008）
 *
 * 统一所有后端模块的日志出口：
 * - 单行 JSON 输出（timestamp / level / module / message / 结构化元数据）
 * - 自动对敏感字段（SESSDATA / bili_jct / Cookie / Authorization / apiKey / password / token / secret）脱敏
 * - 统一受 LOG_LEVEL 环境变量控制（debug | info | warn | error | silent，默认 info）
 * - 配合 ESLint no-console 规则，仅本模块允许直接调用 console.*
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

const SENSITIVE_KEY_PATTERN =
  /^(sessdata|bili_jct|buvid3|buvid4|cookie|cookies|authorization|api_?key|x[_-]?api[_-]?key|x[_-]?admin[_-]?session|x[_-]?comment[_-]?ingress[_-]?token|password|passwd|secret|token|access_?token|refresh_?token|private_?key|encryption_?key|credential)$/i;

const INLINE_SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\b(SESSDATA|bili_jct|BUVID3|buvid4)=([^;\s,"'&]+)/gi, '$1=[REDACTED]'],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]'],
  [/([?&]key)=([^&\s"'#]+)/gi, '$1=[REDACTED]'],
  [/(x[_-]?api[_-]?key|x[_-]?admin[_-]?session|x[_-]?comment[_-]?ingress[_-]?token|api[_-]?key|token|password|secret)\s*[:=]\s*["']?([^\s,"';}&]+)["']?/gi, '$1=[REDACTED]'],
];

export function redactSensitiveString(input: string): string {
  let out = input;
  for (const [pattern, replacement] of INLINE_SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function serializeError(error: unknown): {
  error: string;
  error_class: string;
} {
  if (error instanceof Error) {
    return {
      error: redactSensitiveString(error.message),
      error_class: error.name || 'Error',
    };
  }
  return {
    error: redactSensitiveString(String(error)),
    error_class: typeof error,
  };
}

export function redactSensitiveValue(value: unknown, depth = 0, seen?: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSensitiveString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return serializeError(value);
  if (depth >= 4) return '[MaxDepth]';

  if (typeof value === 'object') {
    const tracker = seen ?? new WeakSet<object>();
    if (tracker.has(value)) return '[Circular]';
    tracker.add(value);

    if (Array.isArray(value)) {
      return value.map((item) => redactSensitiveValue(item, depth + 1, tracker));
    }

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveValue(v, depth + 1, tracker);
      }
    }
    return out;
  }

  return String(value);
}

export function getActiveLogLevel(): LogLevel {
  const raw = (process.env.LOG_LEVEL ?? 'info').trim().toLowerCase();
  if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error' || raw === 'silent') {
    return raw;
  }
  return 'info';
}

function shouldEmit(level: Exclude<LogLevel, 'silent'>): boolean {
  return LEVEL_WEIGHT[level] >= LEVEL_WEIGHT[getActiveLogLevel()];
}

function safeJsonLine(payload: Record<string, unknown>): string {
  try {
    return JSON.stringify(payload);
  } catch {
    return JSON.stringify({
      timestamp: new Date().toISOString(),
      level: payload.level ?? 'error',
      module: payload.module ?? 'logger',
      message: String(payload.message ?? 'unserializable_log_payload'),
    });
  }
}

export function emitStructuredLog(
  level: Exclude<LogLevel, 'silent'>,
  payload: Record<string, unknown>,
  channel?: 'debug' | 'log' | 'info' | 'warn' | 'error'
): void {
  if (!shouldEmit(level)) return;
  const sanitized = redactSensitiveValue(payload) as Record<string, unknown>;
  const record: Record<string, unknown> = {
    level,
    ...sanitized,
    timestamp: typeof sanitized.timestamp === 'string' ? sanitized.timestamp : new Date().toISOString(),
  };
  const line = safeJsonLine(record);
  const sink = channel ?? level;
  switch (sink) {
    case 'debug':
      console.debug(line);
      break;
    case 'log':
      console.log(line);
      break;
    case 'info':
      console.info(line);
      break;
    case 'warn':
      console.warn(line);
      break;
    case 'error':
      console.error(line);
      break;
  }
}

export interface StructuredLogger {
  debug(message: string, meta?: unknown): void;
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
  child(subModule: string): StructuredLogger;
}

function normalizeMeta(meta: unknown): Record<string, unknown> {
  if (meta === undefined || meta === null) return {};
  if (meta instanceof Error) return serializeError(meta);
  if (typeof meta === 'object' && !Array.isArray(meta)) {
    return redactSensitiveValue(meta) as Record<string, unknown>;
  }
  return { detail: redactSensitiveValue(meta) };
}

export function createLogger(moduleName: string): StructuredLogger {
  const write = (level: Exclude<LogLevel, 'silent'>, message: string, meta?: unknown): void => {
    if (!shouldEmit(level)) return;
    const record: Record<string, unknown> = {
      level,
      module: moduleName,
      message: redactSensitiveString(message),
      ...normalizeMeta(meta),
      timestamp: new Date().toISOString(),
    };
    const line = safeJsonLine(record);
    if (level === 'debug') console.debug(line);
    else if (level === 'info') console.info(line);
    else if (level === 'warn') console.warn(line);
    else console.error(line);
  };

  return {
    debug: (message, meta) => write('debug', message, meta),
    info: (message, meta) => write('info', message, meta),
    warn: (message, meta) => write('warn', message, meta),
    error: (message, meta) => write('error', message, meta),
    child: (subModule) => createLogger(`${moduleName}:${subModule}`),
  };
}

export const logger = createLogger('app');
