import { createLogger } from '../lib/logger.js';
import { getSharedJson, setSharedJson } from '../lib/shared-runtime-state.js';

const log = createLogger('runtime-profiles');

export const SHARED_RUNTIME_PROFILES_KEY = 'control:runtime_profiles';
export const RUNTIME_PROFILES_SYNC_TTL_MS = 5_000;

export type RuntimeProfileKey = 'style_profile' | 'role_profile';

type RuntimeProfileEntry = {
  value: string;
  updatedAt: string;
};

type SharedRuntimeProfilesEnvelope = {
  __v: 2;
  values: Partial<Record<RuntimeProfileKey, RuntimeProfileEntry>>;
  tombstones: Partial<Record<RuntimeProfileKey, string>>;
  resetAt?: string;
};

const profileOverrides = new Map<RuntimeProfileKey, RuntimeProfileEntry>();
const profileTombstones = new Map<RuntimeProfileKey, string>();
let globalResetAt: string | null = null;
let lastSharedSyncAt = 0;
let refreshInFlight: Promise<void> | null = null;

function buildEnvelope(): SharedRuntimeProfilesEnvelope {
  const values: Partial<Record<RuntimeProfileKey, RuntimeProfileEntry>> = {};
  for (const [key, entry] of profileOverrides.entries()) {
    values[key] = entry;
  }
  const tombstones: Partial<Record<RuntimeProfileKey, string>> = {};
  for (const [key, ts] of profileTombstones.entries()) {
    tombstones[key] = ts;
  }
  return {
    __v: 2,
    values,
    tombstones,
    ...(globalResetAt ? { resetAt: globalResetAt } : {}),
  };
}

function resolveEffectiveTombstone(key: RuntimeProfileKey): string | null {
  const perKey = profileTombstones.get(key) ?? null;
  if (globalResetAt && perKey) {
    return globalResetAt >= perKey ? globalResetAt : perKey;
  }
  return globalResetAt ?? perKey;
}

function isEnvelopeV2(value: unknown): value is SharedRuntimeProfilesEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  return rec.__v === 2 && Boolean(rec.values) && typeof rec.values === 'object' && !Array.isArray(rec.values);
}

function applyRemoteValue(key: RuntimeProfileKey, entry: RuntimeProfileEntry | undefined): void {
  if (!entry || typeof entry !== 'object' || typeof entry.value !== 'string') {
    return;
  }
  const normalizedValue = entry.value.trim();
  if (!normalizedValue) {
    return;
  }
  const remoteUpdatedAt =
    typeof entry.updatedAt === 'string' && entry.updatedAt ? entry.updatedAt : new Date().toISOString();
  const tombstone = resolveEffectiveTombstone(key);
  if (tombstone && remoteUpdatedAt <= tombstone) {
    return;
  }
  const existing = profileOverrides.get(key);
  if (!existing || !existing.updatedAt || remoteUpdatedAt >= existing.updatedAt) {
    profileOverrides.set(key, { value: normalizedValue, updatedAt: remoteUpdatedAt });
  }
}

/**
 * Hydrate runtime style_profile / role_profile overrides from Redis shared store (W1-02),
 * honoring per-key and global reset tombstones so cleared values never resurrect stale state.
 */
export async function hydrateRuntimeProfilesFromSharedStore(): Promise<void> {
  const remote = await getSharedJson<SharedRuntimeProfilesEnvelope>(SHARED_RUNTIME_PROFILES_KEY);
  lastSharedSyncAt = Date.now();
  if (!remote || !isEnvelopeV2(remote)) {
    return;
  }

  if (typeof remote.resetAt === 'string' && remote.resetAt) {
    if (!globalResetAt || remote.resetAt > globalResetAt) {
      globalResetAt = remote.resetAt;
    }
    for (const [key, entry] of [...profileOverrides.entries()]) {
      if (!entry.updatedAt || entry.updatedAt <= globalResetAt) {
        profileOverrides.delete(key);
      }
    }
  }

  if (remote.tombstones && typeof remote.tombstones === 'object') {
    for (const key of ['style_profile', 'role_profile'] as const) {
      const tombstoneTs = remote.tombstones[key];
      if (typeof tombstoneTs !== 'string' || !tombstoneTs) {
        continue;
      }
      const current = profileTombstones.get(key);
      const latest = !current || tombstoneTs > current ? tombstoneTs : current;
      profileTombstones.set(key, latest);
      const existing = profileOverrides.get(key);
      if (existing && (!existing.updatedAt || existing.updatedAt <= latest)) {
        profileOverrides.delete(key);
      }
    }
  }

  applyRemoteValue('style_profile', remote.values.style_profile);
  applyRemoteValue('role_profile', remote.values.role_profile);
}

