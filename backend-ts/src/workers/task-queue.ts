/**
 * Task queue infrastructure using BullMQ
 */

import { Queue, Worker, Job, QueueOptions, WorkerOptions, type JobsOptions } from 'bullmq';
import {
  type RedisConnectionConfig,
  buildProducerRedisConnectionConfig,
  buildWorkerRedisConnectionConfig,
} from '../lib/redis-config.js';
import { NonRetryableWorkerError, RetryableWorkerError } from './errors.js';
import { recordObservabilityEvent, ensureTraceId } from '../services/observability.js';
import {
  WorkerConfig,
  buildDefaultWorkerConfig,
  buildDefaultWorkerRetryConfig,
  secondsToMs,
} from './worker-config.js';
import { createLogger } from '../lib/logger.js';

const log = createLogger('task-queue');

/**
 * Base task payload
 */
export type BaseTaskPayload = {
  trace_id?: string;
};

/**
 * Task processor function type
 */
export type TaskProcessor<P extends BaseTaskPayload> = (job: Job<P>) => Promise<Record<string, unknown>>;

export const DEFAULT_WORKER_RETRY_JITTER = 0.5;

/**
 * Build BullMQ job retry/backoff options from live worker retry env vars
 * (`WORKER_MAX_RETRIES`, `WORKER_RETRY_BACKOFF`, `WORKER_RETRY_JITTER`).
 */
export function buildWorkerRetryJobOptions(): Pick<JobsOptions, 'attempts' | 'backoff'> {
  const retryConfig = buildDefaultWorkerRetryConfig();
  return {
    attempts: Math.max(1, retryConfig.maxRetries),
    backoff: {
      type: 'exponential',
      delay: secondsToMs(retryConfig.retryBackoff),
      ...(retryConfig.retryJitter ? { jitter: DEFAULT_WORKER_RETRY_JITTER } : {}),
    },
  };
}

/**
 * Task queue factory
 */
