import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  buildDefaultWorkerConfigMock,
  buildDefaultWorkerRetryConfigMock,
  buildProducerRedisConnectionConfigMock,
  buildWorkerRedisConnectionConfigMock,
  queueConstructorMock,
  queueInstances,
  workerConstructorMock,
  workerInstances,
} = vi.hoisted(() => {
  const qInstances: Array<{
    queueName: string;
    options: Record<string, unknown>;
    handlers: Record<string, (...args: unknown[]) => void>;
    on: ReturnType<typeof vi.fn>;
  }> = [];

  const instances: Array<{
    queueName: string;
    processor: (job: { data: { trace_id?: string } }) => Promise<Record<string, unknown>>;
    options: Record<string, unknown>;
    handlers: Record<string, (...args: unknown[]) => void>;
    on: ReturnType<typeof vi.fn>;
  }> = [];

  const queueMock = vi.fn(function (
    this: (typeof qInstances)[number],
    queueName: string,
    options: Record<string, unknown>,
  ) {
    this.queueName = queueName;
    this.options = options;
    this.handlers = {};
    this.on = vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      this.handlers[event] = handler;
      return this;
    });
    qInstances.push(this);
  });

  const workerMock = vi.fn(function (
    this: (typeof instances)[number],
    queueName: string,
    processor: (job: { data: { trace_id?: string } }) => Promise<Record<string, unknown>>,
    options: Record<string, unknown>,
  ) {
    this.queueName = queueName;
    this.processor = processor;
    this.options = options;
    this.handlers = {};
    this.on = vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      this.handlers[event] = handler;
      return this;
    });
    instances.push(this);
  });

  return {
    buildDefaultWorkerConfigMock: vi.fn(() => ({
      killSwitch: false,
      maxRetries: 3,
      retryBackoff: 2,
      retryJitter: true,
    })),
    buildDefaultWorkerRetryConfigMock: vi.fn(() => ({
      maxRetries: 3,
      retryBackoff: 2,
      retryJitter: true,
    })),
    buildProducerRedisConnectionConfigMock: vi.fn(() => ({
      host: '127.0.0.1',
      port: 6379,
      maxRetriesPerRequest: 1,
      enableReadyCheck: false,
      enableOfflineQueue: false,
      connectTimeout: 2000,
      commandTimeout: 3000,
    })),
    buildWorkerRedisConnectionConfigMock: vi.fn(() => ({
      host: '127.0.0.1',
      port: 6379,
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
    })),
    queueConstructorMock: queueMock,
    queueInstances: qInstances,
    workerConstructorMock: workerMock,
    workerInstances: instances,
  };
});

vi.mock('bullmq', async (importOriginal) => {
  const actual = await importOriginal<typeof import('bullmq')>();
  return {
    ...actual,
    Job: vi.fn(),
    Queue: queueConstructorMock,
    Worker: workerConstructorMock,
  };
});

vi.mock('../src/lib/redis-config.js', () => ({
  buildProducerRedisConnectionConfig: buildProducerRedisConnectionConfigMock,
  buildWorkerRedisConnectionConfig: buildWorkerRedisConnectionConfigMock,
  buildRedisConnectionConfig: buildProducerRedisConnectionConfigMock,
}));

vi.mock('../src/workers/worker-config.js', () => ({
  buildDefaultWorkerConfig: buildDefaultWorkerConfigMock,
  buildDefaultWorkerRetryConfig: buildDefaultWorkerRetryConfigMock,
  secondsToMs: (seconds: number) => seconds * 1000,
}));

import { UnrecoverableError } from 'bullmq';
import { buildCommentEventJobId } from '../src/services/comment-ingest-pipeline.js';
import { NonRetryableWorkerError, RetryableWorkerError } from '../src/workers/errors.js';
import {
  createTaskQueue,
  createTaskWorker,
  enqueueTask,
  normalizeQueueError,
  tryEnqueueTask,
} from '../src/workers/task-queue.js';

