/**
 * "Forget this install" for a computer linked to a DorkOS account (DOR-5797):
 * the one request, made with this computer's own link key, that asks for this
 * install's usage events to be removed from the account.
 *
 * Neither the key nor the id is ever logged.
 *
 * @module services/core/cloud/analytics-forget
 */
import {
  InstanceAnalyticsForgetResponseSchema,
  V1_ROUTES,
  type InstanceAnalyticsForgetResponse,
} from '@dork-labs/cloud-api';

import { logger } from '../../../lib/logger.js';
import { isAbsent, problemOf, type CloudV1Context } from './v1-client.js';

/**
 * Ask for this install's usage events to be removed from the account it is
 * linked to. Never throws: a missing route is `unavailable`, a `429` is
 * `rate_limited`, a `401` is `key_refused`, and no usable answer is `unreachable`.
 *
 * @param context - The current link, or `null` when its key can't be read.
 * @param telemetryInstanceId - This install's own usage-data id.
 * @param signal - Bounds the request.
 */
export async function askAccountToForget(
  context: CloudV1Context | null,
  telemetryInstanceId: string,
  signal: AbortSignal
): Promise<
  | InstanceAnalyticsForgetResponse['status']
  | 'unavailable'
  | 'rate_limited'
  | 'key_refused'
  | 'unreachable'
> {
  if (context === null) return 'unreachable';
  try {
    const answer = await context.client.post(
      V1_ROUTES.instancesAnalyticsForget,
      InstanceAnalyticsForgetResponseSchema,
      { body: { telemetryInstanceId }, signal }
    );
    return answer.status;
  } catch (error) {
    if (isAbsent(error)) return 'unavailable';
    const problem = problemOf(error);
    const status = problem?.status ?? statusOf(error);
    if (status === 429) return 'rate_limited';
    if (status === 401) return 'key_refused';
    logger.warn('[TelemetryForget] The account side did not take the request', {
      code: problem?.code ?? (error instanceof Error ? error.name : typeof error),
    });
    return 'unreachable';
  }
}

/** The HTTP status an error carries, when it carries one. */
function statusOf(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}
