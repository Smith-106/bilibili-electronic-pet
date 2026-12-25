/**
 * Outbound HTTP URL validation & SSRF guard (W1-02).
 *
 * Centralizes scheme enforcement, credential stripping, cloud metadata blocking,
 * private/loopback network isolation, and host allowlisting for all outbound
 * backend fetch clients (Bilibili, LLM, Search, Sidecar Webhook).
 */

import { parseEnvBoolean } from './env-parse.js';

export type OutboundUrlGuardOptions = {
  /**
   * Allow loopback / RFC1918 / ULA / single-label internal hostnames (e.g. local Ollama
   * or Docker sidecar webhooks). Cloud metadata endpoints and link-local addresses are
   * ALWAYS blocked regardless of this flag.
   */
  allowPrivate?: boolean;
  /**
   * Allow cleartext `http:` scheme (default false — requires `https:`).
   */
  allowHttp?: boolean;
  /**
   * Optional strict allowlist of lowercased hostnames (e.g. `['api.bilibili.com']`).
   */
  allowedHosts?: string[];
};

export class UnsafeOutboundUrlError extends Error {
  readonly reason: string;

  constructor(reason: string, message?: string) {
    super(message ?? `Unsafe outbound URL blocked: ${reason}`);
    this.name = 'UnsafeOutboundUrlError';
    this.reason = reason;
  }
}

const ALWAYS_BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '100.100.100.200',
  'fd00:ec2::254',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'metadata.aliyun.com',
  'metadata.tencentyun.com',
  'instance-data',
  'instance-data.ec2.internal',
]);

/**
 * Trim whitespace and strip trailing slashes from a configured base URL.
 */
export function normalizeBaseUrl(rawBaseUrl: string): string {
  return rawBaseUrl.trim().replace(/\/+$/, '');
}

function normalizeHostname(rawHostname: string): string {
  let host = rawHostname.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  const zoneIdx = host.indexOf('%');
  if (zoneIdx !== -1) {
    host = host.slice(0, zoneIdx);
  }
  return host.replace(/\.+$/, '');
}

function extractIpv4Octets(host: string): [number, number, number, number] | null {
  const dotted = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (dotted) {
    const octets = dotted.slice(1).map((part) => Number.parseInt(part, 10));
    if (octets.every((n) => n >= 0 && n <= 255)) {
      return octets as [number, number, number, number];
    }
    return null;
  }

  const mappedDotted = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(host);
  if (mappedDotted) {
    const octets = mappedDotted.slice(1).map((part) => Number.parseInt(part, 10));
    if (octets.every((n) => n >= 0 && n <= 255)) {
      return octets as [number, number, number, number];
    }
    return null;
  }

  // Node WHATWG URL normalizes IPv4-mapped IPv6 literals to hex form (e.g. ::ffff:a9fe:a9fe).
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (mappedHex) {
    const hi = Number.parseInt(mappedHex[1], 16);
    const lo = Number.parseInt(mappedHex[2], 16);
    return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
  }

  return null;
}

function isAlwaysBlockedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b, c, d] = octets;
  // 169.254.0.0/16 — link-local & AWS/GCP/Azure IMDS (169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 100.100.100.200 — Alibaba Cloud IMDS
  if (a === 100 && b === 100 && c === 100 && d === 200) return true;
  // 0.0.0.0/8 — "this network" unspecified route
  if (a === 0) return true;
  return false;
}

function isPrivateIpv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  // 127.0.0.0/8 loopback
  if (a === 127) return true;
  // 10.0.0.0/8 RFC1918
  if (a === 10) return true;
  // 172.16.0.0/12 RFC1918
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16 RFC1918
  if (a === 192 && b === 168) return true;
  // 100.64.0.0/10 CGNAT / shared address space
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved
  if (a >= 224) return true;
  return false;
}