describe('task queue infrastructure', () => {
  let consoleLogSpy: ReturnType<typeof vi.spyOn>;
  let consoleWarnSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    queueInstances.splice(0);
    workerInstances.splice(0);
    consoleLogSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    consoleLogSpy.mockRestore();
    consoleWarnSpy.mockRestore();
    consoleErrorSpy.mockRestore();
  });

  it('creates queues with fast-fail producer config, error listener, and retention options', () => {
    const queue = createTaskQueue('comment-event');

    expect(queue).toBeInstanceOf(queueConstructorMock);
    expect(buildProducerRedisConnectionConfigMock).toHaveBeenCalledOnce();
    expect(buildWorkerRedisConnectionConfigMock).not.toHaveBeenCalled();
    expect(queueConstructorMock).toHaveBeenCalledWith(
      'comment-event',
      expect.objectContaining({
        connection: expect.objectContaining({
          host: '127.0.0.1',
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
        }),
        defaultJobOptions: expect.objectContaining({
          attempts: 3,
          backoff: { type: 'exponential', delay: 2000, jitter: 0.5 },
          removeOnComplete: { count: 100, age: 24 * 3600 },
          removeOnFail: { count: 500, age: 7 * 24 * 3600 },
        }),
      }),
    );
    expect(queueInstances[0]?.on).toHaveBeenCalledWith('error', expect.any(Function));
    queueInstances[0]?.handlers.error(new Error('redis down'));
    expect(consoleWarnSpy).toHaveBeenCalledWith(expect.stringContaining('task_queue_error'));
  });

  it('propagates custom worker retry config (attempts, backoff delay, jitter toggle) into createTaskQueue defaults (W1-01)', () => {
    buildDefaultWorkerRetryConfigMock.mockReturnValueOnce({
      maxRetries: 5,
      retryBackoff: 7,
      retryJitter: false,
    });

    createTaskQueue('custom-retry-queue');

    expect(queueConstructorMock).toHaveBeenCalledWith(
      'custom-retry-queue',
      expect.objectContaining({
        defaultJobOptions: expect.objectContaining({
          attempts: 5,
          backoff: { type: 'exponential', delay: 7000 },
        }),
      }),
    );
  });

  it('uses an explicit queue connection when provided', () => {
    const connection = { host: 'redis.local', port: 6380, maxRetriesPerRequest: 1 };

    createTaskQueue('custom-queue', connection);

    expect(buildProducerRedisConnectionConfigMock).not.toHaveBeenCalled();
    expect(queueConstructorMock).toHaveBeenCalledWith('custom-queue', expect.objectContaining({ connection }));
  });

  it('runs processors through createTaskWorker and registers event handlers', async () => {
    const processor = vi.fn(async () => ({ ok: true }));

    const worker = createTaskWorker('comment-event', processor);
    const instance = workerInstances[0];
    const result = await instance.processor({ data: { trace_id: 'trace-1' } });

    expect(worker).toBeInstanceOf(workerConstructorMock);
    expect(buildDefaultWorkerConfigMock).toHaveBeenCalledOnce();
    expect(buildWorkerRedisConnectionConfigMock).toHaveBeenCalledOnce();
    expect(workerConstructorMock).toHaveBeenCalledWith(
      'comment-event',
      expect.any(Function),
      expect.objectContaining({
        connection: expect.objectContaining({ host: '127.0.0.1', maxRetriesPerRequest: null }),
        limiter: { max: 100, duration: 60000 },
      }),
    );
    expect(result).toEqual({ ok: true });
    expect(processor).toHaveBeenCalledWith({ data: { trace_id: 'trace-1' } });
    expect(instance.on).toHaveBeenCalledWith('completed', expect.any(Function));
    expect(instance.on).toHaveBeenCalledWith('failed', expect.any(Function));
    expect(instance.on).toHaveBeenCalledWith('error', expect.any(Function));
  });

  it('throws NonRetryableWorkerError (extending BullMQ UnrecoverableError) when kill switch is enabled', async () => {
    const processor = vi.fn(async () => ({ ok: true }));

    createTaskWorker('comment-event', processor, { killSwitch: true });
    const rejected = workerInstances[0].processor({ data: { trace_id: 'trace-kill' } });
    await expect(rejected).rejects.toThrow(NonRetryableWorkerError);
    await expect(rejected).rejects.toThrow(UnrecoverableError);
    await expect(rejected).rejects.toThrow('kill_switch_enabled');
    expect(processor).not.toHaveBeenCalled();
  });

  it('no longer treats enabled=true as a kill switch (bug fix)', async () => {
    const processor = vi.fn(async () => ({ ok: true }));

    createTaskWorker('comment-event', processor, { enabled: true } as never);
    const result = await workerInstances[0].processor({ data: {} });

    // enabled=true used to trigger kill-switch (logic inversion bug) — now fixed
    expect(result).toEqual({ ok: true });
    expect(processor).toHaveBeenCalled();
  });

  it('preserves known worker errors and wraps unknown failures as retryable', async () => {
    const nonRetryable = new NonRetryableWorkerError('bad input');
    createTaskWorker('non-retry', async () => {
      throw nonRetryable;
    });
    await expect(workerInstances[0].processor({ data: {} })).rejects.toBe(nonRetryable);

    const retryable = new RetryableWorkerError('retry me');
    createTaskWorker('retry', async () => {
      throw retryable;
    });
    await expect(workerInstances[1].processor({ data: {} })).rejects.toBe(retryable);

    createTaskWorker('unknown-error', async () => {
      throw new Error('db offline');
    });
    await expect(workerInstances[2].processor({ data: {} })).rejects.toThrow(RetryableWorkerError);
    await expect(workerInstances[2].processor({ data: {} })).rejects.toThrow('db offline');

    createTaskWorker('unknown-value', async () => {
      throw 'plain failure';
    });
    await expect(workerInstances[3].processor({ data: {} })).rejects.toThrow('plain failure');
  });

  it('logs completed, failed, and worker error events', () => {
    createTaskWorker('comment-event', async () => ({ ok: true }));
    const handlers = workerInstances[0].handlers;

    handlers.completed({ id: 'job-1' }, { ok: true });
    handlers.failed({ id: 'job-2' }, new NonRetryableWorkerError('bad input'));
    handlers.failed({ id: 'job-3' }, new RetryableWorkerError('retry me'));
    handlers.failed(undefined, new Error('unexpected'));
    handlers.error(new Error('worker down'));

    expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('[Worker] Job job-1 completed'));
    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('[Worker] Job job-2 failed (non-retryable)'));
    expect(consoleWarnSpy).toHaveBeenCalledWith(expect.stringContaining('[Worker] Job job-3 failed (will retry)'));
    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('[Worker] Job undefined failed (unexpected)'));
    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('[Worker] Worker error'));
  });

  it('enqueues tasks with optional job id', async () => {
    const add = vi.fn(async () => ({ id: 'job-1' }));
    const queue = { add };

    await expect(enqueueTask(queue as never, { trace_id: 'trace-1' }, 'job-id-1')).resolves.toEqual({
      id: 'job-1',
    });
    await enqueueTask(queue as never, { trace_id: 'trace-2' });

    expect(add).toHaveBeenNthCalledWith(1, 'process', { trace_id: 'trace-1' }, { jobId: 'job-id-1' });
    expect(add).toHaveBeenNthCalledWith(2, 'process', { trace_id: 'trace-2' }, undefined);
  });

  it('normalizes queue errors and returns try-enqueue results', async () => {
    expect(normalizeQueueError(new Error(' redis offline '))).toBe('redis offline');
    expect(normalizeQueueError(new Error('   '))).toBe('queue_unavailable');
    expect(normalizeQueueError('plain failure')).toBe('queue_unavailable');

    const add = vi.fn().mockResolvedValueOnce({ id: 'job-1' }).mockRejectedValueOnce(new Error(' redis offline '));
    const queue = { add };

    await expect(
      tryEnqueueTask(queue as never, { trace_id: 'trace-1' }, 'job-id-1', {
        attempts: 5,
      }),
    ).resolves.toEqual({ queued: true });
    await expect(tryEnqueueTask(queue as never, { trace_id: 'trace-2' })).resolves.toEqual({
      queued: false,
      error: 'redis offline',
    });
    expect(add).toHaveBeenNthCalledWith(
      1,
      'process',
      { trace_id: 'trace-1' },
      {
        attempts: 5,
        jobId: 'job-id-1',
      },
    );
    expect(add).toHaveBeenNthCalledWith(2, 'process', { trace_id: 'trace-2' }, {});
  });

  it('fails fast with queue_timeout when queue.add hangs past timeoutMs', async () => {
    const hangingAdd = vi.fn(() => new Promise<never>(() => undefined));
    const queue = { add: hangingAdd };

    await expect(tryEnqueueTask(queue as never, { trace_id: 'trace-hang' }, 'job-hang', undefined, 25)).resolves.toEqual(
      {
        queued: false,
        error: 'queue_timeout',
      },
    );
  });

  it('builds unique BullMQ jobIds for retry source while keeping normal ingest idempotent', () => {
    expect(
      buildCommentEventJobId({
        platform: 'bilibili',
        comment_id: 'c-100',
        source: 'api',
        trace_id: 'trace-1',
      }),
    ).toBe('comment-event:bilibili:c-100');

    const retryA = buildCommentEventJobId({
      platform: 'bilibili',
      comment_id: 'c-100',
      source: 'retry',
      trace_id: 'trace-retry-1',
    });
    const retryB = buildCommentEventJobId({
      platform: 'bilibili',
      comment_id: 'c-100',
      source: 'retry',
      trace_id: 'trace-retry-2',
    });
    expect(retryA).toBe('comment-event:bilibili:c-100:retry:trace-retry-1');
    expect(retryB).toBe('comment-event:bilibili:c-100:retry:trace-retry-2');
    expect(retryA).not.toBe(retryB);

    const retryNoTrace = buildCommentEventJobId({
      platform: 'bilibili',
      comment_id: 'c-100',
      source: 'retry',
    });
    expect(retryNoTrace).toMatch(/^comment-event:bilibili:c-100:retry:.+$/);
  });

  it('builds real worker and redis configs from environment fallbacks and overrides', async () => {
    const previousEnv = {
      WORKER_MAX_RETRIES: process.env.WORKER_MAX_RETRIES,
      WORKER_RETRY_BACKOFF: process.env.WORKER_RETRY_BACKOFF,
      WORKER_RETRY_JITTER: process.env.WORKER_RETRY_JITTER,
      KILL_SWITCH: process.env.KILL_SWITCH,
      REDIS_HOST: process.env.REDIS_HOST,
      REDIS_PORT: process.env.REDIS_PORT,
      REDIS_PASSWORD: process.env.REDIS_PASSWORD,
      REDIS_DB: process.env.REDIS_DB,
    };
    const workerConfig = await vi.importActual<typeof import('../src/workers/worker-config.js')>(
      '../src/workers/worker-config.js',
    );
    const redisConfig = await vi.importActual<typeof import('../src/lib/redis-config.js')>('../src/lib/redis-config.js');

    try {
      delete process.env.WORKER_MAX_RETRIES;
      delete process.env.WORKER_RETRY_BACKOFF;
      delete process.env.WORKER_RETRY_JITTER;
      delete process.env.KILL_SWITCH;
      delete process.env.REDIS_HOST;
      delete process.env.REDIS_PORT;
      delete process.env.REDIS_PASSWORD;
      delete process.env.REDIS_DB;

      expect(workerConfig.buildDefaultWorkerRetryConfig()).toEqual({
        maxRetries: 3,
        retryBackoff: 2,
        retryJitter: true,
      });
      expect(workerConfig.buildDefaultWorkerKillSwitchConfig()).toEqual({ killSwitch: false });
      expect(workerConfig.buildDefaultWorkerConfig()).toEqual({
        maxRetries: 3,
        retryBackoff: 2,
        retryJitter: true,
        killSwitch: false,
      });
      expect(workerConfig.secondsToMs(2.5)).toBe(2500);
      expect(redisConfig.buildWorkerRedisConnectionConfig()).toEqual({
        host: 'localhost',
        port: 6379,
        password: undefined,
        db: 0,
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
      });
      expect(redisConfig.buildProducerRedisConnectionConfig()).toEqual({
        host: 'localhost',
        port: 6379,
        password: undefined,
        db: 0,
        maxRetriesPerRequest: 1,
        enableReadyCheck: false,
        enableOfflineQueue: false,
        connectTimeout: 2000,
        commandTimeout: 3000,
      });
      expect(redisConfig.buildRedisConnectionConfig()).toEqual(redisConfig.buildProducerRedisConnectionConfig());
      const probeConfig = redisConfig.buildRedisProbeConnectionConfig();
      expect(probeConfig).toMatchObject({
        host: 'localhost',
        port: 6379,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        connectTimeout: 1000,
        commandTimeout: 1500,
      });
      expect(probeConfig.retryStrategy?.(1)).toBeNull();

      process.env.WORKER_MAX_RETRIES = '5';
      process.env.WORKER_RETRY_BACKOFF = '9';
      process.env.WORKER_RETRY_JITTER = 'false';
      process.env.KILL_SWITCH = 'true';
      process.env.REDIS_HOST = 'redis.local';
      process.env.REDIS_PORT = '6380';
      process.env.REDIS_PASSWORD = 'secret';
      process.env.REDIS_DB = '2';

      expect(workerConfig.buildDefaultWorkerConfig()).toEqual({
        maxRetries: 5,
        retryBackoff: 9,
        retryJitter: false,
        killSwitch: true,
      });
      expect(redisConfig.buildWorkerRedisConnectionConfig()).toEqual({
        host: 'redis.local',
        port: 6380,
        password: 'secret',
        db: 2,
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
      });
      expect(redisConfig.buildProducerRedisConnectionConfig()).toEqual({
        host: 'redis.local',
        port: 6380,
        password: 'secret',
        db: 2,
        maxRetriesPerRequest: 1,
        enableReadyCheck: false,
        enableOfflineQueue: false,
        connectTimeout: 2000,
        commandTimeout: 3000,
      });

      process.env.REDIS_PORT = 'not-a-port';
      process.env.REDIS_DB = 'not-a-db';
      expect(redisConfig.buildWorkerRedisConnectionConfig()).toMatchObject({
        port: 6379,
        db: 0,
      });
    } finally {
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });
});
