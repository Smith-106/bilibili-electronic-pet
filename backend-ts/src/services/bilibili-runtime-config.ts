import type { PrismaClient } from '@prisma/client';

import { getPrisma } from '../lib/prisma.js';
import { parseEnvInt } from '../lib/env-parse.js';
import { createLogger } from '../lib/logger.js';
import { decrypt } from './credential-crypto.js';
import { ensureTraceId, recordObservabilityEvent } from './observability.js';

const log = createLogger('bilibili-runtime-config');

export interface BilibiliRuntimeConfig {
  sessdata: string;
  biliJct: string;
  buvid: string;
  buvid4: string;
  dedeuserid: string;
  baseUrl: string;
  userAgent: string;
  timeout: number;
  retries: number;
  source: 'database' | 'environment';
  credentialId: number | null;
  credentialName: string | null;
  /**
   * Optional mock injection for the simulated stage (P3 warmup / L7). When set,
   * postReply short-circuits before issuing fetch and returns a fake
   * PostReplyResult so the simulated stage can drive -352 behavior_anomaly
   * (or success) responses end-to-end through classifyAntiriskSubclass →
   * applyBackoff without touching the real Bilibili API. Default undefined in
   * real_publish (loadBilibiliRuntimeConfig never populates it).
   */
  mockPostReplyResult?: {
    success?: boolean;
    rpid?: string;
    error_code?: number;
    v_voucher?: string;
  };
}

type BilibiliCredentialReader = Pick<PrismaClient, 'bilibiliCredential'>;

type ActiveBilibiliCredential = {
  id: number;
  name: string;
  sessdata: string;
  bili_jct: string;
  buvid3: string;
  buvid4: string | null;
};

function readIntegerEnv(name: string, fallback: number, min: number, max: number): number {
  return parseEnvInt(process.env[name], fallback, min, max);
}

function buildCommonConfig(): Omit<
  BilibiliRuntimeConfig,
  'sessdata' | 'biliJct' | 'buvid' | 'buvid4' | 'source' | 'credentialId' | 'credentialName'
> {
  return {
    dedeuserid: process.env.BILIBILI_DEDEUSERID || '',
    baseUrl: process.env.BILIBILI_BASE_URL || 'https://api.bilibili.com',
    userAgent:
      process.env.BILIBILI_USER_AGENT ||
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0',
    timeout: readIntegerEnv('BILIBILI_TIMEOUT', 30000, 100, 120_000),
    retries: readIntegerEnv('BILIBILI_RETRIES', 3, 1, 10),
  };
}

function hasRequiredCredentialFields(config: Pick<BilibiliRuntimeConfig, 'sessdata' | 'biliJct' | 'buvid'>): boolean {
  return Boolean(config.sessdata && config.biliJct && config.buvid);
}

function buildEnvironmentConfig(): BilibiliRuntimeConfig | null {
  const config: BilibiliRuntimeConfig = {
    ...buildCommonConfig(),
    sessdata: process.env.BILIBILI_SESSDATA || '',
    biliJct: process.env.BILIBILI_BILI_JCT || '',
    buvid: process.env.BILIBILI_BUVID3 || '',
    buvid4: process.env.BILIBILI_BUVID4 || '',
    source: 'environment',
    credentialId: null,
    credentialName: null,
  };

  return hasRequiredCredentialFields(config) ? config : null;
}

/**
 * BUG-006: thrown when an active DB credential row exists but its ciphertext cannot be
 * decrypted (e.g. CREDENTIAL_ENCRYPTION_KEY rotated after the credential was encrypted, or
 * ciphertext corruption). Distinct from a DB query failure: a decrypt failure MUST NOT
 * silently fall back to environment credentials — that would mask the credential-store
 * failure and publish with the wrong persona. loadBilibiliRuntimeConfig surfaces it as null
 * so postReply throws NotConfiguredError and the real root cause is visible.
 */
export class CredentialDecryptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialDecryptError';
  }
}