function isAlwaysBlockedIpv6(host: string): boolean {
  if (!host.includes(':')) return false;
  // AWS EC2 IPv6 IMDS
  if (host === 'fd00:ec2::254' || host.startsWith('fd00:ec2:')) return true;
  // Unspecified address ::
  if (host === '::' || /^0(?::0){1,7}$/.test(host)) return true;
  // Link-local fe80::/10 (fe80..febf)
  if (/^fe[89ab][0-9a-f]:/i.test(host)) return true;
  // Multicast ff00::/8
  if (/^ff[0-9a-f]{2}:/i.test(host)) return true;
  return false;
}

function isPrivateIpv6(host: string): boolean {
  if (!host.includes(':')) return false;
  // Loopback ::1
  if (host === '::1' || /^(?:0:){7}1$/.test(host)) return true;
  // Unique Local Address fc00::/7 (fc00..fdff)
  if (/^f[cd][0-9a-f]{2}:/i.test(host)) return true;
  return false;
}

/**
 * Validate an outbound URL before issuing `fetch()`.
 * Throws `UnsafeOutboundUrlError` when scheme, host, or address violates policy.
 */
export function assertSafeOutboundUrl(rawUrl: string, options: OutboundUrlGuardOptions = {}): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new UnsafeOutboundUrlError('invalid_url');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new UnsafeOutboundUrlError('disallowed_scheme');
  }

  if (parsed.protocol === 'http:' && !options.allowHttp) {
    throw new UnsafeOutboundUrlError('insecure_scheme');
  }

  if (parsed.username || parsed.password) {
    throw new UnsafeOutboundUrlError('embedded_credentials');
  }

  const host = normalizeHostname(parsed.hostname);
  if (!host) {
    throw new UnsafeOutboundUrlError('missing_host');
  }

  // Always block cloud metadata hosts & link-local ranges even when allowPrivate=true.
  if (
    ALWAYS_BLOCKED_METADATA_HOSTS.has(host) ||
    host.endsWith('.metadata.google.internal') ||
    host.endsWith('.metadata.goog')
  ) {
    throw new UnsafeOutboundUrlError('cloud_metadata_blocked');
  }

  const ipv4Octets = extractIpv4Octets(host);
  if (ipv4Octets) {
    if (isAlwaysBlockedIpv4(ipv4Octets)) {
      throw new UnsafeOutboundUrlError('cloud_metadata_or_link_local_blocked');
    }
    if (!options.allowPrivate && isPrivateIpv4(ipv4Octets)) {
      throw new UnsafeOutboundUrlError('private_ip_blocked');
    }
  } else if (host.includes(':')) {
    if (isAlwaysBlockedIpv6(host)) {
      throw new UnsafeOutboundUrlError('cloud_metadata_or_link_local_blocked');
    }
    if (!options.allowPrivate && isPrivateIpv6(host)) {
      throw new UnsafeOutboundUrlError('private_ip_blocked');
    }
  } else if (!options.allowPrivate) {
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      !host.includes('.')
    ) {
      throw new UnsafeOutboundUrlError('private_host_blocked');
    }
  }

  if (options.allowedHosts && options.allowedHosts.length > 0) {
    const allowed = new Set(options.allowedHosts.map((entry) => normalizeHostname(entry)).filter(Boolean));
    if (!allowed.has(host)) {
      throw new UnsafeOutboundUrlError('host_not_allowed');
    }
  }

  return parsed;
}

/**
 * Resolve SSRF guard policy for Bilibili API outbound calls.
 * In production (or when BILIBILI_ALLOW_CUSTOM_BASE_URL=false explicitly), strictly
 * restricts requests to `https://api.bilibili.com` unless operator opts in via
 * `BILIBILI_ALLOW_CUSTOM_BASE_URL=true`.
 */
export function resolveBilibiliUrlGuardOptions(): OutboundUrlGuardOptions {
  const allowCustom = parseEnvBoolean(process.env.BILIBILI_ALLOW_CUSTOM_BASE_URL, false);
  const explicitDeny = process.env.BILIBILI_ALLOW_CUSTOM_BASE_URL !== undefined && !allowCustom;
  const enforceDefaultHost = !allowCustom && (process.env.NODE_ENV === 'production' || explicitDeny);
  return {
    allowPrivate: false,
    allowHttp: false,
    ...(enforceDefaultHost ? { allowedHosts: ['api.bilibili.com'] } : {}),
  };
}
