/**
 * 统一的环境变量数值与布尔解析工具（ISS-011 / W1-02）。
 * 所有环境变量整型/浮点解析均强制要求显式上下界，避免 NaN、Infinity 或越界大值导致静默失效、
 * OOM 或 32-bit `setTimeout`/`setInterval` 溢出退化为 1ms 忙循环。
 */

/** Node.js `setTimeout` / `setInterval` 32-bit 有符号整型最大安全延迟（ms） */
export const MAX_TIMEOUT_MS = 2_147_483_647;
/** 对应最大安全秒级调度周期（确保 `seconds * 1000 <= MAX_TIMEOUT_MS`） */
export const MAX_INTERVAL_SECONDS = Math.floor(MAX_TIMEOUT_MS / 1000);

const TRUE_BOOLEAN_TOKENS = new Set(['1', 'true', 'yes', 'on']);
const FALSE_BOOLEAN_TOKENS = new Set(['0', 'false', 'no', 'off']);

/**
 * 统一解析布尔环境变量，消除跨进程（API / Worker）布尔语义分歧（如 KILL_SWITCH）。
 */
export function parseEnvBoolean(raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined || raw.trim() === '') {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  if (TRUE_BOOLEAN_TOKENS.has(normalized)) {
    return true;
  }
  if (FALSE_BOOLEAN_TOKENS.has(normalized)) {
    return false;
  }
  return defaultValue;
}

export type ParseEnvNumberOptions = {
  /** 下界是否为开区间（默认 false，即 >= min） */
  exclusiveMin?: boolean;
  /** 上界是否为开区间（默认 false，即 <= max） */
  exclusiveMax?: boolean;
  /**
   * 超出上界时的处理策略：
   * - 'fallback'（默认）：超界直接回退 fallback
   * - 'clamp-max'：仅超出 max 时夹紧到 max，低于 min 或非有限数回退 fallback
   */
  overflow?: 'fallback' | 'clamp-max';
};

function applyBounds(
  parsed: number,
  fallback: number,
  min: number,
  max: number,
  options?: ParseEnvNumberOptions,
): number {
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  const belowMin = options?.exclusiveMin ? parsed <= min : parsed < min;
  if (belowMin) {
    return fallback;
  }
  const aboveMax = options?.exclusiveMax ? parsed >= max : parsed > max;
  if (aboveMax) {
    return options?.overflow === 'clamp-max' ? max : fallback;
  }
  return parsed;
}

/**
 * 解析有界整型环境变量（十进制）。
 */
export function parseEnvInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  options?: ParseEnvNumberOptions,
): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  return applyBounds(parsed, fallback, min, max, options);
}

/**
 * 解析有界浮点环境变量。
 */
export function parseEnvFloat(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  options?: ParseEnvNumberOptions,
): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const parsed = Number.parseFloat(raw);
  return applyBounds(parsed, fallback, min, max, options);
}

/**
 * 解析可选有界整型环境变量；未配置或非法/越界时返回 undefined。
 */
export function parseOptionalEnvInt(
  raw: string | undefined,
  min: number,
  max: number,
  options?: Omit<ParseEnvNumberOptions, 'overflow'>,
): number | undefined {
  if (raw === undefined || raw.trim() === '') {
    return undefined;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    return undefined;
  }
  const belowMin = options?.exclusiveMin ? parsed <= min : parsed < min;
  const aboveMax = options?.exclusiveMax ? parsed >= max : parsed > max;
  if (belowMin || aboveMax) {
    return undefined;
  }
  return parsed;
}
