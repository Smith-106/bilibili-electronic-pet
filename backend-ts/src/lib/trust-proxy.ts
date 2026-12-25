import { parseOptionalEnvInt } from './env-parse.js';

/**
 * 解析 TRUST_PROXY 环境变量：支持布尔值（true/false）、可信跳数整数（1..16）以及逗号分隔 IP/CIDR 列表。
 * 默认 false，避免在未部署受控反向代理时信任伪造的 X-Forwarded-* 头。
 */
export function parseTrustProxyConfig(
  raw: string | undefined = process.env.TRUST_PROXY,
): boolean | number | string | string[] {
  if (raw === undefined) {
    return false;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return false;
  }
  const lowered = trimmed.toLowerCase();
  if (lowered === 'false' || lowered === 'no' || lowered === 'off' || lowered === '0') {
    return false;
  }
  if (lowered === 'true' || lowered === 'yes' || lowered === 'on') {
    return true;
  }
  if (/^\d+$/.test(trimmed)) {
    const hops = parseOptionalEnvInt(trimmed, 1, 16);
    return hops ?? false;
  }
  if (trimmed.includes(',')) {
    const entries = trimmed
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    return entries.length > 0 ? entries : false;
  }
  return trimmed;
}

export function isTrustProxyEnabled(raw: string | undefined = process.env.TRUST_PROXY): boolean {
  return parseTrustProxyConfig(raw) !== false;
}
