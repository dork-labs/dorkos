/**
 * A program's key on a route written by hand (spec `send-to-an-agent` §7.3,
 * DOR-5325).
 *
 * A tool can ask a person first, so a key's level decides each one
 * (`key-writes.ts`). A hand-written route has no card to ask with, so there a
 * key that changes something needs Full autonomy. Reads pass.
 *
 * One gate, in the `/api` chain right after the reach gate
 * (`middleware/program-reach-gate.ts`), before any route runs. It judges a
 * program's key only. The person, a live agent, and a caller with no key pass
 * through, and so does the command line's saved key at this computer. A route's
 * own bars still run behind it.
 *
 * What it covers is {@link HELD_ROUTES}, less {@link OPEN_WRITES}. A route the
 * capability mount serves belongs in neither: it answers by `key-writes.ts`, so
 * no route has two answers. `__tests__/key-level-gate.test.ts` holds both lists
 * to that.
 *
 * @module lib/program-reach/key-level-gate
 */
import type { MiddlewareHandler } from 'hono';
import { problem } from '@dorkos/http-kit';
import type { ApiEnv } from '../../http/api-chain.js';
import { honoRequestFacts } from '../../http/request-facts.js';
import { isAtThisComputer } from '../../services/core/auth/gate-policy.js';
import { doorMatches } from './chat-doors.js';
import { invokeKeyWritesOf } from './key-writes.js';

/**
 * The routes the gate holds, written as `chat-doors.ts` writes a door. Under a
 * `/*` every write is held, a new one included.
 *
 * @internal Exported for testing.
 */
export const HELD_ROUTES: readonly string[] = [
  // A mini app's own routes: DorkOS can't know what one does.
  'ALL /api/ext/*',
  // An agent's setup, the words it runs on included.
  'PATCH /api/agents/current',
  'PATCH /api/mesh/agents/:id',
  // Opening a terminal, which is a shell on this computer.
  'POST /api/terminal',
];

/**
 * Writes under a held route that a key makes at any level, each with why.
 *
 * @internal Exported for testing.
 */
export const OPEN_WRITES: Readonly<Record<string, string>> = {};

/** What a key below Full autonomy reads. */
const NEEDS_FULL =
  'A key needs Full autonomy to make changes on this path. Its owner can set that in DorkOS: ' +
  'Settings → Login & security → Programs. The same action may work at a lower level through ' +
  '/mcp or POST /api/capabilities/{id}/invoke.';

/** Whether a request changes something on a route the gate holds. */
function isHeldWrite(method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD') return false;
  const matches = (door: string) => doorMatches({ door }, method, path);
  return HELD_ROUTES.some(matches) && !Object.keys(OPEN_WRITES).some(matches);
}

/** The gate, as chain middleware. */
export const keyLevelGate: MiddlewareHandler<ApiEnv> = async (c, next) => {
  if (!isHeldWrite(c.req.method, c.req.path)) return next();
  const facts = honoRequestFacts(c);
  const rule = await invokeKeyWritesOf({ identity: facts.agentIdentity, user: facts.user }, () =>
    isAtThisComputer(facts)
  );
  if (rule && !rule.runsUnasked()) return problem(c, 'forbidden', { detail: NEEDS_FULL });
  return next();
};
