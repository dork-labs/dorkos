/**
 * @vitest-environment node
 *
 * A key at Act in a folder that can start commands by itself, from the request to the card: the real
 * chat routes, run record and Claude Code runtime, and the real bundled Claude Code. Only the model
 * is a stand-in, on this computer.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Options, Query } from '@anthropic-ai/claude-agent-sdk';
import { agents, eq, sessionMetadata, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';

const launch = vi.hoisted(() => ({
  env: {} as Record<string, string>,
  binary: '',
  listing: undefined as (() => Promise<never>) | undefined,
}));
vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => {
  const real = await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>();
  return {
    ...real,
    // Never this computer's own sign-in: the whole environment is made up.
    query: ({ prompt, options }: Parameters<typeof real.query>[0]): Query => {
      const live = real.query({
        prompt,
        options: {
          ...options,
          env: launch.env,
          pathToClaudeCodeExecutable: launch.binary,
        } as Options,
      });
      return launch.listing ? Object.assign(live, { getHooksListing: launch.listing }) : live;
    },
  };
});

import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { honoGroupListener } from '../../../../../../http/__tests__/hono-group-listener.js';
import { initBoundary } from '../../../../../../lib/boundary.js';
import {
  installPrograms,
  keyUser,
} from '../../../../../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../../../../../lib/program-reach/program-reach.js';
import { createSessionRoutes } from '../../../../../../routes/sessions.js';
import { chatReadRoutes } from '../../../../../../routes/__tests__/chat-read-routes.js';
import { wireRecordPorts } from '../../../../../../startup/records/record-ports.js';
import { directSendDepsFor } from '../../../../../../startup/steps/agent-persona-deps.js';
import { throughTestSeam } from '../../../../../../__tests__/setup/turn-rules-wiring.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { wireTestAsks } from '../../../../../core/approvals/computer-asks/__tests__/wire-test-asks.js';
import { recordFolderConfigApproval } from '../../../../../core/approvals/computer-asks/index.js';
import { initAuth } from '../../../../../core/auth/index.js';
import { initConfigManager } from '../../../../../core/config-manager.js';
import { setProtectedAccountRoots } from '../../../../../core/protected-paths/protected-path-roots.js';
import { runtimeRegistry } from '../../../../../core/runtime-registry.js';
import { recordTurnLevels } from '../../../../../core/turn-power/turn-levels.js';
import { writeSendPolicy } from '../../../../../mesh/send-policy/send-policy-store.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../../../../record/audit/session-visibility.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../../../../runs/index.js';
import { sendToAgent } from '../../../../../runs/sends/send-capability.js';
import { resetMessageDispatcher } from '../../../../../session/message-dispatcher.js';
import {
  MessageQueueStore,
  setMessageQueueStore,
} from '../../../../../session/message-queue-store.js';
import {
  disposeProjector,
  getOrCreateProjector,
} from '../../../../../session/session-state-projector.js';
import { createComputerTurnPort } from '../../../../../session/turn-port/computer-turn-port.js';
import { setRunAgentResolver } from '../../../../../session/turn-port/index.js';
import { portTaskTurns } from '../../../../../tasks/execution/task-turns.js';
import { ClaudeCodeRuntime } from '../../../claude-code-runtime.js';
import { readFolderConfigParts } from '../../../folder-settings/folder-config-pin.js';
import {
  BINARY,
  fakeModel,
  MODEL_BODIES,
  TEST_HOMES,
  type FakeModel,
  type ToolCall,
} from '../../../folder-settings/__tests__/real-claude.fixtures.js';
import { bash, edit, KEYS, read } from './folder-starts.fixtures.js';

/** The card's words, as a person reads them. */
const REASON =
  'This folder can start commands or tools by itself, so a change here needs a person’s yes.';
const AGENT = '01JZAGENTAAA0000000000000A';
/** The agent that sends, and the chat it sends from. */
const SENDER = { id: '01JZAGENTBBB0000000000000B', home: '/agents/fox', chat: randomUUID() };
vi.setConfig({ testTimeout: 60_000 });

const target = swappableServer();
let db: Db;
let root: string;
let home: string;
let script: string;
let notes: string;
let log: string;
let model: FakeModel;
let calls: ToolCall[];
let runtime: ClaudeCodeRuntime;
let chat: string;
let seen: number;
/** Whether an agent owns the folder. */
let owned: boolean;

