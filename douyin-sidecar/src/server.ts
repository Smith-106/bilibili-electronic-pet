import Fastify, { type FastifyInstance } from 'fastify';
import {
  createSidecarServer,
  type BasePublishPayload,
} from '@bili-pet/sidecar-kit';

export type PublishPayload = BasePublishPayload<'douyin'>;

function normalizeMode(value: string | undefined): 'mock' | 'webhook_proxy' {
  return value === 'webhook_proxy' ? 'webhook_proxy' : 'mock';
}

export function createServer(
  env: NodeJS.ProcessEnv = process.env,
): FastifyInstance {
  const mode = normalizeMode(env.DOUYIN_DRIVER_MODE);

  return createSidecarServer({
    fastifyFactory: Fastify,
    serviceName: 'douyin-sidecar',
    platform: 'douyin',
    mode,
    env,
    tokenEnvKey: 'DOUYIN_SIDECAR_TOKEN',
    upstreamUrlEnvKey: 'DOUYIN_UPSTREAM_URL',
    upstreamTokenEnvKey: 'DOUYIN_UPSTREAM_TOKEN',
    upstreamTimeoutEnvKey: 'DOUYIN_UPSTREAM_TIMEOUT_SECONDS',
  });
}
