/**
 * A program's key on a route written by hand, on any path (spec
 * `send-to-an-agent` §7.3, DOR-5325).
 *
 * A tool can ask a person first, so a key's level decides each one
 * (`key-writes.ts`). A hand-written route has no card to ask with, so there a
 * key that changes something needs Full autonomy. Reads pass.
 *
 * One gate, mounted once in `http/hono-api.ts`, right behind the capability
 * mount and before every hand route group. That place is how it tells the two
 * apart: a request the mount serves has been answered by then, so whatever
 * reaches the gate is a hand route, a new one included, or a path nothing
 * serves. No route has two answers, and there is no second list of the mount's
 * routes to keep. `http/__tests__/key-level-gate-order.test.ts` builds the real
 * app and names what may answer ahead of the gate, each with why.
 *
 * It judges a program's key only. The person, a live agent and a caller with
 * no key pass, and so does the command line's saved key at this computer. A
 * route's own bars still run behind it.
 *
 * {@link OPEN_WRITES} is the closed list of exceptions, and
 * `__tests__/key-level-gate.test.ts` fails on a line no route matches.
 *
 * @module lib/program-reach/key-level-gate
 */
import type { MiddlewareHandler } from 'hono';
import { problem } from '@dorkos/http-kit';
import type { ApiEnv } from '../../http/api-chain.js';
import { honoRequestFacts, type RequestFacts } from '../../http/request-facts.js';
import { isAtThisComputer } from '../../services/core/auth/gate-policy.js';
import { doorMatches } from './chat-doors.js';
import { invokeKeyWritesOf, type KeyWrites } from './key-writes.js';

/** Why a key at any level may call A2A. */
const A2A_TURN = 'The turn it starts, and what it may stop, is held to the key’s level.';

/**
 * The hand-written changes a key at any level may ask for, each with what
 * holds it instead. Written as `chat-doors.ts` writes a door.
 *
 * @internal Exported for testing.
 */
export const OPEN_WRITES: Readonly<Record<string, string>> = {
  'POST /api/capabilities/:id/invoke': 'Each tool answers by the key’s level (key-writes.ts).',
  'POST /api/connectors/executions': 'Each action answers by the key’s level (key-writes.ts).',
  'POST /api/connectors/cli/executions': 'Each action answers by the key’s level (key-writes.ts).',
  'ALL /mcp': 'Each tool answers by the key’s level (key-writes.ts).',
  'POST /a2a': A2A_TURN,
  'POST /a2a/agents/:id': A2A_TURN,
};

/**
 * The hand-written reads that save something, so a key needs Full autonomy.
 *
 * @internal Exported for testing.
 */
export const HELD_READS: Readonly<Record<string, string>> = {
  'GET /api/projects/lookup': 'It keeps the folder’s project and name.',
};

/** What a key below Full autonomy reads. */
const NEEDS_FULL =
  'A key needs Full autonomy to use this path. Its owner can set that in DorkOS: ' +
  'Settings → Login & security → Programs. The same action may work at a lower level through ' +
  '/mcp or POST /api/capabilities/{id}/invoke. A few actions are only for a signed-in person, ' +
  'whatever the key’s level.';

/** Whether the gate holds a request on a hand-written route. */
function isHeld(method: string, path: string): boolean {
  // Hono answers a `HEAD` with the `GET` route, which runs in full.
  const read = method === 'GET' || method === 'HEAD';
  const listed = Object.keys(read ? HELD_READS : OPEN_WRITES).some((door) =>
    doorMatches({ door }, read ? 'GET' : method, path)
  );
  return read ? listed : !listed;
}

/**
 * The rule for the key behind an HTTP request (`invokeKeyWritesOf`), or
 * `undefined` for a caller that is no key.
 *
 * @param facts - The request's facts.
 */
export function requestKeyWrites(facts: RequestFacts): Promise<KeyWrites | undefined> {
  return invokeKeyWritesOf({ identity: facts.agentIdentity, user: facts.user }, () =>
    isAtThisComputer(facts)
  );
}

/**
 * Why this caller may not use a route with no approval card, or `undefined`
 * when it may: only a program's key below Full autonomy is refused. The level
 * is read on every request.
 *
 * @param facts - The request's facts.
 */
async function keyBelowFull(facts: RequestFacts): Promise<{ detail: string } | undefined> {
  const rule = await requestKeyWrites(facts);
  return rule && !rule.runsUnasked() ? { detail: NEEDS_FULL } : undefined;
}

/** The gate, as middleware over every path. */
export const keyLevelGate: MiddlewareHandler<ApiEnv> = async (c, next) => {
  if (!isHeld(c.req.method, c.req.path)) return next();
  const refused = await keyBelowFull(honoRequestFacts(c));
  return refused ? problem(c, 'forbidden', refused) : next();
};
