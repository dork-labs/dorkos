/**
 * Reading what the OpenCode SDK answered.
 *
 * @module services/runtimes/opencode/sessions/sdk-result
 */

/**
 * Unwrap a hey-api `fields`-style result, throwing a descriptive error when
 * the SDK reports a failure. Session-list aggregation degrades a thrown error
 * to a per-runtime warning (ADR-0310). Shared with the runtime facade for its
 * own SDK calls (session.get, session.abort, provider.list, …).
 */
export function unwrap<T>(
  result: { data?: T; error?: unknown; response?: Response },
  op: string
): T {
  if (result.data !== undefined) return result.data;
  const detail =
    result.error === undefined
      ? `HTTP ${result.response?.status ?? 'unknown'}`
      : JSON.stringify(result.error);
  throw new Error(`OpenCode ${op} failed: ${detail}`);
}