export function createTaskQueue<P extends BaseTaskPayload>(
  queueName: string,
  connection?: RedisConnectionConfig,
): Queue<P, unknown, string> {
  const config = connection ?? buildProducerRedisConnectionConfig();
  const retryJobOptions = buildWorkerRetryJobOptions();
  const options: QueueOptions = {
    connection: config,
    defaultJobOptions: {
      ...retryJobOptions,
      removeOnComplete: {
        count: 100,
        age: 24 * 3600, // 24 hours
      },
      removeOnFail: {
        count: 500,
        age: 7 * 24 * 3600, // 7 days
      },
    },
  };

  const queue = new Queue<P>(queueName, options);
  // 监听队列级 error 事件，防止 Redis 断连触发 Node 未捕获 error 崩溃
  if (typeof queue.on === 'function') {
    queue.on('error', (error: Error) => {
      log.warn('task_queue_error', {
        queue: queueName,
        error_class: error instanceof Error ? error.constructor.name : typeof error,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
  return queue;
}

/**
 * Worker factory with error classification
 */
export function createTaskWorker<P extends BaseTaskPayload>(
  queueName: string,
  processor: TaskProcessor<P>,
  workerConfig?: Partial<WorkerConfig>,
  connection?: RedisConnectionConfig,
): Worker<P> {
  const config = workerConfig ?? buildDefaultWorkerConfig();
  const killSwitch = (config as WorkerConfig).killSwitch ?? false;
  const redisConfig = connection ?? buildWorkerRedisConnectionConfig();

  const workerOptions: WorkerOptions = {
    connection: redisConfig,
    limiter: {
      max: 100,
      duration: 60000, // 100 jobs per minute
    },
    // H5 F2 fix: BullMQ default lockDuration=30s < publish+probe duration 触发 stall redelivery
    // → 双 worker race TOCTOU. 加长 lock 到 120s + maxStalledCount=2 (允 1 次重试 stall 后才判死)
    // + stalledInterval=60s (降低 stall 检查频率避免 30s 误判). 与 F1 (safeCreatePublishLog catch
    // P2002 as duplicate-success 用 unique index 兜 TOCTOU window) 成 minimal pair: F2 防触发, F1 兜底.
    lockDuration: 120000,
    maxStalledCount: 2,
    stalledInterval: 60000,
  };

  const worker = new Worker<P>(
    queueName,
    async (job: Job<P>) => {
      // Kill-switch check: throw to mark job as failed (not silently completed)
      if (killSwitch) {
        throw new NonRetryableWorkerError('kill_switch_enabled');
      }

      try {
        return await processor(job);
      } catch (error) {
        // Re-throw classified errors
        if (error instanceof NonRetryableWorkerError) {
          throw error;
        }
        if (error instanceof RetryableWorkerError) {
          throw error;
        }

        // Wrap unknown errors as retryable
        const message = error instanceof Error ? error.message : String(error);
        throw new RetryableWorkerError(message);
      }
    },
    workerOptions,
  );

  // Event handlers
  worker.on('completed', (job: Job<P>, result: Record<string, unknown>) => {
    log.info(`[Worker] Job ${job.id} completed`, { job_id: job.id, result });
  });

  worker.on('failed', (job: Job<P> | undefined, error: Error) => {
    // OBS-001 + IMP-H22: BullMQ 移入 failed-set 的 job 绕过 processor 的 job_finished 路径,
    // 关联 job.data.trace_id 与 comment_id/attempts 使终态失败与全链路 trace 对齐.
    const jobData = job?.data as Record<string, unknown> | undefined;
    const rawTraceId =
      typeof jobData?.trace_id === 'string' && jobData.trace_id.trim() ? jobData.trace_id.trim() : undefined;
    const commentId = typeof jobData?.comment_id === 'string' ? jobData.comment_id : undefined;
    void recordObservabilityEvent({
      event_type: 'worker_job_failed',
      trace_id: ensureTraceId(rawTraceId),
      comment_id: commentId,
      status: 'failed',
      metadata: {
        job_id: job?.id,
        comment_id: commentId ?? null,
        attempts_made: job?.attemptsMade ?? null,
        max_attempts: job?.opts?.attempts ?? null,
        error_class: error.constructor.name,
        message: error.message,
        retryable: error instanceof RetryableWorkerError,
      },
    }).catch((err: unknown) => {
      log.warn('worker_job_failed_event_record_failed', {
        job_id: job?.id,
        error: err instanceof Error ? err.message : String(err),
      });
    });
    if (error instanceof NonRetryableWorkerError) {
      log.error(`[Worker] Job ${job?.id} failed (non-retryable)`, { job_id: job?.id, error: error.message });
    } else if (error instanceof RetryableWorkerError) {
      log.warn(`[Worker] Job ${job?.id} failed (will retry)`, { job_id: job?.id, error: error.message });
    } else {
      log.error(`[Worker] Job ${job?.id} failed (unexpected)`, error);
    }
  });

  worker.on('stalled', (jobId: string) => {
    log.warn('worker_job_stalled', {
      queue: queueName,
      job_id: jobId,
    });
    void recordObservabilityEvent({
      event_type: 'worker_job_stalled',
      trace_id: ensureTraceId(),
      status: 'degraded',
      metadata: {
        queue: queueName,
        job_id: jobId,
      },
    }).catch((err: unknown) => {
      log.warn('worker_job_stalled_event_record_failed', {
        job_id: jobId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  });

  worker.on('error', (error: Error) => {
    // OBS-001: worker 级致命错 (Redis 断连/stall redeliver) 原仅 console.
    // 补 fire-and-forget event 使 worker 致命错可见.
    void recordObservabilityEvent({
      event_type: 'worker_fatal',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: {
        error_class: error.constructor.name,
        message: error.message,
      },
    }).catch((err: unknown) => {
      log.warn('worker_fatal_event_record_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
    log.error('[Worker] Worker error', error);
  });

  return worker;
}

type TypedQueueAdd<P extends BaseTaskPayload> = (
  name: string,
  data: P,
  opts?: JobsOptions,
) => Promise<Job<P, unknown, string>>;

/**
 * Enqueue task with idempotency
 */
export async function enqueueTask<P extends BaseTaskPayload>(
  queue: Queue<P, unknown, string>,
  payload: P,
  jobId?: string,
): Promise<Job<P, unknown, string>> {
  const options: JobsOptions | undefined = jobId ? { jobId } : undefined;
  return (queue.add as unknown as TypedQueueAdd<P>).call(queue, 'process', payload, options);
}

export function normalizeQueueError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  return 'queue_unavailable';
}

const DEFAULT_TRY_ENQUEUE_TIMEOUT_MS = 3000;

export async function tryEnqueueTask<P extends BaseTaskPayload>(
  queue: Queue<P, unknown, string>,
  payload: P,
  jobId?: string,
  options?: JobsOptions,
  timeoutMs = DEFAULT_TRY_ENQUEUE_TIMEOUT_MS,
): Promise<{ queued: true } | { queued: false; error: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const addOptions: JobsOptions = {
      ...(options ?? {}),
      ...(jobId ? { jobId } : {}),
    };
    const addPromise = (queue.add as unknown as TypedQueueAdd<P>).call(queue, 'process', payload, addOptions);
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      // 超时后若底层 queue.add 晚些 reject，避免触发 UnhandledPromiseRejection
      addPromise.catch(() => undefined);
      await Promise.race([
        addPromise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('queue_timeout'));
          }, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } else {
      await addPromise;
    }
    return { queued: true };
  } catch (error) {
    return {
      queued: false,
      error: normalizeQueueError(error),
    };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
