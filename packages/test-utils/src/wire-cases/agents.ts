/**
 * The agents' facts' cases (spec `space-computer-contract` §5.5 and §9, step
 * W11): a put answered with the computer's folders and stored on the
 * placement, applied once across a drop (D11), a new version only for new
 * facts, a put for a placed agent a status leaves out and never a remove for
 * one, a remove for an agent the computer holds and this home did not place
 * there, the folders forgotten before a remove is sent, and nothing sent to a
 * computer that did not agree the facts, for a put too large, or for an agent
 * with no minted id.
 *
 * The home's manifests carry fields that must never cross (permissions, an
 * account, MCP servers): every put the computer receives is checked for them.
 *
 * @module test-utils/wire-cases/agents
 */
import { expect } from 'vitest';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import type { AgentsSyncFactsPut, AgentsSyncRequest } from '@dorkos/shared/wire/agents';
import type { AgentComputerFeature } from '@dorkos/shared/wire/features';
import { WIRE_COMPUTER_ID } from '../wire-fakes.js';
import type { WireCase, WireEnds, WireStart } from '../wire-conformance.js';

const A = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const B = '01KJXYKJYW4N8QGQ5W4GB6YB02';

/** The home reports runs and syncs facts. */
const HOME: readonly AgentComputerFeature[] = [
  'computer.status',
  'computer.status.runs',
  'call.cancel',
  'agents.sync',
  'agents.sync.facts',
];

/** A home with agent A placed on the case's computer, both ends speaking the facts. */
const SYNCING: WireStart = {
  computer: [...SESSION_RELAY_FEATURES],
  home: HOME,
  agents: { facts: { [A]: { name: 'scout', soul: 'Kind.' } }, placed: [A] },
};

/** The agents view of ends that have agents. */
const agentsOf = (ends: WireEnds) => {
  if (!ends.agents) throw new Error('The case started no agents');
  return ends.agents;
};

/** Every put the computer received, with its never-fields checked absent. */
const putsOf = (ends: WireEnds): AgentsSyncFactsPut[] => {
  const puts = agentsOf(ends).copies.received.filter(
    (one): one is AgentsSyncFactsPut => !('remove' in one)
  );
  for (const put of puts) {
    expect(Object.keys(put.manifest)).not.toContain('permissions');
    expect(Object.keys(put.manifest)).not.toContain('account');
    expect(Object.keys(put.manifest)).not.toContain('mcpServers');
  }
  return puts;
};

/** A put for B, as a home that placed it there would send. */
const putB = (version: number, name = 'other'): AgentsSyncFactsPut => ({
  op: 'agents.sync',
  agentId: B,
  factsVersion: version,
  authorId: null,
  manifest: { id: B, name, runtime: 'claude-code' },
  files: [],
  packages: [],
});

/** Send one request past the home's sync and let it answer. */
async function sent(ends: WireEnds, request: AgentsSyncRequest) {
  const answer = agentsOf(ends).send(request);
  await ends.settle();
  return answer;
}

