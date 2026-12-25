import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { PlatformName } from '../domain/contracts/platform.js';
import { ensureTraceId, recordObservabilityEvent } from '../services/observability.js';
import { createLogger } from '../lib/logger.js';
import { getSharedJson, setSharedJson } from '../lib/shared-runtime-state.js';

const log = createLogger('platform-control-state');
const SHARED_CONTROL_STATE_KEY = 'control:platform_overrides';
const CONTROL_STATE_SYNC_TTL_MS = 5_000;

type PlatformControlState = {
  enabled: boolean;
  stage: 'trial' | 'paused';
  updatedAt: string;
};

type SharedControlStateEnvelope = {
  __v: 2;
  overrides: Record<string, PlatformControlState>;
  tombstones: Record<string, string>;
  resetAt?: string;
};

const overrides = new Map<PlatformName, PlatformControlState>();
const platformTombstones = new Map<PlatformName, string>();
let globalResetAt: string | null = null;
let hydrated = false;
let lastSharedSyncAt = 0;
let refreshInFlight: Promise<void> | null = null;

function resolveControlStateFilePath(): string {
  const configured = String(process.env.PLATFORM_CONTROL_STATE_FILE ?? '').trim();
  if (configured) {
    return configured;
  }
  return fileURLToPath(new URL('../../.runtime/platform-control-state.json', import.meta.url));
}

function loadPersistedOverrides(): void {
  const filePath = resolveControlStateFilePath();
  if (!existsSync(filePath)) {
    hydrated = true;
    return;
  }

  try {
    const raw = readFileSync(filePath, 'utf8').trim();
    if (!raw) {
      hydrated = true;
      return;
    }

    const parsed = JSON.parse(raw) as Record<string, PlatformControlState>;
    overrides.clear();
    for (const [platform, state] of Object.entries(parsed)) {
      if (!state || typeof state !== 'object') {
        continue;
      }
      overrides.set(platform as PlatformName, {
        enabled: Boolean(state.enabled),
        stage: state.enabled ? 'trial' : 'paused',
        updatedAt: typeof state.updatedAt === 'string' && state.updatedAt ? state.updatedAt : new Date().toISOString(),
      });
    }
  } catch (error) {
    log.warn('platform_control_state_load_failed', {
      file_path: filePath,
      error_class: error instanceof Error ? error.name : typeof error,
    });
    void recordObservabilityEvent({
      event_type: 'platform_control_state_load_failed',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: {
        error_class: error instanceof Error ? error.name : typeof error,
      },
    }).catch(() => {});
    overrides.clear();
  }

  hydrated = true;
}

function ensureHydrated(): void {
  if (!hydrated) {
    loadPersistedOverrides();
  }
}

function persistOverrides(): void {
  const filePath = resolveControlStateFilePath();
  if (overrides.size === 0) {
    rmSync(filePath, { force: true });
    return;
  }

  mkdirSync(dirname(filePath), { recursive: true });
  const payload = Object.fromEntries([...overrides.entries()].sort(([left], [right]) => left.localeCompare(right)));
  writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

function syncOverridesToSharedStore(): void {
  const sortedOverrides = Object.fromEntries(
    [...overrides.entries()].sort(([left], [right]) => left.localeCompare(right)),
  );
  const sortedTombstones = Object.fromEntries(
    [...platformTombstones.entries()].sort(([left], [right]) => left.localeCompare(right)),
  );
  const envelope: SharedControlStateEnvelope = {
    __v: 2,
    overrides: sortedOverrides,
    tombstones: sortedTombstones,
    ...(globalResetAt ? { resetAt: globalResetAt } : {}),
  };
  void setSharedJson(SHARED_CONTROL_STATE_KEY, envelope);
}

function resolveEffectiveTombstone(platform: PlatformName): string | null {
  const perPlatform = platformTombstones.get(platform) ?? null;
  if (globalResetAt && perPlatform) {
    return globalResetAt >= perPlatform ? globalResetAt : perPlatform;
  }
  return globalResetAt ?? perPlatform;
}

function isEnvelopeV2(value: unknown): value is SharedControlStateEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  return rec.__v === 2 && Boolean(rec.overrides) && typeof rec.overrides === 'object' && !Array.isArray(rec.overrides);
}

function mergeRemoteOverrides(remoteOverrides: Record<string, PlatformControlState>): void {
  for (const [platform, state] of Object.entries(remoteOverrides)) {
    if (!state || typeof state !== 'object') {
      continue;
    }
    const platformKey = platform as PlatformName;
    const remoteUpdatedAt =
      typeof state.updatedAt === 'string' && state.updatedAt ? state.updatedAt : new Date().toISOString();
    const tombstone = resolveEffectiveTombstone(platformKey);
    if (tombstone && remoteUpdatedAt <= tombstone) {
      continue;
    }
    const existing = overrides.get(platformKey);
    if (!existing || !existing.updatedAt || remoteUpdatedAt >= existing.updatedAt) {
      overrides.set(platformKey, {
        enabled: Boolean(state.enabled),
        stage: state.enabled ? 'trial' : 'paused',
        updatedAt: remoteUpdatedAt,
      });
    }
  }
}

