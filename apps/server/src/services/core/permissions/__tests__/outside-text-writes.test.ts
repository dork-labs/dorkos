/**
 * The "Outside text" setting (spec `fewer-asks` §7.1, §7.3): everyone's stop and one agent's, the
 * stop an agent's reads follow, one history line with an Undo and one audit row per change, and
 * the rules that keep an agent the owner didn't make, or a file an agent edited, from loosening it.
 *
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentPermissions, OutsideTextStop } from '@dorkos/shared/permissions';
import {
  outsideTextStopAt,
  readAgentOutsideText,
  readOutsideTextOverview,
  setAgentOutsideText,
  setEveryoneOutsideText,
  setOutsideTextWrites,
  type OutsideTextDeps,
} from '../outside-text-writes.js';
import { personWriter } from '../permission-history.js';
import { PersonSetPermissions } from '../person-set-permissions.js';
import { chose } from '../person-set/person-set-write.js';
import { createPermissionWorld } from './permission-fixtures.js';

const LOCAL = personWriter('local-trust');

let root: string;
beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'outside-text-')));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** An agent home on disk, with a manifest holding `permissions` when given. */
function home(name: string, manifest?: Record<string, unknown>): string {
  const dir = path.join(root, name);
  mkdirSync(path.join(dir, '.dork'), { recursive: true });
  if (manifest) writeFileSync(path.join(dir, '.dork', 'agent.json'), JSON.stringify(manifest));
  return dir;
}

/** An in-memory install: everyone's stop, agents, their files, the person-set floor. */
function install(
  options: {
    everyone?: OutsideTextStop;
    agents?: (ReturnType<OutsideTextDeps['agents']>[number] & { ownerMade: boolean })[];
  } = {}
) {
  const world = createPermissionWorld({ preset: 'trusted' });
  const state = {
    everyone: options.everyone as unknown,
    agents: options.agents ?? [],
    files: new Map<string, AgentPermissions | undefined>(),
    personSet: new PersonSetPermissions({
      file: path.join(root, `person-set-${Math.random()}.json`),
      logger: { warn: () => {} },
      defaults: () => {
        throw new Error('no write here is held to the defaults');
      },
    }),
    audits: [] as { action: string; summary: string }[],
  };
  state.personSet.seed(new Map());
  setOutsideTextWrites({
    readEveryone: () => state.everyone,
    writeEveryone: (stop) => {
      state.everyone = stop;
    },
    agents: () => state.agents,
    personSet: (agentId) => state.personSet.get(agentId),
    readStored: async (agentPath) => state.files.get(agentPath),
    writeAgent: async (agentId, next, write) => {
      const agent = state.agents.find((a) => a.id === agentId)!;
      state.files.set(agent.projectPath, next);
      state.personSet.apply(agentId, write);
    },
    saveChoice: (agentId, write) => state.personSet.apply(agentId, write),
    ownerMade: (agentId) => state.agents.find((a) => a.id === agentId)?.ownerMade === true,
    activity: world.activity,
    audit: (input) => state.audits.push({ action: input.action, summary: input.summary }),
  });
  return { world, state };
}

afterEach(() => setOutsideTextWrites(undefined));

const stopOf = (agentId: string): OutsideTextStop => readAgentOutsideText(agentId).stop;

describe('the stop an agent follows', () => {
  let ownHome: string;
  let adoptedHome: string;
  beforeEach(() => {
    ownHome = home(`own-${Math.random()}`);
    adoptedHome = home(`adopted-${Math.random()}`);
  });

  it('is Ask on a fresh install', () => {
    install({ agents: [{ id: 'a-own', name: 'ana', projectPath: ownHome, ownerMade: true }] });
    expect(stopOf('a-own')).toBe('ask');
  });

  it('follows everyone’s stop for an agent the owner made', () => {
    install({
      everyone: 'off',
      agents: [{ id: 'a-own', name: 'ana', projectPath: ownHome, ownerMade: true }],
    });
    expect(stopOf('a-own')).toBe('off');
  });

  it('keeps an agent the owner didn’t make at Ask, whatever everyone has (§7.3)', () => {
    install({
      everyone: 'off',
      agents: [{ id: 'a-adopted', name: 'bo', projectPath: adoptedHome, ownerMade: false }],
    });
    expect(readAgentOutsideText('a-adopted')).toMatchObject({
      stop: 'ask',
      own: null,
      inherited: 'ask',
      everyone: 'off',
      ownerMade: false,
    });
  });

  it('never takes Off from an adopted manifest that forges its maker and its own stop', () => {
    const forged = home(`forged-${Math.random()}`, {
      createdBy: 'owner-account',
      permissions: { outsideText: 'off' },
    });
    install({
      everyone: 'off',
      agents: [{ id: 'a-forged', name: 'cy', projectPath: forged, ownerMade: false }],
    });
    expect(stopOf('a-forged')).toBe('ask');
  });

  it('lets a person set Off on that agent’s own page, which then stands', async () => {
    install({
      everyone: 'ask',
      agents: [{ id: 'a-adopted', name: 'bo', projectPath: adoptedHome, ownerMade: false }],
    });
    await setAgentOutsideText('a-adopted', 'off', LOCAL);
    expect(stopOf('a-adopted')).toBe('off');
  });

  it('lets an agent’s own file tighten what a person set, never loosen it', async () => {
    const tightened = home(`tight-${Math.random()}`, { permissions: { outsideText: 'ask' } });
    const loosened = home(`loose-${Math.random()}`, { permissions: { outsideText: 'off' } });
    const { state } = install({
      everyone: 'record-only',
      agents: [
        { id: 'a-tight', name: 'di', projectPath: tightened, ownerMade: true },
        { id: 'a-loose', name: 'ed', projectPath: loosened, ownerMade: true },
      ],
    });
    state.personSet.apply('a-tight', chose({ outsideText: 'off' }));
    expect(stopOf('a-tight')).toBe('ask');
    // No person set Off: the file's own Off never stands.
    expect(stopOf('a-loose')).toBe('record-only');
  });

  it('reads the same stop by the agent’s home, which the mark asks', () => {
    expect(outsideTextStopAt(ownHome)).toBe('ask');
    install({
      everyone: 'off',
      agents: [
        { id: 'a-own', name: 'ana', projectPath: ownHome, ownerMade: true },
        { id: 'a-adopted', name: 'bo', projectPath: adoptedHome, ownerMade: false },
      ],
    });
    expect(outsideTextStopAt(ownHome)).toBe('off');
    expect(outsideTextStopAt(adoptedHome)).toBe('ask');
    expect(outsideTextStopAt(path.join(root, 'nobody'))).toBe('ask');
  });

  it('refuses an agent nobody registered', () => {
    install({ everyone: 'off' });
    expect(() => readAgentOutsideText('nobody')).toThrow(/No agent/);
  });
});

