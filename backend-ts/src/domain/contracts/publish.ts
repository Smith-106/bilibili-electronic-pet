import type { PlatformName } from './platform.js';

export type GatewayPublishPayload = {
  comment_id: string;
  reply_text: string;
  force_publish: boolean;
  source: string;
  trace_id?: string;
  canonical_id?: string;
  container_id?: string;
  user_id?: string;
  parent_external_id?: string;
  routing_metadata?: Record<string, string>;
};

export type PublishExecutionResult = {
  published: boolean;
  reason: string;
  publishedAt?: Date;
  status?: 'published' | 'failed' | 'pending' | 'pending_review';
};

export type PublishReservationInput = {
  platform: PlatformName;
  canonicalCommentId: string;
  commentId: string;
  replyHash: string;
  source: string;
};

export type PublishFinalizeInput = {
  reservationKey: string;
  status: 'published' | 'failed' | 'pending' | 'pending_review';
  source: string;
  failureReason?: string;
  publishedAt?: Date;
};

export type ReservePublishLogResult = {
  duplicate: boolean;
  reservationKey: string;
};

export type PublishGatewayInput = {
  commentId: string;
  replyText: string;
  forcePublish: boolean;
  source: string;
  traceId: string;
};

export type PublishPlatformInput = {
  platform: PlatformName;
  commentId: string;
  replyText: string;
  forcePublish: boolean;
  traceId: string;
  canonicalId?: string;
  containerId?: string;
  userId?: string;
  parentExternalId?: string;
  routingMetadata?: Record<string, string>;
};
