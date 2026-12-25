// GENERATED FILE — DO NOT EDIT.
// 由 scripts/gen-frontend-contracts.mjs 从以下单一真源生成:
// - backend-ts/src/domain/contracts/runtime.ts
// - backend-ts/src/domain/contracts/platform.ts
// - backend-ts/src/domain/contracts/pet.ts
// - backend-ts/src/server/contracts.ts
// 重新生成: npm run gen:contracts

export type BilibiliDiagnostics = {
  ready: boolean;
  blocking_reasons: string[];
  effective_publish_mode: string;
  signals: Record<string, unknown>;
  checks?: Record<string, unknown>;
  release_gates?: Record<string, unknown>;
};

export type PlatformName = 'bilibili' | 'qq' | 'douyin' | 'kuaishou';

export type PlatformCapabilityStatus = 'available' | 'partial' | 'disabled' | 'unsupported' | 'planned';

export type PlatformCapabilityDescriptor = {
  key: string;
  status: PlatformCapabilityStatus;
  note?: string;
};

export type PlatformConnectionSnapshot = {
  platform: PlatformName;
  enabled: boolean;
  adapterKey: string;
  status: 'connected' | 'degraded' | 'disconnected' | 'unknown';
  lastCheckedAt?: string | null;
  lastError?: string | null;
  capabilities: PlatformCapabilityDescriptor[];
  rolloutControl?: {
    enabled: boolean;
    stage: 'trial' | 'paused';
    updatedAt?: string | null;
  };
};

export type PetActionName = 'pat' | 'feed' | 'wake';

export type CompanionInteractionKind = PetActionName | 'signal' | 'fallback';

export type CompanionInteraction = {
  kind: CompanionInteractionKind;
  title: string;
  detail: string;
  timestamp: string;
  source: string;
};

export type PetNeedSnapshot = {
  key: string;
  label: string;
  value: string;
  trend?: 'up' | 'down' | 'steady';
};

export type PetRelationshipState = {
  level: string;
  note: string;
};

export type PetProgressState = {
  stage: string;
  progressLabel: string;
  nextMilestone?: string | null;
};

export type PetProfile = {
  petName: string;
  species?: string | null;
  archetype?: string | null;
};

export type PetProactiveSignal = {
  key: string;
  label: string;
  detail: string;
  dueAt?: string | null;
};

export type PetCoreStateSnapshot = {
  profile: PetProfile;
  relationship: PetRelationshipState;
  progress: PetProgressState;
  needs: PetNeedSnapshot[];
  proactiveSignals: PetProactiveSignal[];
};

export type CompanionState = {
  petName: string;
  statusLine: string;
  loopMode: string;
  lastCheckIn: string;
  adapterLabel: string;
  loopHint: string;
  mood: {
    label: string;
    note: string;
  };
  memoryTitle: string;
  memorySummary: string;
  vitals: Array<{ label: string; value: string }>;
  recentSignals: string[];
  recentInteractions: CompanionInteraction[];
};

export type CompanionStateV2 = {
  version: 'v2';
  snapshot: PetCoreStateSnapshot;
  companion: CompanionState;
};

export type CompanionActionEnvelope = {
  action: PetActionName;
  note?: string;
  source?: string;
};

export type RoleCardValue = string | Record<string, unknown>;

export type RoleCard = {
  id: number;
  key: string;
  name: string;
  description: string;
  system_prompt: string;
  tone: RoleCardValue;
  constraints: RoleCardValue;
  enabled: boolean;
  is_active: boolean;
  created_at: string | null;
  updated_at: string | null;
};

export type KnowledgeEntry = {
  id: number;
  category: string;
  title: string;
  content: string;
  enabled: boolean;
  created_at?: string | null;
  updated_at: string | null;
};

export type MemorySpace = {
  id: number;
  space_key: string;
  space_type: string;
  title: string;
  summary: string;
  created_at: string | null;
  updated_at: string | null;
};

