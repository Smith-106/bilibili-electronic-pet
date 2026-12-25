/**
 * Normalize an incoming HTTP request body into a plain key-value record.
 * Prevents TypeError (HTTP 500) on empty-body or non-object POST payloads.
 */
export function asBodyRecord(body: unknown): Record<string, unknown> {
  if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
    return body as Record<string, unknown>;
  }
  return {};
}
