/**
 * G8a's sites on an agent computer (spec `member-checks` §5.3, V12, V27), the role set before any
 * server module loads: the real front door admits only a live agent to the room list, and for it
 * both doors answer as the Mac's literal while `memberMay` says no (no gate, no member there).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ParityWorld } from './posture.js';

vi.stubEnv('DORKOS_SERVER_ROLE', 'agent-computer');
const { decideSessionGate: gate } = await import('../../../auth/session-gate.js');
const { resolveAgentToken } = await import('../../../../../middleware/agent-identity.js');
const identity = await import('../../../agent-identity/agent-identity-service.js');
const { PARITY_AGENT, PARITY_CELLS, requestFactsOf } = await import('./caller-matrix.js');
const { G8A_ANSWERS } = await import('./g8a-answers.js');
const { memberG8a, todayG8a } = await import('./g8a-sites.js');
const { closeParityWorld, enterPosture, openParityWorld } = await import('./posture.js');

/** The real gate, handed who holds an agent token as the request chain hands it. */
const decideSessionGate = (...[method, path, request, access]: Parameters<typeof gate>) =>
  gate(method, path, request, access, resolveAgentToken);

const LIVE = PARITY_CELLS.filter((cell) => ['agent-clean', 'agent-marked'].includes(cell.id));
let world: ParityWorld;
let token: string;
beforeAll(async () => {
  world = openParityWorld();
  token = await identity.initAgentIdentityService(createTestDb()).mint({ ...PARITY_AGENT });
});
afterAll(() => {
  identity.resetAgentIdentityService();
  closeParityWorld(world);
  vi.unstubAllEnvs();
});

describe('an agent computer', () => {
  it.each(PARITY_CELLS)('GET /api/rooms admits only a live agent: $id', async (cell) => {
    // Purpose: fails if the front door admits any caller but a live agent to the room list.
    enterPosture(world, cell);
    const facts = requestFactsOf(cell, 'GET');
    const live = LIVE.includes(cell);
    const headers = { ...facts.headers, ...(live && { 'x-dorkos-agent': token }) };
    expect((await decideSessionGate('GET', '/api/rooms', { ...facts, headers })).allowed).toBe(
      live
    );
  });

  const ADMITTED = LIVE.flatMap((cell) =>
    (['route', 'capability'] as const).map((door, at) => ({ cell, door, at, id: cell.id }))
  );
  it.each(ADMITTED)('$id, $door: today as the literal, and memberMay no', ({ cell, door, at }) => {
    // Purpose: fails if the admitted agent's answers change, or memberMay grants it every room.
    expect(todayG8a(world, cell, door)).toEqual(G8A_ANSWERS[cell.id][at]);
    expect(memberG8a(world, cell, door)).toBe(false);
  });
});