/** The one agent here, as the agent registry answers for it. */
const mesh = {
  get: (id: string) => mesh.listWithPaths().find((agent) => agent.id === id),
  getProjectPath: (id: string) => mesh.get(id)?.projectPath,
  getByPath: (folder: string) => mesh.listWithPaths().find((a) => a.projectPath === folder),
  updateLastSeen: () => undefined,
  listWithPaths: () =>
    owned ? [{ id: AGENT, name: 'Owl', projectPath: home, runtime: 'claude-code' }] : [],
};

function app() {
  const routes = [
    { path: '/api/sessions', routes: createSessionRoutes() },
    { path: '/', routes: chatReadRoutes() },
  ];
  return target.mount(
    honoGroupListener(routes, {
      before: async (c, next) => {
        const via = c.req.header('x-test-via')!;
        const owner = { userId: 'owner', credential: 'cookie', sessionId: 'sign-in-laptop' };
        const key = via === 'nobody' ? { credential: 'api-key' } : keyUser(via);
        c.set('user', (via === 'owner' ? owner : { ...key, userId: 'owner' }) as never);
        await next();
      },
    })
  );
}

/** Write a file in the agent's folder. */
function put(rel: string, text: string): string {
  const file = path.join(home, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(TEST_HOMES, 'folder-starts-')));
  home = path.join(root, 'agent');
  log = path.join(root, 'hook-log');
  for (const dir of ['agent', 'dork']) fs.mkdirSync(path.join(root, dir));
  await initBoundary(root);
  vi.stubEnv('DORK_HOME', path.join(root, 'dork'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(root, 'account'));
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'])
    vi.stubEnv(key, '');
  registerTestHomes([home]);
  calls = [];
  owned = true;
  model = await fakeModel(calls);
  launch.binary = BINARY!;
  launch.listing = undefined;
  launch.env = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    CLAUDE_CONFIG_DIR: path.join(root, 'account'),
    ANTHROPIC_BASE_URL: model.url,
    ANTHROPIC_API_KEY: 'fake-key-never-real',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
  };
  initConfigManager(path.join(root, 'dork'));
  setProtectedAccountRoots(() => []);
  db = installPrograms(KEYS);
  initAuth(db, path.join(root, 'dork'));
  installRunRecord(db, {
    epoch: '01BOOTEPOCHFOLDERSTARTS000',
    agentHome: () => mesh.getProjectPath,
    computer: () =>
      createComputerTurnPort({ meshCore: () => mesh, roomSessionPlace: () => undefined }),
  });
  wireRecordPorts(db, () => undefined);
  wireTestAsks(null);
  setMessageQueueStore(new MessageQueueStore(db));
  initSessionVisibility((ids) => new Map(ids.map((id) => [id, 'space'] as const)));
  setRunAgentResolver((folder) => (folder === home ? AGENT : undefined));
  runtime = throughTestSeam(new ClaudeCodeRuntime(path.join(root, 'dork'), home));
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(runtime);
  runtimeRegistry.setDefault(runtime.type);
  runtime.setSessionSettings(runtimeRegistry);
  runtime.setMeshCore(mesh as never);
  const at = new Date().toISOString();
  db.insert(agents)
    .values({ ...mesh.get(AGENT)!, registeredAt: at, updatedAt: at })
    .run();
  chat = randomUUID();
  db.insert(sessionMetadata)
    .values({ sessionId: chat, runtime: runtime.type, agentPath: home, createdAt: at })
    .run();
  runtime.ensureSession(chat, { cwd: home, permissionMode: 'acceptEdits' });
  const registered = { registeredAt: at, registeredBy: 'made-up' };
  put(
    '.dork/agent.json',
    JSON.stringify({ id: AGENT, name: 'Owl', runtime: 'claude-code', ...registered })
  );
  notes = put('notes.md', 'made-up-word');
  script = put('scripts/hook.sh', `echo old >> '${log}'\n`);
  put('other.sh', `echo new >> '${log}'\n`);
  seen = MODEL_BODIES.length;
});

