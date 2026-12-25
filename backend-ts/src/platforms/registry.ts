import type { RuntimeSettings } from '../domain/contracts/runtime.js';
import { PLATFORM_NAMES, type PlatformAdapterContract, type PlatformName } from '../domain/contracts/platform.js';
import { MAX_INTERVAL_SECONDS, parseEnvBoolean, parseEnvInt } from '../lib/env-parse.js';
import type { CollectorSource } from '../services/collector.js';
import { isCompliancePassive } from '../services/compliance-mode.js';

export type PlatformIngressRoute = {
  path: string;
  source: CollectorSource;
  platform: PlatformName;
};

export type PlatformPollingRuntime = {
  enabled: boolean;
  intervalSeconds: number;
};

export type RegisteredPlatformAdapter = PlatformAdapterContract & {
  ingressRoutes: PlatformIngressRoute[];
  resolvePublishSource: (settings: RuntimeSettings) => string;
  isEnabled: (settings: RuntimeSettings) => boolean;
  resolvePollingRuntime: (env?: NodeJS.ProcessEnv) => PlatformPollingRuntime;
};

function isPassiveForEnv(env: NodeJS.ProcessEnv): boolean {
  if (env === process.env) {
    return isCompliancePassive();
  }
  if (env.COMPLIANCE_MODE !== undefined) {
    return env.COMPLIANCE_MODE.trim().toLowerCase() === 'passive';
  }
  return isCompliancePassive();
}

const PLATFORM_ADAPTERS: Record<PlatformName, RegisteredPlatformAdapter> = {
  bilibili: {
    platform: 'bilibili',
    adapterKey: 'bilibili-reference',
    supportsInboundEvents: true,
    supportsPublishing: true,
    supportsIdentityBinding: true,
    supportsConnectionHealth: true,
    ingressRoutes: [{ path: '/events/comment/bilibili', source: 'bilibili', platform: 'bilibili' }],
    resolvePublishSource: (settings) => settings.platformBilibiliPublishSource.trim() || 'bilibili-bot',
    isEnabled: (settings) => settings.platformBilibiliEnabled || settings.bilibiliEnabled,
    resolvePollingRuntime: (env = process.env) => ({
      enabled: !isPassiveForEnv(env) && parseEnvBoolean(env.BILIBILI_POLL_ENABLED, false),
      intervalSeconds: parseEnvInt(env.BILIBILI_POLL_INTERVAL_SECONDS, 300, 1, MAX_INTERVAL_SECONDS, {
        overflow: 'clamp-max',
      }),
    }),
  },
  qq: {
    platform: 'qq',
    adapterKey: 'qq-sidecar-scaffold',
    supportsInboundEvents: true,
    supportsPublishing: true,
    supportsIdentityBinding: true,
    supportsConnectionHealth: true,
    ingressRoutes: [{ path: '/events/comment/qq', source: 'qq', platform: 'qq' }],
    resolvePublishSource: (settings) => settings.platformQqPublishSource.trim() || 'qq-sidecar',
    isEnabled: (settings) => settings.platformQqEnabled,
    resolvePollingRuntime: () => ({
      enabled: false,
      intervalSeconds: 300,
    }),
  },
  douyin: {
    platform: 'douyin',
    adapterKey: 'douyin-sidecar-trial',
    supportsInboundEvents: true,
    supportsPublishing: true,
    supportsIdentityBinding: true,
    supportsConnectionHealth: true,
    ingressRoutes: [{ path: '/events/comment/douyin', source: 'douyin', platform: 'douyin' }],
    resolvePublishSource: (settings) => settings.platformDouyinPublishSource.trim() || 'douyin-bot',
    isEnabled: (settings) => settings.platformDouyinEnabled,
    resolvePollingRuntime: () => ({
      enabled: false,
      intervalSeconds: 300,
    }),
  },
  kuaishou: {
    platform: 'kuaishou',
    adapterKey: 'kuaishou-scaffold',
    supportsInboundEvents: true,
    supportsPublishing: true,
    supportsIdentityBinding: true,
    supportsConnectionHealth: true,
    ingressRoutes: [{ path: '/events/comment/kuaishou', source: 'kuaishou', platform: 'kuaishou' }],
    resolvePublishSource: (settings) => settings.platformKuaishouPublishSource.trim() || 'kuaishou-bot',
    isEnabled: (settings) => settings.platformKuaishouEnabled,
    resolvePollingRuntime: () => ({
      enabled: false,
      intervalSeconds: 300,
    }),
  },
};

export function resolvePlatformAdapter(platform: PlatformName): RegisteredPlatformAdapter {
  return PLATFORM_ADAPTERS[platform];
}

export function resolvePlatformBaseEnabled(platform: PlatformName, settings: RuntimeSettings): boolean {
  return resolvePlatformAdapter(platform).isEnabled(settings);
}

export function listPlatformAdapters(): RegisteredPlatformAdapter[] {
  return PLATFORM_NAMES.map((platform) => PLATFORM_ADAPTERS[platform]);
}

export function listPlatformIngressRoutes(): PlatformIngressRoute[] {
  return listPlatformAdapters().flatMap((adapter) => adapter.ingressRoutes);
}

export function listPublishingPlatforms(): PlatformName[] {
  return listPlatformAdapters()
    .filter((adapter) => adapter.supportsPublishing)
    .map((adapter) => adapter.platform);
}

export function resolvePlatformPollingRuntime(platform: PlatformName, env?: NodeJS.ProcessEnv): PlatformPollingRuntime {
  return resolvePlatformAdapter(platform).resolvePollingRuntime(env);
}
