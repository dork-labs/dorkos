/**
 * The spaces gate on the capability mount (`http.spaceGate`, DOR-4978): while the spaces experiment
 * is off, a call about any space but the official one answers `404 spaces_disabled`, before its bar
 * and before its input is read, on its own path and by id.
 *
 * @module routes/capability-space-gate
 */
import type { Context } from 'hono';
import { sendProblem } from '@dorkos/http-kit';

import type { ApiEnv } from '../http/api-chain.js';
import { spaceGateRefusal } from '../middleware/spaces-enabled.js';
import type { CapabilityDefinition } from '../services/core/capabilities/index.js';

/** One field of an input, whatever its shape. */
function fieldOf(input: unknown, field: string): unknown {
  return typeof input === 'object' && input !== null && Object.hasOwn(input, field)
    ? (input as Record<string, unknown>)[field]
    : undefined;
}

/**
 * The gate's `404`, or `undefined` to go on. The space is read raw and as the capability's schema
 * reads it, so a schema that rewrites it can never name one the gate did not see. A held call is
 * asked again as it commits.
 *
 * @param c - The request the answer is for.
 * @param capability - The capability being called, if there is one.
 * @param input - The call's raw input.
 */
export function spaceGateAnswer(
  c: Context<ApiEnv>,
  capability: Pick<CapabilityDefinition, 'input' | 'surfaces'> | undefined,
  input: unknown
): Response | undefined {
  const gate = capability?.surfaces.http?.spaceGate;
  if (!capability || gate === undefined) return undefined;
  const parsed = capability.input.safeParse(input);
  const read = parsed.success ? [parsed.data] : [];
  const refused = spaceGateRefusal(gate, {
    method: c.req.method,
    refs: [input, ...read].map((from) => fieldOf(from, 'ref')),
    url: fieldOf(input, 'url'),
  });
  return refused && sendProblem(c, refused);
}