function buildDatabaseConfig(credential: ActiveBilibiliCredential): BilibiliRuntimeConfig | null {
  // BUG-006: decrypt failures (rotated key / corrupted ciphertext) MUST surface, not be
  // masked by env fallback. Wrap so the outer catch can distinguish a decrypt failure from a
  // generic DB query failure and refuse to fall back to env credentials in the decrypt case.
  let decryptedSessdata: string;
  let decryptedBiliJct: string;
  let decryptedBuvid3: string;
  let decryptedBuvid4: string;
  try {
    decryptedSessdata = decrypt(String(credential.sessdata ?? ''));
    decryptedBiliJct = decrypt(String(credential.bili_jct ?? ''));
    decryptedBuvid3 = decrypt(String(credential.buvid3 ?? ''));
    decryptedBuvid4 = credential.buvid4 ? decrypt(String(credential.buvid4)) : '';
  } catch (error) {
    throw new CredentialDecryptError(
      `credential ${credential.id} decrypt failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const config: BilibiliRuntimeConfig = {
    ...buildCommonConfig(),
    sessdata: decryptedSessdata.trim(),
    biliJct: decryptedBiliJct.trim(),
    buvid: decryptedBuvid3.trim(),
    buvid4: decryptedBuvid4.trim(),
    source: 'database',
    credentialId: credential.id,
    credentialName: credential.name,
  };

  return hasRequiredCredentialFields(config) ? config : null;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function loadBilibiliRuntimeConfig(
  prisma: BilibiliCredentialReader = getPrisma(),
): Promise<BilibiliRuntimeConfig | null> {
  let credential: ActiveBilibiliCredential | null = null;
  try {
    credential = (await prisma.bilibiliCredential.findFirst({
      where: { is_active: true },
      orderBy: [{ updated_at: 'desc' }, { id: 'desc' }],
    })) as ActiveBilibiliCredential | null;
  } catch (error) {
    // DB query failure (table missing, connection error): fall back to env so a transient DB
    // issue does not hard-block publishing. Signals will re-trigger readiness flags red.
    log.warn(
      `[bilibili] Failed to load active credential from database; falling back to environment variables: ${getErrorMessage(error)}`,
    );
    return buildEnvironmentConfig();
  }

  if (credential) {
    try {
      const config = buildDatabaseConfig(credential);
      if (config) {
        return config;
      }
      // Decrypt succeeded but the credential is incomplete (missing required fields) — env
      // fallback is safe here (no decrypt failure is being masked).
      log.warn(
        `[bilibili] Active credential ${credential.id} is incomplete; falling back to environment variables`,
      );
    } catch (error) {
      // BUG-006: decrypt failure (rotated key / corrupted ciphertext) MUST NOT fall back to
      // env — that would mask the credential-store failure and publish with the wrong
      // persona. Return null so postReply throws NotConfiguredError and the operator sees
      // the real root cause (credential_decrypt_failed) instead of a silent env swap.
      log.error(
        `[bilibili] Active credential ${credential.id} could not be decrypted; refusing to fall back to environment variables: ${getErrorMessage(error)}`,
      );
      void recordObservabilityEvent({
        event_type: 'credential_decrypt_failed',
        trace_id: ensureTraceId(),
        status: 'failed',
        metadata: {
          credential_id: credential.id,
          error_class: error instanceof Error ? error.name : typeof error,
        },
      }).catch(() => {});
      return null;
    }
  }

  return buildEnvironmentConfig();
}

/**
 * Resolve the active persona identifier for antirisk signal attribution (TASK-002).
 *
 * Persona source: the `name` field of the active BilibiliCredential (is_active=true,
 * latest updated_at). A-layer per-persona backoff + C-layer @self detection share this
 * attribution key, so it MUST match the credential.name the @self gate matches against.
 *
 * Reuses the same query as loadBilibiliRuntimeConfig but selects only `name` (lighter row).
 * Returns null when no active credential exists OR the lookup throws — the caller
 * (publisher.ts publishIntentWithResult) treats null as a non-fatal persona attribution
 * gap (logs warn, persists the antirisk signal with persona_id=null) so the tuple-return
 * contract is never broken (L7). This is a foundational accessor, always runs (L8 — the
 * A/C layers consume persona_id downstream; the accessor itself is not feature-flag-gated).
 */
export async function getActivePersonaName(prisma: BilibiliCredentialReader = getPrisma()): Promise<string | null> {
  try {
    const credential = await prisma.bilibiliCredential.findFirst({
      where: { is_active: true },
      orderBy: [{ updated_at: 'desc' }, { id: 'desc' }],
      select: { name: true },
    });
    return credential?.name ?? null;
  } catch (error) {
    log.warn(
      `[bilibili] getActivePersonaName failed; persona_id will be null for antirisk attribution: ${getErrorMessage(error)}`,
    );
    void recordObservabilityEvent({
      event_type: 'persona_id_resolution_failed',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: {
        error_class: error instanceof Error ? error.name : typeof error,
      },
    }).catch(() => {});
    return null;
  }
}
