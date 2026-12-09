import type {
  BilibiliDiagnostics,
  ConnectionStatus,
  RuntimeSettings,
} from '../domain/contracts/runtime.js';
import type {
  GatewayPublishPayload,
  PublishExecutionResult,
  PublishFinalizeInput,
  PublishGatewayInput,
  PublishPlatformInput,
  PublishReservationInput,
  ReservePublishLogResult,
} from '../domain/contracts/publish.js';
import type {
  CompanionActionEnvelope,
  CompanionInteraction,
  CompanionInteractionKind,
  CompanionState,
  CompanionStateV2,
  PetActionName,
  PetCoreStateSnapshot,
  PetNeedSnapshot,
  PetProfile,
  PetProgressState,
  PetProactiveSignal,
  PetRelationshipState,
} from './pet-contracts.js';
import type {
  PlatformAdapterContract,
  PlatformCapabilityDescriptor,
  PlatformCapabilityStatus,
  PlatformConnectionSnapshot,
  PlatformIdentityBinding,
  PlatformIngressEnvelope,
  PlatformName,
  PlatformPublishEnvelope,
  PlatformPublishOutcome,
} from './platform-contracts.js';
import type {
  InteractionActor,
  InteractionContent,
  InteractionEvent,
  InteractionReference,
  InteractionSubjectKind,
  LegacyCommentReference,
} from '../domain/interaction/types.js';

export type {
  BilibiliDiagnostics,
  ConnectionStatus,
  GatewayPublishPayload,
  PublishExecutionResult,
  PublishFinalizeInput,
  PublishGatewayInput,
  PublishPlatformInput,
  PublishReservationInput,
  ReservePublishLogResult,
  RuntimeSettings,
};

export type AdminJobsResponse = {
  items: Array<Record<string, unknown>>;
  total: number;
  limit: number;
  offset: number;
};

export type AdminGatewayLogsResponse = {
  items: Array<Record<string, unknown>>;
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

export type CommentEvent = {
  comment_id: string;
  video_id?: string;
  user_id?: string;
  content?: string;
  parent_id?: string;
  platform?: string;
  source: string;
  trace_id?: string;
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
  aid?: number | null;
  title?: string | null;
  owner_mid?: number | null;
  poll_enabled: boolean;
  comment_count?: number | null;
  last_polled_at?: string | null;
  last_poll_status?: string | null;
  last_poll_error?: string | null;
  last_rpid?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
};

// ===== Admin API wire 契约 (单一真源: 前端类型由本文件生成) =====
// 对应 normalizers.ts normalizeAdminJobListItem 的输出形状。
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

// 对应 /api/admin/bilibili/credentials 响应 item 形状。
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

export type {
  CompanionActionEnvelope,
  CompanionInteraction,
  CompanionInteractionKind,
  InteractionActor,
  InteractionContent,
  InteractionEvent,
  InteractionReference,
  InteractionSubjectKind,
  LegacyCommentReference,
  CompanionState,
  CompanionStateV2,
  PetActionName,
  PetCoreStateSnapshot,
  PetNeedSnapshot,
  PetProfile,
  PetProgressState,
  PetProactiveSignal,
  PetRelationshipState,
  PlatformAdapterContract,
  PlatformCapabilityDescriptor,
  PlatformCapabilityStatus,
  PlatformConnectionSnapshot,
  PlatformIdentityBinding,
  PlatformIngressEnvelope,
  PlatformName,
  PlatformPublishEnvelope,
  PlatformPublishOutcome,
};
