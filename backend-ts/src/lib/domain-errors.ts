/**
 * DomainHttpError — 结构化 HTTP 领域错误，将可预期的业务/输入冲突映射为确定性 4xx 响应，
 * 避免泄露 500 internal_error 或原始内部错误消息。
 */
export class DomainHttpError extends Error {
  readonly statusCode: number;
  readonly detail: string;
  readonly code?: string;

  constructor(statusCode: number, detail: string, code?: string) {
    super(detail);
    this.name = 'DomainHttpError';
    this.statusCode = statusCode;
    this.detail = detail;
    this.code = code;
  }
}

export function isDomainHttpError(error: unknown): error is DomainHttpError {
  return (
    error instanceof DomainHttpError ||
    (error instanceof Error &&
      error.name === 'DomainHttpError' &&
      typeof (error as { statusCode?: unknown }).statusCode === 'number' &&
      typeof (error as { detail?: unknown }).detail === 'string')
  );
}

export function isPlatformNotConfiguredError(error: unknown): boolean {
  if (isDomainHttpError(error) && error.detail === 'platform_not_configured') {
    return true;
  }
  return error instanceof Error && error.message === 'platform_not_configured';
}

/**
 * 检测 Prisma P2025（Record to update/delete does not exist）。
 */
export function isPrismaP2025(error: unknown): boolean {
  return (error as { code?: unknown })?.code === 'P2025';
}

/**
 * 检测 Prisma P2003（Foreign key constraint failed）。
 */
export function isPrismaP2003(error: unknown): boolean {
  return (error as { code?: unknown })?.code === 'P2003';
}
