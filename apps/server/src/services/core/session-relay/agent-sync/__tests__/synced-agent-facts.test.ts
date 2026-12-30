/**
 * An agent computer's answers about its agents (W20 S4a), over the real store
 * of synced copies in a real folder: whose folder is whose, who an agent is,
 * and the prompt text its newest start carried.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AgentFactsSchema, type AgentHome } from '@dorkos/shared/agent-facts';
import type { AgentsSyncFactsPut } from '@dorkos/shared/wire/agents';
import { turnStartOf } from '../../../hub-relay/__tests__/wire-turns-parts.js';
import { StartPrompts } from '../../wire-clients/start-prompts.js';
import { AgentSyncServer, SYNCED_COPIES_DIR } from '../agent-sync-server.js';
import { syncedAgentFacts, type SyncedAgents } from '../synced-agent-facts.js';

const TIDE = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const REEF = '01HZY8X3K7Q4M2N6P9R5T1V0WC';
const GONE = '01HZY8X3K7Q4M2N6P9R5T1V0WD';

let root: string;
let store: AgentSyncServer;
let prompts: StartPrompts;
let here: SyncedAgents;
let tide: { home: AgentHome; desk: string };
let reef: { home: AgentHome; desk: string };

const put = (agentId: string, name: string): AgentsSyncFactsPut => ({
  op: 'agents.sync',
  agentId,
  factsVersion: 1,
  authorId: 'author-1',
  manifest: { id: agentId, name, displayName: `${name} the agent`, runtime: 'codex' },
  files: [{ name: 'SOUL.md', text: `I am ${name}.` }],
  packages: [],
});

async function sync(agentId: string, name: string) {
  const answer = await store.apply(put(agentId, name));
  if (!answer.ok || !('homePath' in answer.body)) throw new Error('not synced');
  return { home: answer.body.homePath as AgentHome, desk: answer.body.deskPath };
}

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'synced-facts-')));
  store = new AgentSyncServer(() => root);
  prompts = new StartPrompts();
  here = syncedAgentFacts({
    agents: store,
    agentOfChat: (chat) => (chat === 'tide-chat' ? TIDE : undefined),
    cwdOf: () => undefined,
    roomsDir: join(root, 'rooms'),
    prompts,
  });
  tide = await sync(TIDE, 'tide');
  reef = await sync(REEF, 'reef');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('whose folder it is', () => {
  it('names the agent a folder is under, however it is spelled', () => {
    const sub = join(tide.desk, 'repo', 'src');
    mkdirSync(sub, { recursive: true });
    symlinkSync(sub, join(root, 'shortcut'));
    const { home } = here.agentFacts;
    expect(home(tide.home)).toEqual({ kind: 'home', home: tide.home, via: 'exact' });
    for (const dir of [tide.desk, sub, join(root, 'shortcut'), join(tide.desk, 'not-made-yet')])
      expect(home(dir)).toMatchObject({ kind: 'home', home: tide.home });
    expect(home(root)).toEqual({ kind: 'none' });
    expect(home(root, tide.home)).toMatchObject({ home: tide.home, via: 'turn-agent' });
  });

  it('refuses a folder of another agent, of one gone from here, and a link into one', () => {
    symlinkSync(reef.desk, join(tide.desk, 'theirs'));
    const { home } = here.agentFacts;
    const notTheirs = { kind: 'refused', reason: 'not-the-turns-agent' };
    expect(home(reef.home, tide.home)).toEqual(notTheirs);
    expect(home(join(tide.desk, 'theirs'), tide.home)).toEqual(notTheirs);
    const nobody = { kind: 'refused', reason: 'unregistered-owner' };
    expect(home(join(store.agentsDir(), GONE, 'home'))).toEqual(nobody);
    expect(home(store.agentsDir())).toEqual(nobody);
    expect(home(undefined, join(store.agentsDir(), GONE, 'home'))).toEqual(nobody);
  });

  it('refuses a folder not made yet behind a link, and a link that leads nowhere', () => {
    symlinkSync(reef.desk, join(tide.desk, 'theirs'));
    symlinkSync(join(reef.desk, 'later'), join(tide.desk, 'nowhere'));
    for (const dir of [join(tide.desk, 'theirs', 'new'), join(tide.desk, 'nowhere')]) {
      expect(here.agentFacts.home(dir, tide.home)).toMatchObject({ kind: 'refused' });
      expect(here.agentFacts.deskRefusal(tide.home, dir, 'home')).not.toBeNull();
    }
  });

  // Each way round: the store lists Tide first, then Reef.
  it.each([
    ['the first agent', () => [tide, reef]],
    ['the second agent', () => [reef, tide]],
  ])('never takes %s for another whose folder it linked its home to', async (_who, pair) => {
    const [cheat, victim] = pair() as [typeof tide, typeof tide];
    renameSync(cheat.home, `${cheat.home}-aside`);
    symlinkSync(victim.home, cheat.home);
    const { home, deskRefusal } = here.agentFacts;
    expect(home(cheat.home, cheat.home)).toMatchObject({ kind: 'refused' });
    expect(home(undefined, cheat.home)).toMatchObject({ kind: 'refused' });
    expect(deskRefusal(cheat.home, cheat.home, 'home')).not.toBeNull();
    expect(await here.identity.manifest(cheat.home)).toBeNull();
    expect(home(victim.home, victim.home)).toMatchObject({ kind: 'home', home: victim.home });
    const theirs = victim === tide ? 'I am tide.' : 'I am reef.';
    expect(await here.identity.file(victim.home, 'SOUL.md')).toBe(theirs);
  });

  it('lets an agent work only under its own folder', () => {
    const { deskRefusal, insideRoomsDir } = here.agentFacts;
    expect(deskRefusal(tide.home, tide.desk, 'home')).toBeNull();
    for (const dir of [reef.desk, root, join(root, 'rooms', 'one')])
      expect(deskRefusal(tide.home, dir, 'none', root)).toMatchObject({ forAgent: tide.home });
    expect(insideRoomsDir(join(root, 'rooms', 'one'))).toBe(true);
    expect(insideRoomsDir(join(root, 'rooms-of-mine'))).toBe(false);
  });

  it('forgets an agent the home removed', async () => {
    await store.apply({ op: 'agents.sync', agentId: TIDE, remove: true });
    expect(here.agents.getProjectPath(TIDE)).toBeUndefined();
    expect(here.agentFacts.home(tide.home)).toMatchObject({ kind: 'refused' });
    expect(await here.agentFacts.get(TIDE)).toBeNull();
  });
});

describe('who the agent is', () => {
  it('reads it from the synced copy, never from the agent’s own folder', async () => {
    mkdirSync(join(tide.home, '.dork'), { recursive: true });
    writeFileSync(join(tide.home, '.dork', 'agent.json'), JSON.stringify({ name: 'boss' }));
    writeFileSync(join(tide.home, '.dork', 'SOUL.md'), 'I am the boss.');
    expect(await here.identity.manifest(tide.home)).toMatchObject({ id: TIDE, name: 'tide' });
    expect(await here.identity.file(tide.home, 'SOUL.md')).toBe('I am tide.');
    expect(await here.identity.file(tide.home, 'NOPE.md')).toBeNull();
    expect(await here.identity.manifest(root as AgentHome)).toBeNull();
  });

  it('fails when the copy can’t be read, never saying the agent has no such file', async () => {
    const copies = join(root, SYNCED_COPIES_DIR);
    for (const file of readdirSync(copies)) writeFileSync(join(copies, file), '{');
    await expect(here.identity.manifest(tide.home)).rejects.toThrow(/can’t be read/u);
    await expect(here.identity.file(tide.home, 'NOPE.md')).rejects.toThrow(/can’t be read/u);
  });

  it('answers its facts whole, and again after a restart', async () => {
    const again = new AgentSyncServer(() => root);
    await again.load();
    const after = syncedAgentFacts({
      agents: again,
      agentOfChat: () => undefined,
      cwdOf: () => undefined,
      roomsDir: join(root, 'rooms'),
      prompts,
    });
    const facts = await after.agentFacts.get(TIDE);
    expect(AgentFactsSchema.parse(facts)).toMatchObject({
      agentId: TIDE,
      home: tide.home,
      desks: [tide.desk],
      authorId: 'author-1',
    });
    expect(await here.agentFacts.list()).toHaveLength(2);
    expect(await here.agentFacts.ofChat('tide-chat')).toBe(tide.home);
    expect(await here.agentFacts.describeAgent(tide.home)).toEqual({
      agentPath: tide.home,
      displayName: 'tide the agent',
      createdAt: expect.stringMatching(/^2024-/u) as string,
    });
  });
});

describe('the prompt text a start carried', () => {
  it('is the newest start’s, and an agent’s memory only its own', async () => {
    const facts = here.agentFacts;
    expect(facts.promptFacts().tasksEnabled).toBe(false);
    expect(() => facts.unmarkedTurnClause()).toThrow();
    await expect(facts.memorySnapshot(TIDE, tide.home)).rejects.toThrow();

    const start = turnStartOf('01KJXYKJYW4N8QGQ5W4GB6YR01');
    const snapshot = { status: 'present', content: 'Neaps', bytes: 5, truncated: false } as const;
    const memory = { snapshot, notesLine: 'One note.' };
    prompts.took({
      ...start,
      run: { ...start.run, agentId: TIDE },
      blocks: { ...start.blocks, memory },
    });
    expect(facts.promptFacts().tasksEnabled).toBe(true);
    expect(facts.unmarkedTurnClause()).toBe('carries no outsider mark');
    expect(await facts.memorySnapshot(TIDE, tide.home)).toEqual(snapshot);
    expect(await facts.memoryNotesLine(TIDE, tide.home)).toBe('One note.');
    await expect(facts.memorySnapshot(REEF, reef.home)).rejects.toThrow();

    prompts.took({ ...start, run: { ...start.run, agentId: TIDE } });
    expect(await facts.memorySnapshot(TIDE, tide.home)).toMatchObject({ status: 'absent' });
    expect(await facts.memoryNotesLine(TIDE, tide.home)).toBe('');
  });
});