export type MemoryGrant = {
  id: number;
  space_id: number;
  subject_type: string;
  subject_id: string;
  access_level: string;
  created_at: string | null;
  updated_at: string | null;
};

export type MemoryItem = {
  id: number;
  space_id: number;
  item_key: string;
  content: string;
  content_type: string;
  source: string;
  item_metadata: Record<string, unknown>;
  created_at: string | null;
  updated_at: string | null;
};

export type IdentityLink = {
  id: number;
  subject_type: string;
  subject_id: string;
  platform: string;
  external_id: string;
  display_name: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export type ReplyJob = {
  id: number;
  comment_id: string;
  canonical_comment_id: string | null;
  status: string;
  reply_text: string | null;
  style_profile: string | null;
  role_profile: string | null;
  role_card_key: string | null;
  force_long: boolean | null;
  platform: string | null;
  route_context?: {
    platform?: string;
    container_id?: string;
    user_id?: string;
    parent_external_id?: string;
    chat_type?: 'group' | 'private';
  } | null;
  created_at: string | null;
  updated_at: string | null;
  comment_content: string | null;
};

export type BilibiliVideo = {
  id: number;
  bvid: string;
  aid?: number | string | null;
  title?: string | null;
  owner_mid?: number | string | null;
  poll_enabled: boolean;
  comment_count?: number | null;
  last_polled_at?: string | null;
  last_poll_status?: string | null;
  last_poll_error?: string | null;
  last_rpid?: number | string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type AdminJobItem = {
  id: string;
  status: string;
  raw_status?: string;
  comment_text: string | null;
  comment_content?: string | null;
  reply_text?: string | null;
  risk_flags: string[];
  route_context: Record<string, unknown> | null;
  created_at: string | null;
  updated_at?: string | null;
  published_at?: string | null;
};

export type AdminBilibiliCredential = {
  id: number;
  name: string;
  is_active: boolean;
  has_sessdata?: boolean;
  has_bili_jct?: boolean;
  buvid3?: string | null;
  expires_at: string | null;
  last_used_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type AdminOverviewResponse = {
  ok?: boolean;
  generated_at?: string;
  totals?: {
    comments?: number;
    jobs?: number;
    published?: number;
    pending_review?: number;
    failed?: number;
  };
  by_status?: Record<string, number>;
  total_comments?: number;
  total_jobs?: number;
  total_published?: number;
  pending_review?: number;
  total_failed?: number;
  readiness_summary?: {
    observability_drop_count: number;
    drop_count_threshold_exceeded: boolean;
  };
};

export type AdminMetricsOverviewResponse = {
  ok: boolean;
  totals: {
    comments: number;
    jobs: number;
  };
  by_status: Record<string, number>;
  by_antirisk_subclass: Record<string, number>;
};

export type AdminObservabilitySummary = {
  window_minutes: number;
  by_error_subclass: Record<string, number>;
  observability_drop_count: number;
};

export type AdminObservabilitySummaryResponse = {
  ok?: boolean;
  summary?: AdminObservabilitySummary & Record<string, unknown>;
};

export type AdminAuditSummaryResponse = {
  ok: boolean;
  days: number;
  total?: number;
  ok_count?: number;
  failed_count?: number;
  totals: Record<string, unknown>;
  by_action: Record<string, unknown>;
  by_status?: Record<string, unknown>;
  by_result: Record<string, unknown>;
};

export type AdminAuditLogItem = {
  id: number;
  action: string;
  target_type: string;
  target_id: number | null;
  ok: boolean;
  status: string | null;
  trace_id: string | null;
  detail: string | null;
  payload: Record<string, unknown>;
  created_at: string | null;
};

export type AdminAuditLogsResponse = {
  ok: boolean;
  summary: {
    total: number;
    returned: number;
    limit: number;
  };
  items: AdminAuditLogItem[];
};

export type AdminGatewayLogItem = {
  id: number;
  platform: string | null;
  canonical_comment_id: string | null;
  comment_id: string;
  reply_hash: string;
  source: string;
  status: string;
  published_at: string | null;
  failure_reason: string | null;
  created_at: string | null;
  reply_text?: string | null;
};

export type AdminGatewayLogsListResponse = {
  ok?: boolean;
  total?: number;
  count?: number;
  items: AdminGatewayLogItem[];
};

export type DailyMetricPoint = {
  date: string;
  comments: number;
  comment_count: number;
  jobs: number;
  job_count: number;
  queued: number;
  published: number;
  published_count: number;
  manual_queue: number;
  blocked: number;
  failed: number;
  failed_count: number;
  dedupe_skipped: number;
  skipped: number;
  skipped_count: number;
  status_breakdown: Record<string, number>;
  total: number;
};

export type AdminDailyMetricsResponse = {
  ok: boolean;
  days: number;
  totals: Record<string, number>;
  items: DailyMetricPoint[];
};

export type AdminKnowledgeListResponse = {
  ok: boolean;
  items: KnowledgeEntry[];
};

export type AdminKnowledgeItemResponse = {
  ok: boolean;
  item: KnowledgeEntry;
};

export type StyleProfileResponse = {
  ok: boolean;
  style_profile: string;
  style?: string;
  preset_profiles?: string[];
};

export type RoleProfileResponse = {
  ok: boolean;
  role_profile: string;
  role?: string;
  preset_profiles?: string[];
};

export type AdminRoleCardsResponse = {
  ok?: boolean;
  active_role_card_key?: string | null;
  items: RoleCard[];
};

export type AdminRoleCardItemResponse = {
  ok: boolean;
  item: RoleCard;
};

export type AdminMemorySpacesResponse = {
  ok?: boolean;
  items: MemorySpace[];
};

export type AdminMemorySpaceItemResponse = {
  ok: boolean;
  item: MemorySpace;
};

export type AdminMemoryItemsResponse = {
  ok?: boolean;
  items: MemoryItem[];
};

export type AdminMemoryItemResponse = {
  ok: boolean;
  item: MemoryItem;
};

export type AdminMemoryGrantsResponse = {
  ok?: boolean;
  items: MemoryGrant[];
};

export type AdminMemoryGrantItemResponse = {
  ok: boolean;
  item: MemoryGrant;
};

export type AdminMemoryIdentityLinksResponse = {
  ok?: boolean;
  items: IdentityLink[];
};

export type AdminMemoryIdentityLinkItemResponse = {
  ok: boolean;
  item: IdentityLink;
};

export type AdminJobsListResponse = {
  ok?: boolean;
  items: AdminJobItem[];
  total?: number;
  limit?: number;
  offset?: number;
};

export type AdminJobDetailResponse = {
  ok?: boolean;
  job?: ReplyJob;
  item?: ReplyJob;
};

export type AdminBatchActionItemResult = {
  job_id: number | string;
  ok: boolean;
  status?: string;
  requeued?: boolean;
  error?: string;
};

export type AdminBatchActionResponse = {
  ok: boolean;
  summary: {
    total: number;
    success: number;
    failed: number;
  };
  results: AdminBatchActionItemResult[];
  trace_id?: string;
};

export type AdminCommentRecord = {
  id: number;
  platform: string | null;
  canonical_comment_id: string | null;
  comment_id: string;
  video_id: string | null;
  user_id: string | null;
  content: string;
  parent_id: string | null;
  route_context?: ReplyJob['route_context'];
  created_at: string | null;
};

export type AdminCommentsListResponse = {
  ok: boolean;
  total: number;
  items: AdminCommentRecord[];
};

export type AdminCommentDetailResponse = {
  ok: boolean;
  comment: AdminCommentRecord;
  jobs: ReplyJob[];
};

export type AdminBilibiliStatusResponse = {
  ok?: boolean;
  enabled?: boolean;
  polling_enabled?: boolean;
  poll_enabled?: boolean;
  publish_enabled?: boolean;
  video_count?: number;
  config?: {
    enabled?: boolean;
    poll_enabled?: boolean;
    publish_enabled?: boolean;
    poll_interval_seconds?: number;
    rate_limit_per_minute?: number;
  };
  credential?: AdminBilibiliCredential | null;
  videos?: {
    total?: number;
    video_count?: number;
    poll_enabled_count?: number;
  };
  diagnostics?: BilibiliDiagnostics;
};

export type AdminBilibiliVideosResponse = {
  ok?: boolean;
  items: BilibiliVideo[];
  total: number;
};

export type AdminBilibiliCredentialsResponse = {
  ok?: boolean;
  items: AdminBilibiliCredential[];
};

export type AdminPlatformsResponse = {
  ok?: boolean;
  items: PlatformConnectionSnapshot[];
};

export type AdminPlatformControlResponse = {
  ok: boolean;
  item: PlatformConnectionSnapshot;
};

export type AdminPetOverviewResponse = {
  ok: boolean;
  item: CompanionStateV2;
};

export type AdminPetActionResponse = {
  ok: boolean;
  action: PetActionName | string;
  item_key: string;
};

export type ReadinessStatusResponse = {
  view?: 'public' | 'full';
  status?: string;
  ready?: boolean;
  authenticated?: boolean;
  foundation_ready?: boolean;
  delivery_ready?: boolean;
  product_ready?: boolean;
  kill_switch?: boolean;
  effective_publish_mode?: string;
  config?: Record<string, unknown>;
  publish?: Record<string, unknown>;
  foundation_blockers?: string[];
  delivery_blockers?: string[];
  delivery_capability_blockers?: string[];
  product_blockers?: string[];
  blocking_reasons?: string[];
  delivery_signals?: Record<string, unknown>;
  bilibili_diagnostics?: BilibiliDiagnostics;
  checks?: Record<string, unknown>;
  completion_matrix?: Record<string, unknown>;
  product_readiness?: Record<string, unknown>;
};

/** admin-api Job 视图 = 后端 AdminJobItem wire。 */
export type Job = AdminJobItem;

/** admin-api BilibiliVideo 视图 = 后端 wire + 兼容别名 (video_id/enabled 恒为 undefined)。 */
export type BilibiliVideoView = BilibiliVideo & { video_id?: number; enabled?: boolean };

/** admin-api BilibiliCredential 视图 = 后端 wire + 兼容别名 (credential_id/active 恒为 undefined)。 */
export type BilibiliCredentialView = AdminBilibiliCredential & { credential_id?: number; active?: boolean };

/** admin-api RoleCard 视图 = 后端 wire + 兼容别名 (active 为 is_active 别名)。 */
export type RoleCardView = RoleCard & { active?: boolean };

/** admin-api MemorySpace 视图 = 后端 wire。 */
export type MemorySpaceView = MemorySpace;

/** admin-api MemoryItem 视图 = 后端 wire。 */
export type MemoryItemView = MemoryItem;

/** admin-api MemoryIdentityLink 视图 = 后端 IdentityLink wire。 */
export type MemoryIdentityLink = IdentityLink;

/** admin-api KnowledgeDocument 视图 = 后端 KnowledgeEntry wire。 */
export type KnowledgeDocument = KnowledgeEntry;

/** admin-api AuditLog 视图 = 后端 AdminAuditLogItem wire。 */
export type AuditLog = AdminAuditLogItem;

/** admin-api AuditLogSummary 视图 = 后端 AdminAuditSummaryResponse wire。 */
export type AuditLogSummary = AdminAuditSummaryResponse;

/** admin-api GatewayPublishLog 视图 = 后端 AdminGatewayLogItem wire。 */
export type GatewayPublishLog = AdminGatewayLogItem;

/** admin-api PetOverview 视图 = 后端 AdminPetOverviewResponse wire。 */
export type PetOverview = AdminPetOverviewResponse;

/** admin-api PlatformConnection 视图 = 后端 PlatformConnectionSnapshot wire。 */
export type PlatformConnection = PlatformConnectionSnapshot;