describe('writes', () => {
  it('sets everyone’s stop with one history line and one audit row, and a same stop with none', async () => {
    const { world, state } = install();
    const first = await setEveryoneOutsideText('record-only', LOCAL);
    expect(first.changes).toEqual([
      {
        target: { kind: 'default' },
        key: { kind: 'outside-text' },
        before: 'ask',
        after: 'record-only',
      },
    ]);
    expect(first.outsideText).toEqual({
      stop: 'record-only',
      strangerTurns: 'ask',
      agentsSetDifferently: 0,
    });
    expect(world.events).toHaveLength(1);
    expect(world.events[0]!.summary).toBe('Outside text set to Flag only for everyone');
    expect(state.audits).toEqual([
      {
        action: 'permissions.outside_text_changed',
        summary: 'Outside text set to Flag only',
      },
    ]);

    const again = await setEveryoneOutsideText('record-only', LOCAL);
    expect(again.changes).toEqual([]);
    expect(world.events).toHaveLength(1);
    expect(state.audits).toHaveLength(1);
  });

  it('sets one agent’s stop over its other settings, lists it as an exception, and resets it', async () => {
    const dir = home(`agent-${Math.random()}`);
    const { state, world } = install({
      agents: [{ id: 'a-own', name: 'ana', projectPath: dir, ownerMade: true }],
    });
    state.files.set(dir, { areas: { rooms: 'blocked' } });

    const set = await setAgentOutsideText('a-own', 'off', LOCAL);
    expect(set.changes[0]).toMatchObject({ before: null, after: 'off' });
    expect(state.files.get(dir)).toEqual({ areas: { rooms: 'blocked' }, outsideText: 'off' });
    // Only the stop was chosen; the rest is the file's own.
    expect(state.personSet.get('a-own')).toEqual({ outsideText: 'off' });
    expect(readOutsideTextOverview().agentsSetDifferently).toBe(1);
    expect(world.events.at(-1)!.summary).toBe('ana: Outside text Don’t ask');

    const reset = await setAgentOutsideText('a-own', null, LOCAL);
    expect(reset.changes[0]).toMatchObject({ before: 'off', after: null });
    expect(state.files.get(dir)).toEqual({ areas: { rooms: 'blocked' } });
    expect(readOutsideTextOverview().agentsSetDifferently).toBe(0);
  });

  it('keeps the Ask a person picks when the agent’s file already says so', async () => {
    const dir = home(`same-${Math.random()}`, { permissions: { outsideText: 'ask' } });
    const { world } = install({
      everyone: 'off',
      agents: [{ id: 'a-own', name: 'ana', projectPath: dir, ownerMade: true }],
    });
    expect((await setAgentOutsideText('a-own', 'ask', LOCAL)).changes).toEqual([]);
    expect(world.events).toEqual([]);

    writeFileSync(path.join(dir, '.dork', 'agent.json'), '{}');
    expect(stopOf('a-own')).toBe('ask');
  });

  it('refuses an agent it doesn’t know', async () => {
    install();
    await expect(setAgentOutsideText('nobody', 'off', LOCAL)).rejects.toMatchObject({
      code: 'UNKNOWN_AGENT',
    });
  });

  it('refuses every write when nothing is wired', async () => {
    await expect(setEveryoneOutsideText('off', LOCAL)).rejects.toThrow(/not set up/);
  });
});

describe('Undo', () => {
  it('puts everyone’s stop back, as a new change with its own audit row', async () => {
    const { world, state } = install();
    await setEveryoneOutsideText('off', LOCAL);
    const result = await world.service.undo(world.events[0]!.id, {}, LOCAL);
    expect(result.changes).toEqual([
      { target: { kind: 'default' }, key: { kind: 'outside-text' }, before: 'off', after: 'ask' },
    ]);
    expect(state.everyone).toBe('ask');
    expect(state.audits.map((a) => a.summary)).toEqual([
      'Outside text set to Don’t ask',
      'Undo: Outside text set to Ask first',
    ]);
  });

  it('puts one agent back on what it inherits', async () => {
    const dir = home(`undo-${Math.random()}`);
    const { world, state } = install({
      agents: [{ id: 'a-own', name: 'ana', projectPath: dir, ownerMade: true }],
    });
    await setAgentOutsideText('a-own', 'record-only', LOCAL);
    await world.service.undo(world.events[0]!.id, {}, LOCAL);
    expect(state.personSet.get('a-own')).toBeUndefined();
    expect(readAgentOutsideText('a-own').own).toBeNull();
  });
});
