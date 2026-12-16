/**
 * What a person's repeated reads are grouped by in the audit log, for the capability dispatcher
 * (`capability-dispatch.ts`). Its own module so the dispatcher stays within its line limit.
 *
 * @module routes/read-group
 */
import type { RequestFacts } from '../http/request-facts.js';
import { deviceIdOf } from '../services/core/auth/sessions/signed-in-devices.js';

/**
 * What a person's repeated reads are grouped by in the audit log (DOR-4978):
 * the sign-in's opaque device id, else the network address. Never a session
 * id, a key or anything the caller chose. Carried on the person proof to the
 * audit observer only, never into a handler's context.
 *
 * @param facts - The request's facts.
 */
export function readGroupOf(facts: RequestFacts): string {
  const sessionId = facts.user?.sessionId;
  if (sessionId) return `sign-in:${deviceIdOf(sessionId)}`;
  return `address:${facts.peerAddress ?? 'unknown'}`;
}