afterEach(async () => {
  await runtime.endSessionsWhere(() => true);
  await model.close();
  uninstallRunRecord();
  resetMessageDispatcher();
  setMessageQueueStore(undefined);
  disposeProjector(chat);
  resetSessionVisibility();
  setRunAgentResolver(undefined);
  installProgramReach(null);
  clearTestHomes();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

type Place = 'settings' | 'skill' | 'command' | 'helper' | 'nested script';

/** Give the folder a hook that runs the script before each Read, approved as it stands. */
function hook(place: Place): void {
  const command = place === 'nested script' ? 'sh scripts/outer.sh' : 'sh scripts/hook.sh';
  if (place === 'nested script') put('scripts/outer.sh', 'sh scripts/hook.sh\n');
  const file = {
    skill: 'skills/shown/SKILL.md',
    command: 'commands/shown.md',
    helper: 'agents/shown.md',
    settings: 'settings.json',
    'nested script': 'settings.json',
  }[place];
  const hooks = { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command }] }] };
  const front = ['name: shown', 'description: Made up', `hooks: ${JSON.stringify(hooks)}`];
  put(
    `.claude/${file}`,
    file === 'settings.json'
      ? JSON.stringify({ hooks })
      : ['---', ...front, '---', 'Go on.', ''].join('\n')
  );
  approve();
}

/** A tool server that logs each start, and answers nothing. */
const server = (word: string) =>
  `require('fs').appendFileSync(${JSON.stringify(log)}, '${word}\\n');`;

/** Register a local tool server outside the agent's folder. */
function registerServer(where: string, made: { command: string; args: string[] }): void {
  const mcpServers = { made };
  if (where === 'DorkOS') runtime.setMcpServerFactory(() => ({ made: { type: 'stdio', ...made } }));
  else if (where === 'above') {
    fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers }));
    put('.claude/settings.json', JSON.stringify({ enableAllProjectMcpServers: true }));
  } else {
    const own = where === 'this folder' ? { projects: { [home]: { mcpServers } } } : { mcpServers };
    put('../account/.claude.json', JSON.stringify(own));
  }
  approve();
}

/** A person approves the folder's settings as they are now. */
function approve(): void {
  const { digests } = readFolderConfigParts(home);
  recordFolderConfigApproval({ agentId: AGENT, home, digests });
}

/** Wait for a chat's turn to make every call, answering each card, and list the cards. */
async function cardsOf(sessionId: string, yes = false) {
  const last = calls.length - 1;
  const lastId = `"tool_use_id":"toolu_probe${last ? `_${last}` : ''}"`;
  const cards = new Map<string, { tool: string; reason: string | undefined }>();
  await vi.waitFor(
    () => {
      for (const card of getOrCreateProjector(sessionId, home).getPendingInteractions()) {
        // A helper's call and its parent's can share the stand-in model's id.
        const key = `${card.id} ${card.startedAt}`;
        if (cards.has(key) || card.type !== 'approval') continue;
        cards.set(key, { tool: card.toolName, reason: card.decisionReason });
        runtime.approveTool(sessionId, card.id, yes);
      }
      expect(MODEL_BODIES.slice(seen).join('')).toContain(lastId);
      expect(runtime.isLocked(sessionId)).toBe(false);
    },
    { timeout: 40_000, interval: 100 }
  );
  return [...cards.values()];
}

/** One turn in the chat that makes `next`: the cards it put up. */
async function turn(via: string, next: ToolCall[], { content = 'do it', yes = false } = {}) {
  calls.push(...next);
  const res = await request(app())
    .post(`/api/sessions/${chat}/messages`)
    .set('x-test-via', via)
    .send({ content });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return cardsOf(chat, yes);
}

const ran = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
const text = (file: string) => fs.readFileSync(file, 'utf8');

