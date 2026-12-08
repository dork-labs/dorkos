/**
 * The launch facts' cases (spec `space-computer-contract` §5.5, step W11 PR2):
 * with `agents.sync.launch` agreed, a put's answer says which runtime would run
 * the agent on the computer, and the home keeps it with its age; without it no
 * such field crosses and the home says `unsupported`; an away computer is
 * `away`; no answer since the home started is `unreported`; and a new boot or a
 * change to the runtimes a status names sends the same put again, at the same
 * version, which the computer answers without writing its copy again.
 *
 * The case's agent names `codex`; its computer runs only Claude Code, its
 * default, until a case adds Codex.
 *
 * @module test-utils/wire-cases/launch
 */
import { expect } from 'vitest';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import type { AgentsSyncFactsPut } from '@dorkos/shared/wire/agents';
import type { AgentComputerFeature } from '@dorkos/shared/wire/features';
import { WIRE_COMPUTER_ID } from '../wire-fakes.js';
import type { WireCase, WireEnds, WireStart } from '../wire-conformance.js';

const A = '01KJXYKJYW4N8QGQ5W4GB6YA01';

/** The home reports runs, syncs facts, and keeps the launch facts. */
const HOME: readonly AgentComputerFeature[] = [
  'computer.status',
  'computer.status.runs',
  'call.cancel',
  'agents.sync',
  'agents.sync.facts',
  'agents.sync.launch',
];

/** Agent A, which names Codex, placed on a computer that runs only Claude Code. */
const LAUNCHING: WireStart = {
  computer: [...SESSION_RELAY_FEATURES],
  home: HOME,
  agents: {
    facts: { [A]: { name: 'scout', runtime: 'codex' } },
    placed: [A],
    runtimes: { registered: ['claude-code'], defaultType: 'claude-code' },
    sameDisk: true,
  },
};

/** The agents view of ends that have agents. */
const agentsOf = (ends: WireEnds) => {
  if (!ends.agents) throw new Error('The case started no agents');
  return ends.agents;
};

/** The versions of every put the current computer process received. */
const putVersions = (ends: WireEnds) =>
  agentsOf(ends)
    .copies.received.filter((one): one is AgentsSyncFactsPut => !('remove' in one))
    .map((put) => put.factsVersion);

/** The body of every answer the current computer process sent, as it sent it. */
const answerBodies = (ends: WireEnds) =>
  agentsOf(ends).copies.answers.flatMap((frame) =>
    frame.type === 'result' ? [frame.body as Record<string, unknown>] : []
  );

