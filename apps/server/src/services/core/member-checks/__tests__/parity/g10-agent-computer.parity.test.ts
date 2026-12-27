/**
 * G10's sites on an agent computer (spec `member-checks` §9.1; the architect's G10 ruling). The
 * whole file runs as one: the role is set before any server module loads, so the real front door
 * (`decideSessionGate`, which hands an agent computer's requests to the agent gate) decides each
 * request, with real agent tokens. Every router is mounted there; the front door admits a live
 * agent to the three reads and no caller to anything else. Each site, asked for every cell as if
 * reached, refuses at its place half: no signed-in account is allowed anywhere, so an identity
 * test that answers false there changes no answer.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ParityCell } from './caller-matrix.js';
import type { ParityWorld } from './posture.js';
import type { G10Routes } from './g10-sites.js';

// Before any import that reads the environment: this process is an agent computer.
vi.stubEnv('DORKOS_SERVER_ROLE', 'agent-computer');
const { decideSessionGate: gate } = await import('../../../auth/session-gate.js');
const { resolveAgentToken } = await import('../../../../../middleware/agent-identity.js');
const identity = await import('../../../agent-identity/agent-identity-service.js');
const matrix = await import('./caller-matrix.js');
const answers = await import('./g10-answers.js');
const { askG10, g10Routes } = await import('./g10-sites.js');
const { closeParityWorld, enterPosture, openParityWorld } = await import('./posture.js');

/** The real gate, handed who holds an agent token as the request chain hands it. */
const decideSessionGate = (...[method, path, request, access]: Parameters<typeof gate>) =>
  gate(method, path, request, access, resolveAgentToken);

const { AGENT_COMPUTER_ANSWERS, AGENT_COMPUTER_HUB_OWNED, AGENT_COMPUTER_SERVED_READS } = answers;

const CELLS = [...matrix.PARITY_CELLS, ...matrix.G10_EXTRA_CELLS];
const LIVE_AGENTS: readonly string[] = ['agent-clean', 'agent-marked'];

let world: ParityWorld;
let routes: G10Routes;
let tokens: Record<'live' | 'revoked' | 'unresolved', string>;

beforeAll(async () => {
  world = openParityWorld();
  routes = g10Routes();
  const identities = identity.initAgentIdentityService(createTestDb());
  const retired = { agentPath: '/made-up/agents/retired', displayName: 'Retired' };
  tokens = {
    live: await identities.mint({ ...matrix.PARITY_AGENT }),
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

/** The front door's answer for a cell's request, with a real token where it presents one. */
async function frontDoor(cell: ParityCell, method: string, url: string) {
  const facts = matrix.requestFactsOf(cell, method);
  const headers = { ...facts.headers };
  if (cell.credential.kind === 'agent') headers['x-dorkos-agent'] = tokens[cell.credential.token];
  const decision = await decideSessionGate(method, url.split('?')[0]!, { ...facts, headers });
  if (decision.allowed) return 'admitted';
  return decision.refusal ? { refuse: decision.refusal.code, words: decision.refusal.error } : 401;
}

const ROWS = answers.G10_SITE_NAMES.flatMap((site) =>
  CELLS.map((cell) => ({ site, cell, id: cell.id }))
);

describe('an agent computer', () => {
  it.each(ROWS)('the front door, $site: $id', async ({ site, cell }) => {
    // Purpose: fails if the front door admits any caller but a live agent, admits a live agent
    // to a write here, or stops admitting it to the three reads.
    enterPosture(world, cell);
    const { method, url } = routes.requests[site];
    const live = LIVE_AGENTS.includes(cell.id);
    const served = AGENT_COMPUTER_SERVED_READS.includes(site);
    expect(await frontDoor(cell, method, url)).toEqual(
      !live ? 401 : served ? 'admitted' : AGENT_COMPUTER_HUB_OWNED
    );
  });

  it.each(ROWS)('if reached, $site: $id', async ({ site, cell }) => {
    // Purpose: fails if any caller, the admitted live agent included, gets past a site's place
    // half on an agent computer, or is refused with other words.
    expect(await askG10(site, cell, world, routes)).toEqual(AGENT_COMPUTER_ANSWERS[site]);
  });
});