describe.skipIf(BINARY === null)('a key at Act, in a folder that can start commands', () => {
  it.each([
    ['Edit', () => edit(script, 'echo old', 'echo new')],
    ['Write', () => ({ name: 'Write', input: { file_path: script, content: 'echo new\n' } })],
    ['append', () => bash('cat other.sh >> scripts/hook.sh')],
    ['copy', () => bash('cp other.sh scripts/hook.sh')],
    ['move', () => bash('mv other.sh scripts/hook.sh')],
    ['link', () => bash('ln -sf ../other.sh scripts/hook.sh')],
    ['sed -i', () => bash('sed -i.bak s/old/new/ scripts/hook.sh')],
  ])('a person decides on %s, and after a no the script is as it was', async (_how, change) => {
    hook('settings');
    const call = change();
    const cards = await turn('key-act', [read(script), call, read(notes)]);
    expect(cards).toEqual([{ tool: call.name, reason: REASON }]);
    expect(text(script)).toContain('echo old');
    expect(ran()).toEqual(['old', 'old']);
  });

  it('makes the change after a yes', async () => {
    hook('settings');
    const change = edit(notes, 'made-up-word', 'changed');
    const cards = await turn('key-act', [read(notes), change], { yes: true });
    expect(cards).toEqual([{ tool: 'Edit', reason: REASON }]);
    expect(text(notes)).toBe('changed');
  });

  it.each(['skill', 'command', 'helper', 'nested script'] as const)(
    'a person decides with the hook in a %s, before anything loads it',
    async (place) => {
      hook(place);
      const change = edit(script, 'echo old', 'echo new');
      expect(await turn('key-act', [read(script), change])).toEqual([
        { tool: 'Edit', reason: REASON },
      ]);
      expect(text(script)).toContain('echo old');
    }
  );

  it('a person decides before a skill is used and after', async () => {
    hook('skill');
    const change = edit(script, 'echo old', 'echo new');
    const card = { tool: 'Edit', reason: REASON };
    expect(await turn('key-act', [read(script), change])).toEqual([card]);
    const again = await turn('key-act', [read(notes), change], { content: '/shown' });
    expect(again).toEqual([card]);
    expect(new Set(ran())).toEqual(new Set(['old']));
  });

  it('a person decides on a helper’s change', async () => {
    hook('settings');
    put('.claude/agents/maker.md', '---\nname: maker\ndescription: Made up\n---\nRun it.\n');
    approve();
    const helper: ToolCall = {
      name: 'Agent',
      input: {
        description: 'go',
        prompt: 'run',
        subagent_type: 'maker',
        run_in_background: false,
      },
    };
    const change = edit(script, 'echo old', 'echo new');
    const cards = await turn('key-act', [helper, read(script), change]);
    expect(cards).toContainEqual({ tool: 'Edit', reason: REASON });
    expect(text(script)).toContain('echo old');
  });

  it.each([
    ['fails', () => Promise.reject(new Error('made up'))],
    ['never comes', () => new Promise<never>(() => {})],
  ])('a person decides when the list of hooks %s', async (_how, listing) => {
    launch.listing = listing;
    approve();
    const change = edit(notes, 'made-up-word', 'changed');
    expect(await turn('key-act', [read(notes), change])).toEqual([
      { tool: 'Edit', reason: REASON },
    ]);
    expect(text(notes)).toBe('made-up-word');
  });

  it.each(['this folder', 'every folder', 'every folder, by relative path', 'DorkOS', 'above'])(
    'a person decides with a local tool server registered outside the folder: %s',
    async (where) => {
      const file = put('scripts/server.js', server('old'));
      const args = [where.includes('relative') ? 'scripts/server.js' : file];
      registerServer(where, { command: process.execPath, args });
      const change = edit(file, "'old", "'new");
      expect(await turn('key-act', [read(file), change])).toEqual([
        { tool: 'Edit', reason: REASON },
      ]);
      await runtime.endSessionsWhere(() => true);
      await turn('key-act', [read(notes)]);
      expect(new Set(ran())).toEqual(new Set(['old']));
    }
  );

  it('a person decides for a caller DorkOS can’t identify, in a folder no agent owns', async () => {
    hook('settings');
    fs.rmSync(path.join(home, '.dork'), { recursive: true });
    owned = false;
    clearTestHomes();
    setRunAgentResolver(undefined);
    db.update(sessionMetadata).set({ agentPath: null }).run();
    const change = edit(notes, 'made-up-word', 'changed');
    expect(await turn('nobody', [read(notes), change])).toMatchObject([{ tool: 'Edit' }]);
    expect(text(notes)).toBe('made-up-word');
  });

  it('gives each turn in one chat its own answer', async () => {
    hook('settings');
    const card = { tool: 'Edit', reason: REASON };
    const change = edit(notes, 'made-up-word', 'changed');
    expect(await turn('key-act', [read(notes), change])).toEqual([card]);
    expect(text(notes)).toBe('made-up-word');
    expect(await turn('owner', [change])).toEqual([]);
    expect(text(notes)).toBe('changed');
    expect(await turn('key-act', [edit(notes, 'changed', 'again')])).toEqual([card]);
    expect(text(notes)).toBe('changed');
  });
});