export const LAUNCH_CASES: readonly WireCase[] = [
  {
    name: 'W11 PR2: with agents.sync.launch agreed the answer names the runtime that would run the agent, and the home keeps it with its age',
    run: async (runner) => {
      let now = 1_000;
      const ends = await runner.start({ ...LAUNCHING, now: () => now });
      await ends.settle();
      const agents = agentsOf(ends);
      expect(ends.home.agreed()).toContain('agents.sync.launch');
      // The agent names Codex, which is not here: the computer's default would run it.
      expect(answerBodies(ends)).toEqual([
        expect.objectContaining({ agentId: A, launch: { runtime: 'claude-code' } }),
      ]);
      expect(agents.launch(A)).toEqual({ known: true, runtime: 'claude-code', ageMs: 0 });
      now += 5_000;
      expect(agents.launch(A)).toEqual({ known: true, runtime: 'claude-code', ageMs: 5_000 });
      // The same boot and runtimes: a later status sends nothing again.
      await ends.redial();
      await ends.settle();
      expect(putVersions(ends)).toEqual([1]);
      expect(agents.launch(A)).toEqual({ known: true, runtime: 'claude-code', ageMs: 5_000 });
    },
  },
  {
    name: 'W11 PR2: without agents.sync.launch agreed no launch field crosses, and the home says unsupported',
    run: async (runner) => {
      // The home does not name it.
      const home = HOME.filter((feature) => feature !== 'agents.sync.launch');
      const ends = await runner.start({ ...LAUNCHING, home });
      await ends.settle();
      const agents = agentsOf(ends);
      expect(ends.home.agreed()).not.toContain('agents.sync.launch');
      expect(agents.placement(A)?.homePath).not.toBeNull();
      expect(answerBodies(ends)).toHaveLength(1);
      expect(answerBodies(ends)[0]).not.toHaveProperty('launch');
      expect(agents.launch(A)).toEqual({ known: false, why: 'unsupported' });
      // A computer that does not name it, knowing no runtimes.
      const { runtimes: _runtimes, ...knowsNone } = LAUNCHING.agents!;
      const older = await runner.start({ ...LAUNCHING, agents: knowsNone });
      await older.settle();
      expect(older.home.agreed()).toEqual(expect.arrayContaining(['agents.sync.facts']));
      expect(older.home.agreed()).not.toContain('agents.sync.launch');
      expect(answerBodies(older)[0]).not.toHaveProperty('launch');
      expect(agentsOf(older).launch(A)).toEqual({ known: false, why: 'unsupported' });
    },
  },
  {
    name: 'W11 PR2: a computer that is away gives away, never its last answer',
    run: async (runner) => {
      const ends = await runner.start(LAUNCHING);
      await ends.settle();
      const agents = agentsOf(ends);
      expect(agents.launch(A)).toMatchObject({ known: true });
      ends.drop();
      expect(agents.launch(A)).toEqual({ known: false, why: 'away' });
    },
  },
  {
    name: 'W11 PR2: with no answer since the agent was placed, or since the home started, it is unreported',
    run: async (runner) => {
      const ends = await runner.start({
        ...LAUNCHING,
        agents: { ...LAUNCHING.agents!, placed: [] },
      });
      await ends.settle();
      const agents = agentsOf(ends);
      agents.place(A);
      expect(agents.launch(A)).toEqual({ known: false, why: 'unreported' });
      const synced = agents.sync(A);
      await ends.settle();
      expect(await synced).toMatchObject({ kind: 'synced' });
      expect(agents.launch(A)).toMatchObject({ known: true, runtime: 'claude-code' });
      // A new home process knows nothing until the computer answers it.
      agents.copies.hold(true);
      await ends.restart('home', HOME);
      await ends.settle();
      const restarted = agentsOf(ends);
      expect(restarted.launch(A)).toEqual({ known: false, why: 'unreported' });
      restarted.copies.hold(false);
      await ends.settle();
      expect(restarted.launch(A)).toMatchObject({ known: true, runtime: 'claude-code' });
    },
  },
  {
    name: 'W11 PR2: an answer counts only for the facts version it answered: a move away and back, or new facts, is unreported until the next answer',
    run: async (runner) => {
      const ends = await runner.start(LAUNCHING);
      await ends.settle();
      const agents = agentsOf(ends);
      expect(agents.launch(A)).toMatchObject({ known: true, runtime: 'claude-code' });
      // Moved to another computer and back: the version rose twice, nothing answered since.
      agents.placeElsewhere(A);
      agents.place(A);
      expect(agents.launch(A)).toEqual({ known: false, why: 'unreported' });
      const back = agents.sync(A);
      await ends.settle();
      expect(await back).toMatchObject({ kind: 'synced' });
      expect(agents.launch(A)).toMatchObject({ known: true, runtime: 'claude-code' });
      // New facts go at a new version; until that put is answered, nothing is known.
      agents.copies.hold(true);
      agents.change(A, { name: 'scout', runtime: 'codex', soul: 'New.' });
      agents.changed(A);
      await ends.settle();
      expect(agents.launch(A)).toEqual({ known: false, why: 'unreported' });
      agents.copies.hold(false);
      await ends.settle();
      expect(agents.launch(A)).toMatchObject({ known: true, runtime: 'claude-code' });
    },
  },
  {
    name: 'W11 PR2: a new boot sends the same put again at the same version; the computer writes nothing and the facts are new',
    run: async (runner) => {
      let now = 1_000;
      const ends = await runner.start({ ...LAUNCHING, now: () => now });
      await ends.settle();
      const agents = agentsOf(ends);
      expect(agents.copies.copies.writes(A)).toBe(1);
      now += 7_000;
      // A new process on the same disk: its status names the version it holds.
      await ends.restart('computer', LAUNCHING.computer);
      await ends.settle();
      expect(ends.home.state.reportedFacts(WIRE_COMPUTER_ID)).toEqual([{ agentId: A, version: 1 }]);
      expect(putVersions(ends)).toEqual([1]);
      expect(agents.copies.copies.writes(A)).toBe(1);
      expect(agents.placement(A)?.factsVersion).toBe(1);
      expect(agents.launch(A)).toEqual({ known: true, runtime: 'claude-code', ageMs: 0 });
    },
  },
  {
    name: 'W11 PR2: a change to the runtimes a status names sends the same put again; the computer writes nothing and the facts are new',
    run: async (runner) => {
      const ends = await runner.start(LAUNCHING);
      await ends.settle();
      const agents = agentsOf(ends);
      expect(agents.launch(A)).toMatchObject({ known: true, runtime: 'claude-code' });
      // Codex is installed; the home learns of it from the next status.
      agents.copies.copies.setRuntimes(['claude-code', 'codex']);
      expect(agents.launch(A)).toMatchObject({ known: true, runtime: 'claude-code' });
      await ends.redial();
      await ends.settle();
      expect(putVersions(ends)).toEqual([1, 1]);
      expect(agents.copies.copies.writes(A)).toBe(1);
      expect(agents.launch(A)).toMatchObject({ known: true, runtime: 'codex' });
    },
  },
];