/**
 * Refresh style_profile / role_profile from shared store when the 5s TTL has expired.
 * Coalesces concurrent callers onto a single in-flight refresh promise.
 */
export async function refreshRuntimeProfilesIfStale(force = false): Promise<void> {
  const now = Date.now();
  if (!force && lastSharedSyncAt > 0 && now - lastSharedSyncAt < RUNTIME_PROFILES_SYNC_TTL_MS) {
    return;
  }
  if (!refreshInFlight) {
    refreshInFlight = hydrateRuntimeProfilesFromSharedStore().finally(() => {
      refreshInFlight = null;
    });
  }
  await refreshInFlight;
}

export function triggerRuntimeProfilesRefreshIfStale(): void {
  if (lastSharedSyncAt > 0 && Date.now() - lastSharedSyncAt >= RUNTIME_PROFILES_SYNC_TTL_MS) {
    void refreshRuntimeProfilesIfStale().catch((error: unknown) => {
      log.warn('runtime_profiles_refresh_failed', {
        error_class: error instanceof Error ? error.name : typeof error,
      });
    });
  }
}

export function getStyleProfileOverride(): string | null {
  triggerRuntimeProfilesRefreshIfStale();
  return profileOverrides.get('style_profile')?.value ?? null;
}

export function getRoleProfileOverride(): string | null {
  triggerRuntimeProfilesRefreshIfStale();
  return profileOverrides.get('role_profile')?.value ?? null;
}

export function getEffectiveStyleProfile(): string {
  const override = getStyleProfileOverride();
  if (override) {
    return override;
  }
  const fromEnv = String(process.env.STYLE_PROFILE_DEFAULT ?? '').trim();
  return fromEnv || 'auto';
}

export function getEffectiveRoleProfile(fallback = 'auto'): string {
  const override = getRoleProfileOverride();
  if (override) {
    return override;
  }
  const fromEnv = String(process.env.ROLE_PROFILE_DEFAULT ?? '').trim();
  return fromEnv || fallback;
}

export async function setEffectiveStyleProfile(
  styleProfile: string,
  updatedAt = new Date().toISOString(),
): Promise<string> {
  const normalized = styleProfile.trim();
  profileTombstones.delete('style_profile');
  profileOverrides.set('style_profile', { value: normalized, updatedAt });
  process.env.STYLE_PROFILE_DEFAULT = normalized;
  await setSharedJson(SHARED_RUNTIME_PROFILES_KEY, buildEnvelope());
  return normalized;
}

export async function setEffectiveRoleProfile(
  roleProfile: string,
  updatedAt = new Date().toISOString(),
): Promise<string> {
  const normalized = roleProfile.trim();
  profileTombstones.delete('role_profile');
  profileOverrides.set('role_profile', { value: normalized, updatedAt });
  process.env.ROLE_PROFILE_DEFAULT = normalized;
  await setSharedJson(SHARED_RUNTIME_PROFILES_KEY, buildEnvelope());
  return normalized;
}

export async function resetRuntimeProfiles(
  key?: RuntimeProfileKey,
  resetAt = new Date().toISOString(),
): Promise<void> {
  if (key) {
    profileOverrides.delete(key);
    profileTombstones.set(key, resetAt);
    if (key === 'style_profile') {
      delete process.env.STYLE_PROFILE_DEFAULT;
    } else {
      delete process.env.ROLE_PROFILE_DEFAULT;
    }
  } else {
    profileOverrides.clear();
    profileTombstones.clear();
    globalResetAt = resetAt;
    delete process.env.STYLE_PROFILE_DEFAULT;
    delete process.env.ROLE_PROFILE_DEFAULT;
  }
  await setSharedJson(SHARED_RUNTIME_PROFILES_KEY, buildEnvelope());
}

export function __resetRuntimeProfilesForTest(): void {
  profileOverrides.clear();
  profileTombstones.clear();
  globalResetAt = null;
  lastSharedSyncAt = 0;
  refreshInFlight = null;
}