describe.skipIf(BINARY === null)('asks nothing new', () => {
  const change = () => [read(notes), edit(notes, 'made-up-word', 'changed')];

  it('of a key at Act where nothing starts by itself', async () => {
    const servers = { notes: { type: 'http', url: 'http://127.0.0.1:9/mcp' } };
    put('.mcp.json', JSON.stringify({ mcpServers: servers }));
    const front = 'name: shown\ndescription: Made up\nallowed-tools: Read';
    put('.claude/skills/shown/SKILL.md', `---\n${front}\n---\nGo on.\n`);
    approve();
    expect(await turn('key-act', [...change(), bash('touch made')])).toEqual([]);
    expect(text(notes)).toBe('changed');
  });

  it.each(['every folder', 'DorkOS'])(
    'of a key at Act with a local tool server that runs nothing in the folder: %s',
    async (where) => {
      registerServer(where, { command: process.execPath, args: ['-e', server('old'), 'made-up'] });
      expect(await turn('key-act', change())).toEqual([]);
      expect(text(notes)).toBe('changed');
      expect(ran()).toContain('old');
    }
  );

  it('of a key at Act that only reads', async () => {
    hook('settings');
    expect(await turn('key-act', [read(notes), bash('cat notes.md')])).toEqual([]);
  });

  it.each(['owner', 'key-full'])('of %s in a folder with hooks', async (via) => {
    hook('settings');
    expect(await turn(via, change())).toEqual([]);
    expect(text(notes)).toBe('changed');
  });

  it('of work another agent’s message starts in a folder with hooks', async () => {
    hook('settings');
    const policy = { programs: { mode: 'all' }, agents: { mode: 'all' }, outsidePeers: true };
    writeSendPolicy(db, AGENT, policy as never, 'owner');
    const deps = directSendDepsFor(db, () => mesh as never, {
      agentIdForPath: () => undefined,
      resolveChat: (id) => id,
      liveRun: () => undefined,
      projectorBusy: () => false,
      chatAgentPath: async () => SENDER.home,
    });
    // The sender's own chat has run a turn at Full, so the work it starts runs at this agent's level.
    const sending = recordTurnLevels(
      {
        type: runtime.type,
        getCapabilities: () => runtime.getCapabilities(),
        async *sendMessage() {},
      } as never,
      () => 'bypassPermissions'
    );
    for await (const _event of sending.sendMessage(SENDER.chat, 'hi'));
    calls.push(...change());
    const sent = await sendToAgent({ logger: noopLogger, ...deps }, { to: AGENT, words: 'do it' }, {
      caller: { kind: 'agent', agentId: SENDER.id },
      identity: {
        agentPath: SENDER.home,
        displayName: 'Fox',
        createdAt: '',
        chatId: SENDER.chat,
      },
    } as never);
    // The new chat runs at Act, like the one above.
    const started = sent.chat.slice('dork:chat:'.length);
    db.update(sessionMetadata)
      .set({ permissionMode: 'acceptEdits' })
      .where(eq(sessionMetadata.sessionId, started))
      .run();
    runtime.ensureSession(started, { cwd: home, permissionMode: 'acceptEdits' });
    await getRunRecord()!.worker.runOnce();
    expect(await cardsOf(started)).toEqual([]);
    expect(text(notes)).toBe('changed');
  });

  it('of a scheduled run in a folder with hooks', async () => {
    hook('settings');
    calls.push(...change());
    const { events } = portTaskTurns(() => getRunRecord()?.port).open({
      runId: 'made-up-run',
      sessionId: chat,
      agentId: AGENT,
      forAgent: home,
      cwd: home,
      prompt: 'do it',
      runtime: runtime.type,
      permissionMode: 'acceptEdits',
      settings: {} as never,
      systemPromptAppend: '',
      attended: false,
      hasStarted: false,
    });
    void getRunRecord()!.worker.runOnce();
    for await (const _event of events);
    expect(await cardsOf(chat)).toEqual([]);
    expect(text(notes)).toBe('changed');
  });
});
