/**
 * G7's hand routes on an agent computer (spec `member-checks` §5.3; the architect's ruling
 * on D). The whole file runs as an agent computer: the role is set in the environment before
 * any server module loads, so the real front door (`decideSessionGate`, which hands an
 * agent computer's requests to the agent gate) decides every request, with real agent tokens.
 *
 * - `POST /api/direct-chats` is sealed: the gate refuses every caller kind, and the one that
 *   gets past the token check (a live agent) is refused as a write only the hub makes.
 * - The three reads served there admit a live agent and no other caller kind of the matrix.
 * - For that one caller, today's answer, the literal and `memberMay` agree: `memberMay`
 *   says no to each, since the member gate does not run there and hands on no member.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ParityCell } from './caller-matrix.js';
import type { ParityWorld } from './posture.js';

// Before any import that reads the environment: this process is an agent computer.
vi.stubEnv('DORKOS_SERVER_ROLE', 'agent-computer');
const { decideSessionGate } = await import('../../../auth/session-gate.js');
const { agentComputerRouteRefusal } = await import('../../../agent-computer/agent-writes.js');
const { memberGateRuns } = await import('../../../agent-computer/hub-owned.js');
const { initAgentIdentityService, resetAgentIdentityService } =
  await import('../../../agent-identity/agent-identity-service.js');
const { PARITY_AGENT, PARITY_CELLS, requestFactsOf } = await import('./caller-matrix.js');
const answers = await import('./g7-answers.js');
const sites = await import('./g7-sites.js');
const { closeParityWorld, enterPosture, openParityWorld } = await import('./posture.js');

const { AGENT_COMPUTER_ADMITTED, AGENT_COMPUTER_READS, AGENT_COMPUTER_SEALED_WRITE } = answers;

/** The three reads an agent computer serves, as the router matches their paths. */
const SERVED_READS = [
  '/api/direct-chats/by-session/session-made-up',
  '/api/search',
  '/api/relay/messages/01ARZ3NDEKTSV4RRFFQ69G5FA1/status',
] as const;

let world: ParityWorld;
let tokens: Record<'live' | 'revoked' | 'unresolved', string>;

beforeAll(async () => {
  world = openParityWorld();
  const identities = initAgentIdentityService(createTestDb());
  const live = await identities.mint({ ...PARITY_AGENT });
  const retired = { agentPath: '/made-up/agents/retired', displayName: 'Retired' };
  const revoked = await identities.mint(retired);
  await identities.revoke(retired.agentPath);
  tokens = { live, revoked, unresolved: 'made-up-token-that-names-nobody' };
});

afterAll(() => {
  resetAgentIdentityService();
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
  it('is one: the member gate does not run', () => {
    // Purpose: fails if the file did not run as an agent computer, so every row below would
    // describe a person's computer instead.
    expect(memberGateRuns()).toBe(false);
  });

  it.each(PARITY_CELLS)('POST /api/direct-chats is sealed: $id', async (cell) => {
    // Purpose: fails if any caller kind gets past the agent computer's front door to open
    // a Direct chat, or a live agent is refused with other words than the hub-owned write.
    enterPosture(world, cell);
    const { refuse, words } = AGENT_COMPUTER_SEALED_WRITE;
    expect(await frontDoor(cell, 'POST', '/api/direct-chats')).toEqual(
      AGENT_COMPUTER_ADMITTED.includes(cell.id)
        ? { allowed: false, refusal: { error: words, code: refuse } }
        : { allowed: false }
    );
  });

  it('the route refusal behind the gate names POST /api/direct-chats', () => {
    // Purpose: fails if the agent computer's write list ever lets POST /api/direct-chats through.
    const { refuse, words } = AGENT_COMPUTER_SEALED_WRITE;
    expect(agentComputerRouteRefusal('POST', '/api/direct-chats')).toEqual({
      error: words,
      code: refuse,
    });
  });

  describe.each(SERVED_READS)('GET %s', (path) => {
    it.each(PARITY_CELLS)('admits only a live agent: $id', async (cell) => {
      // Purpose: fails if the agent gate admits any caller kind but a live agent to a read
      // the agent computer serves, or stops admitting the live agent.
      enterPosture(world, cell);
      const decision = await frontDoor(cell, 'GET', path);
      expect(decision.allowed).toBe(AGENT_COMPUTER_ADMITTED.includes(cell.id));
    });
  });

  describe.each(AGENT_COMPUTER_ADMITTED)('the admitted caller, %s', (id) => {
    const cell = PARITY_CELLS.find((candidate) => candidate.id === id) as ParityCell;
    const neverRead = () => {
      throw new Error('The receipt store is read before the 401.');
    };
    const ROWS = [
      {
        name: 'direct_chats.read',
        today: () => sites.directChatToday(cell, 'direct_chats.read'),
        member: () => sites.directChatMember(cell, 'direct_chats.read'),
      },
      {
        name: 'search.all_sessions',
        today: () => sites.searchScopeToday(cell),
        member: () => sites.searchScopeMember(cell),
      },
      {
        name: 'rooms.see_error_detail',
        today: () => sites.searchWordingToday(cell),
        member: () => sites.searchWordingMember(cell),
      },
      {
        name: 'relay.see_all_receipts',
        today: () => sites.receiptsToday(cell, neverRead),
        member: () => sites.receiptsMember(cell, neverRead),
      },
    ] as const;

    it.each(ROWS)('$name: today, the literal and memberMay agree', (row) => {
      // Purpose: fails if the live agent's answer on an agent computer changes, or memberMay
      // (with no member handed on) says anything but no, or the site's answer would change
      // once it asks memberMay.
      enterPosture(world, cell);
      expect(row.today()).toEqual(AGENT_COMPUTER_READS[row.name]);
      expect(row.member()).toEqual(AGENT_COMPUTER_READS[row.name]);
      expect(sites.routeMemberMay(cell, 'GET', row.name)).toBe(false);
    });
  });
});
