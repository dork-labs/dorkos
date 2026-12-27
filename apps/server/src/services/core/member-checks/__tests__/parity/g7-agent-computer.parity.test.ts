/**
 * G7's hand routes on an agent computer (spec `member-checks` §5.3; the architect's ruling
 * on D). The whole file runs as one: the role is set in the environment before any server
 * module loads, so the real front door (`decideSessionGate`, which hands an agent computer's
 * requests to the agent gate) decides every request, with real agent tokens.
 * `POST /api/direct-chats` is sealed for every caller kind; the three reads served there
 * admit a live agent and no other caller kind; and for that caller today's answer, the
 * literal and `memberMay` agree, `memberMay` saying no since no member is handed on.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ParityCell } from './caller-matrix.js';
import type { ParityWorld } from './posture.js';

// Before any import that reads the environment: this process is an agent computer.
vi.stubEnv('DORKOS_SERVER_ROLE', 'agent-computer');
const { decideSessionGate: gate } = await import('../../../auth/session-gate.js');
const { resolveAgentToken } = await import('../../../../../middleware/agent-identity.js');
const identity = await import('../../../agent-identity/agent-identity-service.js');
const { PARITY_AGENT, PARITY_CELLS, requestFactsOf } = await import('./caller-matrix.js');
const answers = await import('./g7-answers.js');
const { askSite, g7Registry, routeMemberMay } = await import('./g7-sites.js');
const { closeParityWorld, enterPosture, openParityWorld } = await import('./posture.js');

/** The real gate, handed who holds an agent token as the request chain hands it. */
const decideSessionGate = (...[method, path, request, access]: Parameters<typeof gate>) =>
  gate(method, path, request, access, resolveAgentToken);

const { AGENT_COMPUTER_ADMITTED, AGENT_COMPUTER_READS, AGENT_COMPUTER_SEALED_WRITE } = answers;

/** The three reads an agent computer serves, as the router matches their paths. */
const SERVED_READS = [
  '/api/direct-chats/by-session/session-made-up',
  '/api/search',
  '/api/relay/messages/01ARZ3NDEKTSV4RRFFQ69G5FA1/status',
];
const { refuse, words } = AGENT_COMPUTER_SEALED_WRITE;

let world: ParityWorld;
let tokens: Record<'live' | 'revoked' | 'unresolved', string>;

beforeAll(async () => {
  world = openParityWorld();
  const identities = identity.initAgentIdentityService(createTestDb());
  const retired = { agentPath: '/made-up/agents/retired', displayName: 'Retired' };
  tokens = {
    live: await identities.mint({ ...PARITY_AGENT }),
    revoked: await identities.mint(retired),
    unresolved: 'made-up-token-that-names-nobody',
  };
  await identities.revoke(retired.agentPath);
});

afterAll(() => {
  identity.resetAgentIdentityService();
  closeParityWorld(world);
  vi.unstubAllEnvs();
});

/** The front door's decision for a cell's request, with a real token where it presents one. */
async function frontDoor(cell: ParityCell, method: string, path: string) {
  const facts = requestFactsOf(cell, method);
  const headers = { ...facts.headers };
  if (cell.credential.kind === 'agent') headers['x-dorkos-agent'] = tokens[cell.credential.token];
  return decideSessionGate(method, path, { ...facts, headers });
}

describe('an agent computer', () => {
  it.each(PARITY_CELLS)('POST /api/direct-chats is sealed: $id', async (cell) => {
    // Purpose: fails if any caller kind gets past the front door to open a Direct chat, or a
    // live agent is refused with other words than the hub-owned write.
    enterPosture(world, cell);
    expect(await frontDoor(cell, 'POST', '/api/direct-chats')).toEqual(
      AGENT_COMPUTER_ADMITTED.includes(cell.id)
        ? { allowed: false, refusal: { error: words, code: refuse } }
        : { allowed: false }
    );
  });

  it.each(
    SERVED_READS.flatMap((path) => PARITY_CELLS.map((cell) => ({ path, cell, id: cell.id })))
  )('GET $path admits only a live agent: $id', async ({ path, cell }) => {
    // Purpose: fails if the agent gate admits any caller kind but a live agent to a read
    // the agent computer serves, or stops admitting the live agent.
    enterPosture(world, cell);
    expect((await frontDoor(cell, 'GET', path)).allowed).toBe(
      AGENT_COMPUTER_ADMITTED.includes(cell.id)
    );
  });

  const ADMITTED = AGENT_COMPUTER_ADMITTED.flatMap((id) =>
    (Object.keys(AGENT_COMPUTER_READS) as (keyof typeof AGENT_COMPUTER_READS)[]).map((name) => ({
      id,
      name,
      cell: PARITY_CELLS.find((candidate) => candidate.id === id) as ParityCell,
    }))
  );

  it.each(ADMITTED)(
    '$id, $name: today, the literal and memberMay agree',
    async ({ cell, name }) => {
      // Purpose: fails if the live agent's answer on an agent computer changes, memberMay (no
      // member handed on) says anything but no, or the site's answer changes once it asks it.
      enterPosture(world, cell);
      const site = { registry: g7Registry(), read: () => expect.unreachable('read before 401') };
      expect(await askSite(name, cell, 'today', site)).toEqual(AGENT_COMPUTER_READS[name]);
      expect(await askSite(name, cell, 'member', site)).toEqual(AGENT_COMPUTER_READS[name]);
      expect(routeMemberMay(cell, 'GET', name)).toBe(false);
    }
  );
});
