export type ConnectionStatus = {
  connected: boolean;
  error?: string;
};

export type RuntimeSettings = {
  databaseUrl: string;
  celeryBrokerUrl: string;
  celeryResultBackend: string;
  apiKey: string;
  adminSessionSecret?: string;
  adminSessionTtlSeconds?: number;
  llmProvider: string;
  llmApiKeyConfigured: boolean;
  llmFallbackToMock: boolean;
  searchProvider: string;
  searchApiKeyConfigured: boolean;
  searchCxConfigured: boolean;
  publisherMode: string;
  publisherWebhookUrlConfigured: boolean;
  bilibiliEnabled: boolean;
  bilibiliPollEnabled: boolean;
  bilibiliPollIntervalSeconds: number;
  bilibiliPublishEnabled: boolean;
  bilibiliEnvCredentialConfigured: boolean;
  killSwitch: boolean;
  gatewayToken: string;
  gatewayHmacSecret: string;
  commentIngressToken: string;
  publicCompanionActionsEnabled?: boolean;
  platformBilibiliEnabled: boolean;
  platformQqEnabled: boolean;
  platformDouyinEnabled: boolean;
  platformKuaishouEnabled: boolean;
  platformBilibiliPublishSource: string;
  platformQqPublishSource: string;
  platformDouyinPublishSource: string;
  platformKuaishouPublishSource: string;
};

export type BilibiliDiagnostics = {
  ready: boolean;
  blocking_reasons: string[];
  effective_publish_mode: string;
  signals: Record<string, unknown>;
  checks?: Record<string, unknown>;
  release_gates?: Record<string, unknown>;
};
