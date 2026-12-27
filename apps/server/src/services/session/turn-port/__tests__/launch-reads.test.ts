/**
 * The three reads the computer answers for the space side (spec
 * `turns-survive-restarts` §3.4.1, T17c; proof rows F151 to F155 and K57 in
 * `proofs/t17c.md`), over a real registry, real agent manifests on disk and the
 * real resolver. The space side's callers are tested with the face stubbed; what
 * this file holds is that the value the computer answers is the value each
 * caller used to work out for itself.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sessionMetadata, type Db } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { registerClaudeCodeFacts } from '../../../../startup/register-claude-code-facts.js';
import { setClaudeCodeFacts } from '../../resolution/claude-code-facts.js';
import { answerChatBusy, answerFolderMayHoldTurns, answerLaunchFacts } from '../launch-reads.js';
import type { LaunchFactsQuestion } from '@dorkos/shared/turn-launch-facts';
import type { RawSessionEvent } from '../../session-state-projector.js';
import { getOrCreateProjector, disposeProjector } from '../../session-state-projector.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';

const NO_ROOMS = { registry: runtimeRegistry, roomSessionPlace: () => undefined };

let db: Db;
let root: string;
let claude: FakeAgentRuntime;
let codex: FakeAgentRuntime;
let held = false;
let agents = 0;

/** Write an agent whose manifest names these keys. */
async function agent(name: string, manifest: Record<string, unknown>): Promise<string> {
  const dir = path.join(root, name);
  await mkdir(path.join(dir, '.dork'), { recursive: true });
  await writeFile(
    path.join(dir, '.dork', 'agent.json'),
    JSON.stringify({
      id: `01JQXYZ${String(++agents).padStart(19, '0')}`,
      name,
      runtime: 'claude-code',
      registeredAt: '2026-08-18T10:00:00.000Z',
      registeredBy: 'test',
      ...manifest,
    })
  );
  return dir;
}

const ask = (question: LaunchFactsQuestion) => answerLaunchFacts(question, NO_ROOMS);

beforeEach(async () => {
  db = createTestDb();
  root = await mkdtemp(path.join(os.tmpdir(), 'launch-reads-'));
  runtimeRegistry.setDb(db);
  claude = new FakeAgentRuntime('claude-code', {
    settings: { configSection: 'claudeCode', supportsEffort: true, sections: [] },
  });
  codex = new FakeAgentRuntime('codex', {
    settings: { configSection: 'codex', supportsEffort: true, sections: [] },
  });
  runtimeRegistry.register(claude);
  runtimeRegistry.register(codex);
  runtimeRegistry.setDefault('claude-code');
  held = false;
  setClaudeCodeFacts({
    runtimeUnlessHeld: (manifest) => (held ? undefined : manifest?.runtime),
    isCreditsRoot: () => false,
    transcriptPath: () => null,
  });
});

afterEach(async () => {
  clearTestHomes();
  await rm(root, { recursive: true, force: true });
});

describe('launchFacts: the runtime a turn would run on, and what it would take (F151)', () => {
  it('a task on a runtime other than its agent’s drops the agent’s model and keeps its effort', async () => {
    const dir = await agent('ana', { runtime: 'codex', model: 'gpt-5.3-codex', effort: 'high' });
    const onCodex = await ask({ agent: dir, runtime: 'codex' });
    expect(onCodex).toMatchObject({ runtime: 'codex', runtimeKnown: true, model: 'gpt-5.3-codex' });
    const onClaude = await ask({ agent: dir, runtime: 'claude-code' });
    expect(onClaude.runtime).toBe('claude-code');
    expect(onClaude.model).toBeUndefined();
    expect(onClaude.effort).toBe('high');
  });

  it('an agent that names no runtime takes the model as written and runs on the default', async () => {
    const dir = await agent('bo', {});
    const facts = await ask({
      agent: dir,
      agentDefaults: { model: 'claude-haiku-4-5' },
    });
    expect(facts).toMatchObject({ runtime: 'claude-code', model: 'claude-haiku-4-5' });
    expect((await ask({})).runtime).toBe('claude-code');
  });

  it('a runtime this computer does not have is named unknown, with no mode', async () => {
    const facts = await ask({ runtime: 'gone' });
    expect(facts).toMatchObject({ runtime: 'gone', runtimeKnown: false, runtimesReady: true });
    expect(facts.mode).toBeUndefined();
    expect(facts.level).toBeUndefined();
  });

  it('answers the mode and level the agent’s own stop means on that runtime', async () => {
    const dir = await agent('cy', {});
    const asking = await ask({
      agent: dir,
      agentDefaults: { filesAndCommands: 'ask' },
      runtime: 'claude-code',
    });
    expect(asking).toMatchObject({ stop: 'ask', mode: 'default' });
    expect(asking.modeLevel).toEqual({ asks: 'always', reach: 'edit' });
    const free = await ask({
      agent: dir,
      agentDefaults: { filesAndCommands: 'autonomy' },
      runtime: 'claude-code',
    });
    expect(free).toMatchObject({ stop: 'autonomy', mode: 'bypassPermissions' });
  });
});

