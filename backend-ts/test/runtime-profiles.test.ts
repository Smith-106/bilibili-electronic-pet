import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockPrisma = vi.hoisted(() => ({
  observabilityEvent: {
    groupBy: vi.fn(),
  },
}));

vi.mock('../src/lib/prisma.js', () => ({
  getPrisma: () => mockPrisma,
}));

import {
  SHARED_STATE_PREFIX,
  __resetSharedRuntimeStoreForTest,
  setSharedRuntimeStoreForTest,
} from '../src/lib/shared-runtime-state.js';
import {
  RUNTIME_PROFILES_SYNC_TTL_MS,
  SHARED_RUNTIME_PROFILES_KEY,
  __resetRuntimeProfilesForTest,
  getEffectiveRoleProfile,
  getEffectiveStyleProfile,
  hydrateRuntimeProfilesFromSharedStore,
  refreshRuntimeProfilesIfStale,
  resetRuntimeProfiles,
  setEffectiveRoleProfile,
  setEffectiveStyleProfile,
} from '../src/services/runtime-profiles.js';
import { defaultGetRoleProfile, defaultGetStyleProfile, defaultSetStyleProfile } from '../src/server/defaults/role-card-and-profile.js';
import { buildDefaultWorkerKillSwitchConfig } from '../src/workers/worker-config.js';
import { countObservabilityEventsBySubclass } from '../src/services/db-queries-admin.js';

describe('runtime profiles shared sync, worker KILL_SWITCH parsing, and observability subclass query (SPEC-002/004/008)', () => {
  const originalEnv = {
    STYLE_PROFILE_DEFAULT: process.env.STYLE_PROFILE_DEFAULT,
    ROLE_PROFILE_DEFAULT: process.env.ROLE_PROFILE_DEFAULT,
    KILL_SWITCH: process.env.KILL_SWITCH,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    __resetRuntimeProfilesForTest();
    __resetSharedRuntimeStoreForTest();
    delete process.env.STYLE_PROFILE_DEFAULT;
    delete process.env.ROLE_PROFILE_DEFAULT;
    delete process.env.KILL_SWITCH;
  });

  afterEach(() => {
    vi.useRealTimers();
    __resetRuntimeProfilesForTest();
    __resetSharedRuntimeStoreForTest();
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('synchronizes style/role overrides across processes via Redis shared store with tombstones and 5s single-flight TTL (SPEC-002)', async () => {
    const shared = new Map<string, string>();
    const getSpy = vi.fn(async (key: string) => shared.get(key) ?? null);
    setSharedRuntimeStoreForTest({
      get: getSpy,
      async set(key, value) {
        shared.set(key, value);
      },
      async del(key) {
        shared.delete(key);
      },
      async incrBy() {
        return null;
      },
    });

    // 实例 A 写入 style/role 配置
    await setEffectiveStyleProfile('meme', '2026-12-25T10:00:00.000Z');
    await setEffectiveRoleProfile('playful', '2026-12-25T10:00:00.000Z');
    expect(defaultGetStyleProfile()).toMatchObject({ style_profile: 'meme' });
    expect(defaultGetRoleProfile()).toMatchObject({ role_profile: 'playful' });
    expect(shared.has(`${SHARED_STATE_PREFIX}${SHARED_RUNTIME_PROFILES_KEY}`)).toBe(true);

    // 模拟实例 B（空本地缓存 + 空 env）冷启动水合
    __resetRuntimeProfilesForTest();
    delete process.env.STYLE_PROFILE_DEFAULT;
    delete process.env.ROLE_PROFILE_DEFAULT;
    await hydrateRuntimeProfilesFromSharedStore();
    expect(getEffectiveStyleProfile()).toBe('meme');
    expect(getEffectiveRoleProfile()).toBe('playful');

    // TTL 内重复刷新被节流，不额外访问 Redis
    const callsAfterHydrate = getSpy.mock.calls.length;
    await refreshRuntimeProfilesIfStale();
    expect(getSpy).toHaveBeenCalledTimes(callsAfterHydrate);

    // 实例 A 重置 style_profile（写入 per-key tombstone），实例 B 过期后强制刷新不会复活旧值
    await resetRuntimeProfiles('style_profile', '2026-12-25T10:05:00.000Z');
    expect(getEffectiveStyleProfile()).toBe('auto');

    // 重新注入一个较旧的本地缓存值，再强制从 Redis 刷新 -> tombstone 必须清除旧值
    await hydrateRuntimeProfilesFromSharedStore();
    expect(getEffectiveStyleProfile()).toBe('auto');
    expect(getEffectiveRoleProfile()).toBe('playful');

    // 全局 reset tombstone 同样跨实例生效
    await resetRuntimeProfiles(undefined, '2026-12-25T10:10:00.000Z');
    __resetRuntimeProfilesForTest();
    await refreshRuntimeProfilesIfStale(true);
    expect(getEffectiveStyleProfile()).toBe('auto');
    expect(getEffectiveRoleProfile()).toBe('auto');

    // 并发 single-flight 合并：TTL 过期后同时发起 5 次刷新只发 1 次共享存储读
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + RUNTIME_PROFILES_SYNC_TTL_MS + 100);
    const beforeBurst = getSpy.mock.calls.length;
    await Promise.all([
      refreshRuntimeProfilesIfStale(),
      refreshRuntimeProfilesIfStale(),
      refreshRuntimeProfilesIfStale(),
      refreshRuntimeProfilesIfStale(),
      refreshRuntimeProfilesIfStale(),
    ]);
    expect(getSpy.mock.calls.length - beforeBurst).toBe(1);

    // 通过 defaultSetStyleProfile 写入也能在 defaultGetStyleProfile 动态反映
    await defaultSetStyleProfile({ styleProfile: 'warm' });
    expect(defaultGetStyleProfile().style_profile).toBe('warm');
  });

  it('parses KILL_SWITCH with canonical boolean semantics across truthy and falsy env values (SPEC-004)', () => {
    delete process.env.KILL_SWITCH;
    expect(buildDefaultWorkerKillSwitchConfig().killSwitch).toBe(false);

    for (const truthy of ['1', 'true', 'TRUE', 'yes', 'on']) {
      process.env.KILL_SWITCH = truthy;
      expect(buildDefaultWorkerKillSwitchConfig().killSwitch).toBe(true);
    }

    for (const falsy of ['0', 'false', 'FALSE', 'no', 'off', '']) {
      process.env.KILL_SWITCH = falsy;
      expect(buildDefaultWorkerKillSwitchConfig().killSwitch).toBe(false);
    }
  });

  it('includes account_alive_probe_failed in countObservabilityEventsBySubclass query filter (SPEC-008)', async () => {
    mockPrisma.observabilityEvent.groupBy.mockResolvedValueOnce([
      { error_subclass: 'account_session_expired', _count: { _all: 2 } },
      { error_subclass: 'rate_limit', _count: { _all: 4 } },
    ]);
    const since = new Date('2026-12-25T00:00:00.000Z');
    const result = await countObservabilityEventsBySubclass(since);

    expect(result).toEqual({
      account_session_expired: 2,
      rate_limit: 4,
    });
    expect(mockPrisma.observabilityEvent.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          event_type: {
            in: ['antirisk_signal_detected', 'reply_visibility_check', 'account_alive_probe_failed'],
          },
        }),
      }),
    );
  });
});