/**
 * Hydrate platform rollout overrides from Redis shared store (ISS-002 / W1-02) so API and
 * Worker processes see identical trial/paused states across containers, honoring explicit
 * reset tombstones (`resetAt` / per-platform tombstones) so resets never resurrect stale state.
 */
export async function hydratePlatformControlStateFromSharedStore(): Promise<void> {
  ensureHydrated();
  const remote = await getSharedJson<SharedControlStateEnvelope | Record<string, PlatformControlState>>(
    SHARED_CONTROL_STATE_KEY,
  );
  lastSharedSyncAt = Date.now();
  if (!remote || typeof remote !== 'object') {
    return;
  }

  if (isEnvelopeV2(remote)) {
    if (typeof remote.resetAt === 'string' && remote.resetAt) {
      if (!globalResetAt || remote.resetAt > globalResetAt) {
        globalResetAt = remote.resetAt;
      }
      for (const [platform, state] of [...overrides.entries()]) {
        if (!state.updatedAt || state.updatedAt <= globalResetAt) {
          overrides.delete(platform);
        }
      }
    }

    if (remote.tombstones && typeof remote.tombstones === 'object') {
      for (const [platform, tombstoneTs] of Object.entries(remote.tombstones)) {
        if (typeof tombstoneTs !== 'string' || !tombstoneTs) {
          continue;
        }
        const platformKey = platform as PlatformName;
        const currentTombstone = platformTombstones.get(platformKey);
        const latestTombstone =
          !currentTombstone || tombstoneTs > currentTombstone ? tombstoneTs : currentTombstone;
        platformTombstones.set(platformKey, latestTombstone);
        const existing = overrides.get(platformKey);
        if (existing && (!existing.updatedAt || existing.updatedAt <= latestTombstone)) {
          overrides.delete(platformKey);
        }
      }
    }

    mergeRemoteOverrides(remote.overrides);
    return;
  }

  // Backward-compatible legacy flat Record<PlatformName, PlatformControlState> format.
  mergeRemoteOverrides(remote as Record<string, PlatformControlState>);
}

/**
 * Refresh platform control state from shared store when the 5s TTL has expired.
 * Coalesces concurrent callers onto a single in-flight refresh promise.
 */
export async function refreshPlatformControlStateIfStale(force = false): Promise<void> {
  ensureHydrated();
  const now = Date.now();
  if (!force && lastSharedSyncAt > 0 && now - lastSharedSyncAt < CONTROL_STATE_SYNC_TTL_MS) {
    return;
  }
  if (!refreshInFlight) {
    refreshInFlight = hydratePlatformControlStateFromSharedStore().finally(() => {
      refreshInFlight = null;
    });
  }
  await refreshInFlight;
}

function triggerBackgroundRefreshIfStale(): void {
  if (lastSharedSyncAt > 0 && Date.now() - lastSharedSyncAt >= CONTROL_STATE_SYNC_TTL_MS) {
    void refreshPlatformControlStateIfStale().catch((error: unknown) => {
      log.warn('platform_control_state_refresh_failed', {
        error_class: error instanceof Error ? error.name : typeof error,
      });
    });
  }
}

export function getPlatformControlState(platform: PlatformName): PlatformControlState | null {
  ensureHydrated();
  triggerBackgroundRefreshIfStale();
  return overrides.get(platform) ?? null;
}

export function setPlatformControlState(
  platform: PlatformName,
  input: { enabled: boolean; updatedAt?: string },
): PlatformControlState {
  ensureHydrated();
  const next: PlatformControlState = {
    enabled: input.enabled,
    stage: input.enabled ? 'trial' : 'paused',
    updatedAt: input.updatedAt ?? new Date().toISOString(),
  };
  platformTombstones.delete(platform);
  overrides.set(platform, next);
  persistOverrides();
  syncOverridesToSharedStore();
  return next;
}

export function resolvePlatformEffectiveEnabled(baseEnabled: boolean, platform: PlatformName): boolean {
  ensureHydrated();
  triggerBackgroundRefreshIfStale();
  const override = overrides.get(platform);
  if (!override) return baseEnabled;
  if (!baseEnabled) return false;
  return override.enabled;
}

export async function resolvePlatformEffectiveEnabledShared(
  baseEnabled: boolean,
  platform: PlatformName,
): Promise<boolean> {
  await refreshPlatformControlStateIfStale();
  return resolvePlatformEffectiveEnabled(baseEnabled, platform);
}

export function resetPlatformControlState(platform?: PlatformName): void {
  ensureHydrated();
  const resetAt = new Date().toISOString();
  if (platform) {
    overrides.delete(platform);
    platformTombstones.set(platform, resetAt);
  } else {
    overrides.clear();
    platformTombstones.clear();
    globalResetAt = resetAt;
  }
  persistOverrides();
  syncOverridesToSharedStore();
}