export const AGENT_CASES: readonly WireCase[] = [
  {
    name: 'W11: a put is answered with the computer’s folders, stored on the placement, and the next status names its version',
    run: async (runner) => {
      const ends = await runner.start(SYNCING);
      await ends.settle();
      const agents = agentsOf(ends);
      const placed = agents.placement(A);
      expect(placed?.factsVersion).toBe(1);
      expect(placed?.homePath).toMatch(
        new RegExp(`agent-computer[\\\\/]agents[\\\\/]${A}[\\\\/]home$`)
      );
      expect(agents.claim(A)).toBe(A);
      expect(putsOf(ends)).toEqual([
        expect.objectContaining({
          agentId: A,
          factsVersion: 1,
          manifest: { id: A, name: 'scout', runtime: 'claude-code' },
          files: [{ name: 'SOUL.md', text: 'Kind.' }],
        }),
      ]);
      await ends.redial();
      await ends.settle();
      expect(ends.home.state.reportedFacts(WIRE_COMPUTER_ID)).toEqual([{ agentId: A, version: 1 }]);
      // Named at the version sent, with its folders stored: nothing goes again.
      expect(agents.copies.received).toHaveLength(1);
      expect(agents.pathWrites(A)).toBe(1);
      expect(agents.copies.copies.writes(A)).toBe(1);
    },
  },
  {
    name: 'D11 (sync): a put dropped before or after it lands is sent again at the same version; the computer writes once and the home stores once',
    run: async (runner) => {
      const facts = { [A]: { name: 'scout' }, [B]: { name: 'other' } };
      const ends = await runner.start({ ...SYNCING, agents: { facts, placed: [] } });
      await ends.settle();
      const agents = agentsOf(ends);
      // Lost on the way: the computer never saw it.
      agents.place(A);
      const lost = agents.sync(A);
      ends.drop();
      expect((await lost).kind).toBe('failed');
      expect(agents.placement(A)).toMatchObject({ factsVersion: 1, homePath: null });
      await ends.redial();
      await ends.settle();
      expect(agents.copies.copies.writes(A)).toBe(1);
      expect(agents.pathWrites(A)).toBe(1);
      // Landed, and its answer lost.
      agents.place(B);
      agents.copies.hold(true);
      const landed = agents.sync(B);
      await ends.settle();
      expect(agents.copies.copies.writes(B)).toBe(1);
      ends.drop();
      expect((await landed).kind).toBe('failed');
      agents.copies.hold(false);
      await ends.redial();
      await ends.settle();
      const versions = (agentId: string) =>
        putsOf(ends)
          .filter((put) => put.agentId === agentId)
          .map((put) => put.factsVersion);
      expect(versions(A)).toEqual([1]);
      expect(versions(B)).toEqual([1, 1]);
      expect(agents.copies.copies.writes(B)).toBe(1);
      expect(agents.pathWrites(B)).toBe(1);
      expect(agents.placement(B)?.homePath).not.toBeNull();
      expect(agents.claim(B)).toBe(B);
    },
  },
  {
    name: 'W11: a home restart keeps its placements and sends each placed agent once more, at a new version',
    run: async (runner) => {
      const ends = await runner.start(SYNCING);
      await ends.settle();
      await ends.restart('home', HOME);
      await ends.settle();
      const agents = agentsOf(ends);
      expect(putsOf(ends).map((put) => put.factsVersion)).toEqual([1, 2]);
      expect(agents.placement(A)?.factsVersion).toBe(2);
      expect(agents.copies.version(A)).toBe(2);
      expect(agents.claim(A)).toBe(A);
    },
  },
  {
    name: 'W11: a put at the version a computer holds writes nothing, and an older one is ignored',
    run: async (runner) => {
      const ends = await runner.start(SYNCING);
      await ends.settle();
      const agents = agentsOf(ends);
      const first = await sent(ends, putB(5));
      expect(first.ok).toBe(true);
      expect(agents.copies.copies.writes(B)).toBe(1);
      expect(await sent(ends, putB(5, 'changed'))).toEqual(first);
      expect(await sent(ends, putB(3, 'older'))).toEqual(first);
      expect(agents.copies.copies.writes(B)).toBe(1);
      expect(agents.copies.version(B)).toBe(5);
    },
  },
  {
    name: 'W11: new facts go at a new version; the same facts never do',
    run: async (runner) => {
      const ends = await runner.start(SYNCING);
      await ends.settle();
      const agents = agentsOf(ends);
      agents.changed(A);
      await ends.settle();
      expect(putsOf(ends).map((put) => put.factsVersion)).toEqual([1]);
      agents.change(A, { name: 'scout', soul: 'Kinder.' });
      agents.changed(A);
      await ends.settle();
      const puts = putsOf(ends);
      expect(puts.map((put) => put.factsVersion)).toEqual([1, 2]);
      expect(puts[1]?.files).toEqual([{ name: 'SOUL.md', text: 'Kinder.' }]);
      expect(agents.placement(A)?.factsVersion).toBe(2);
      expect(agents.copies.version(A)).toBe(2);
    },
  },
  {
    name: 'W11: a placed agent a status leaves out is sent again, and an absence removes nothing',
    run: async (runner) => {
      const ends = await runner.start(SYNCING);
      await ends.settle();
      const agents = agentsOf(ends);
      const before = agents.placement(A);
      // A new process on a new disk: its status names no agent.
      await ends.restart('computer', SYNCING.computer);
      await ends.settle();
      expect(putsOf(ends).map((put) => put.factsVersion)).toEqual([before?.factsVersion]);
      expect(agents.copies.received.some((one) => 'remove' in one)).toBe(false);
      expect(agents.copies.version(A)).toBe(1);
      expect(agents.claim(A)).toBe(A);
    },
  },
  {
    name: 'W11: a status naming an agent this home did not place there is answered with a remove',
    run: async (runner) => {
      const ends = await runner.start(SYNCING);
      await ends.settle();
      const agents = agentsOf(ends);
      await sent(ends, putB(1));
      expect(agents.copies.version(B)).toBe(1);
      await ends.redial();
      await ends.settle();
      expect(agents.copies.received.at(-1)).toEqual({
        op: 'agents.sync',
        agentId: B,
        remove: true,
      });
      expect(agents.copies.version(B)).toBeNull();
      expect(agents.copies.version(A)).toBe(1);
      expect(agents.claim(B)).toBeNull();
    },
  },
  {
    name: 'W11: a remove forgets the folders before it is sent, so no run counts as the agent’s while it is on its way',
    run: async (runner) => {
      const ends = await runner.start(SYNCING);
      await ends.settle();
      const agents = agentsOf(ends);
      expect(agents.claim(A)).toBe(A);
      agents.copies.hold(true);
      const removing = agents.remove(A);
      expect(agents.placement(A)?.homePath).toBeNull();
      expect(agents.claim(A)).toBeNull();
      await ends.settle();
      expect(agents.copies.received.at(-1)).toEqual({
        op: 'agents.sync',
        agentId: A,
        remove: true,
      });
      expect(agents.claim(A)).toBeNull();
      agents.copies.hold(false);
      await ends.settle();
      expect(await removing).toEqual({ kind: 'removed' });
      expect(agents.copies.version(A)).toBeNull();
      // A later status sends it nothing again.
      await ends.redial();
      await ends.settle();
      expect(putsOf(ends)).toHaveLength(1);
    },
  },
  {
    name: 'W11: a home that did not agree the facts sends nothing, and the connection stays',
    run: async (runner) => {
      const home = HOME.filter((feature) => feature !== 'agents.sync.facts');
      const ends = await runner.start({ ...SYNCING, home });
      await ends.settle();
      const agents = agentsOf(ends);
      expect(ends.home.agreed()).toContain('agents.sync');
      expect(await agents.sync(A)).toEqual({ kind: 'skipped', reason: 'computer_not_ready' });
      expect(agents.copies.received).toEqual([]);
      expect(ends.home.connected() && ends.computer.connected()).toBe(true);
    },
  },
  {
    name: 'W11: a computer from before the facts is sent nothing and keeps its connection',
    run: async (runner) => {
      const ends = await runner.start({
        ...SYNCING,
        agents: { ...SYNCING.agents!, computerKeeps: false },
      });
      await ends.settle();
      const agents = agentsOf(ends);
      expect(ends.home.agreed()).not.toContain('agents.sync');
      expect(await agents.sync(A)).toEqual({ kind: 'skipped', reason: 'computer_not_ready' });
      expect(agents.placement(A)?.factsVersion).toBe(0);
      expect(ends.home.connected() && ends.computer.connected()).toBe(true);
    },
  },
  {
    name: 'W11: a put past its caps is refused on the home before anything is recorded or sent',
    run: async (runner) => {
      const ends = await runner.start(SYNCING);
      await ends.settle();
      const agents = agentsOf(ends);
      agents.change(A, { name: 'scout', soul: 'x'.repeat(70_000) });
      expect(await agents.sync(A)).toEqual({ kind: 'skipped', reason: 'too_large' });
      expect(agents.placement(A)?.factsVersion).toBe(1);
      expect(agents.copies.received).toHaveLength(1);
      expect(ends.home.connected() && ends.computer.connected()).toBe(true);
    },
  },
  {
    name: 'W11: an agent with no minted id is never sent',
    run: async (runner) => {
      const ends = await runner.start({
        ...SYNCING,
        agents: { facts: { scout: { name: 'scout' } }, placed: ['scout'] },
      });
      await ends.settle();
      const agents = agentsOf(ends);
      expect(await agents.sync('scout')).toEqual({
        kind: 'skipped',
        reason: 'agent_id_not_minted',
      });
      expect(agents.copies.received).toEqual([]);
      expect(ends.home.connected() && ends.computer.connected()).toBe(true);
    },
  },
];