describe('launchFacts: an agent whose runtime change is held (F152)', () => {
  it('a new chat of an agent whose runtime was changed starts on the default until a person approves', async () => {
    const dir = await agent('di', { runtime: 'codex' });
    registerTestHomes([dir]);
    held = true;
    expect((await ask({ agent: dir, newChat: { folder: dir } })).runtime).toBe('claude-code');
    held = false;
    expect((await ask({ agent: dir, newChat: { folder: dir } })).runtime).toBe('codex');
  });

  it('the defaults a caller checked ride the question: the manifest is not read again', async () => {
    const dir = await agent('ed', { runtime: 'claude-code', model: 'changed-since' });
    const facts = await ask({
      agent: dir,
      agentDefaults: { runtime: 'claude-code', model: 'checked-value' },
      runtime: 'claude-code',
    });
    expect(facts.model).toBe('checked-value');
  });
});

describe('launchFacts: a chat that has already run (F153)', () => {
  it('is bound, remembers its folder and agent, and runs on the runtime it ran on', async () => {
    const dir = await agent('fay', { runtime: 'claude-code' });
    db.insert(sessionMetadata)
      .values({ sessionId: 'ran-before', runtime: 'codex', agentPath: dir, createdAt: 'now' })
      .run();
    codex.getSessionCwd = () => path.join(dir, 'sub');
    const facts = await answerLaunchFacts(
      { chat: 'ran-before', agent: dir, place: { kind: 'held' } },
      NO_ROOMS
    );
    expect(facts.runtime).toBe('codex');
    expect(facts.chat).toMatchObject({
      bound: true,
      agent: dir,
      held: { cwd: path.join(dir, 'sub'), forAgent: dir },
    });
  });

  it('a chat that has not run is not bound and holds no place', async () => {
    const dir = await agent('gus', { runtime: 'codex' });
    const facts = await answerLaunchFacts(
      { chat: 'brand-new', agent: dir, place: { kind: 'held' } },
      NO_ROOMS
    );
    expect(facts.chat?.bound).toBe(false);
    expect(facts.chat?.held).toBeUndefined();
    // Not bound: the agent's own runtime answers, as it did for a relay message.
    expect(facts.runtime).toBe('codex');
  });
});

describe('chatBusy: anything at all running in the chat (F155)', () => {
  afterEach(() => disposeProjector('quiet-chat'));

  it('says no for a chat nothing runs in', async () => {
    expect(await answerChatBusy('quiet-chat', runtimeRegistry)).toBe(false);
  });

  it('says yes for a turn with no run: one the chat’s projector holds open', async () => {
    const projector = getOrCreateProjector('quiet-chat', root);
    projector.ingest({ type: 'turn_start', userMessage: 'summarize' } as RawSessionEvent);
    expect(projector.peekInProgressTurn()).not.toBeNull();
    expect(await answerChatBusy('quiet-chat', runtimeRegistry)).toBe(true);
  });

  it('says yes for a runtime that still holds the chat', async () => {
    runtimeRegistry.setDefault('claude-code');
    claude.isLocked.mockImplementation((id: string) => id === 'locked-chat');
    expect(await answerChatBusy('locked-chat', runtimeRegistry)).toBe(true);
  });
});

describe('folderMayHoldTurns (K57)', () => {
  it('says no for a protected folder and yes for a plain one, and never decides at start on a Mac', () => {
    // What the server's startup registers: unregistered, every path is protected.
    registerClaudeCodeFacts();
    expect(answerFolderMayHoldTurns(root)).toBe('yes');
    expect(answerFolderMayHoldTurns(os.homedir())).toBe('no');
    expect(answerFolderMayHoldTurns(os.homedir(), os.homedir())).toBe('yes');
  });
});
