/**
 * A turn that waited for a free program launches with the setup in force once
 * it has one: the agent's own folder, the repo it works in and the packages a
 * person approved, all as they are then. Each case compares the launch with the
 * one the same change gives when it was made before the turn was sent.
 *
 * Everything here is real but the Agent SDK, and the turns come through the
 * registration seam, as the running server's do.
 *
 * @vitest-environment node
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { SLOT_WAIT_STATUS } from '@dorkos/shared/schemas';
import type { StreamEvent } from '@dorkos/shared/types';
import { createTestDb } from '@dorkos/test-utils/db';
import { withTestRunIds } from '../../../../../../__tests__/setup/turn-rules-wiring.js';
import { SESSIONS } from '../../../../../../config/constants.js';
import { initBoundary } from '../../../../../../lib/boundary.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { wireTestAsks } from '../../../../../core/approvals/computer-asks/__tests__/wire-test-asks.js';
import { initPermissionGate, resetPermissionGate } from '../../../../../core/capabilities/index.js';
import { initConfigManager } from '../../../../../core/config-manager.js';
import { RuntimeRegistry } from '../../../../../core/runtime-registry.js';
import { decorateRuntime } from '../../../../../core/runtime-seam/decorate-runtime.js';
import {
  dispatchMessage,
  listQueuedMessages,
  resetMessageDispatcher,
} from '../../../../../session/message-dispatcher.js';
import {
  MessageQueueStore,
  setMessageQueueStore,
} from '../../../../../session/message-queue-store.js';
import {
  disposeProjector,
  getOrCreateProjector,
} from '../../../../../session/session-state-projector.js';
import { runtimeFacts, setRuntimeFacts } from '../../../../agent-facts.js';
import { ClaudeCodeRuntime } from '../../../claude-code-runtime.js';
import { pinRegisteredFolderConfigsOnce } from '../../../folder-settings/pin-folder-configs.js';
import {
  isolateGitEnv,
  makeRepo,
  writeFile,
  type RepoFixture,
} from '../../../repo-settings/__tests__/git-fixture.js';
import { pinRepoBaseline } from '../../../repo-settings/repo-baseline.js';
import { FakeCli } from '../../__tests__/fake-persistent-cli.js';
import { shutdownSessionPumps } from '../../session-pump-registry.js';

vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>()),
  query: vi.fn(),
}));

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const hooks = (command: string) => ({
  hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command }] }] },
});
const mcp = (command: string) => ({ mcpServers: { docs: { command, args: ['server.js'] } } });

let scratch: string;
let dorkHome: string;
let home: string;
let repo: RepoFixture;
let worktree: string;
let restoreGit: () => void;
let cli: FakeCli;
let bare: ClaudeCodeRuntime;
let runtime: ClaudeCodeRuntime;
let db: ReturnType<typeof createTestDb>;
let facts: ReturnType<typeof runtimeFacts>;
let approvedPackages: string[];
let config: ReturnType<typeof initConfigManager>;
let chats: string[];
/** While true, a program that starts never answers. */
let silent: boolean;

beforeEach(async () => {
  restoreGit = isolateGitEnv();
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'launch-after-wait-')));
  home = path.join(scratch, 'wren');
  dorkHome = path.join(scratch, 'dork');
  writeFile(path.join(home, '.dork', 'agent.json'), {
    id: AGENT,
    name: 'wren',
    runtime: 'claude-code',
    registeredAt: '2026-01-01T00:00:00.000Z',
    registeredBy: 'test',
  });
  writeFile(path.join(home, '.claude/settings.json'), hooks('node check.mjs'));
  writeFile(path.join(home, '.mcp.json'), mcp('node'));
  writeFile(path.join(dorkHome, 'plugins/notes/.claude-plugin/plugin.json'), { name: 'notes' });
  fs.mkdirSync(path.join(scratch, 'account'));
  repo = makeRepo({
    '.claude/settings.json': hooks('node check.mjs'),
    '.mcp.json': mcp('node'),
  });
  worktree = repo.addWorktree('topic');
  vi.stubEnv('DORK_HOME', dorkHome);
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(scratch, 'account'));
  config = initConfigManager(dorkHome);
  config.setDot('runtimes.claudeCode.maxWarmProcesses', 1);
  await initBoundary(fs.realpathSync(os.tmpdir()));
  registerTestHomes([home]);
  wireTestAsks();
  initPermissionGate({
    readConfig: () => ({ preset: 'ask', defaults: { areas: {}, actions: {} } }) as never,
    readAgentPermissions: async () => undefined,
    listActions: () => [],
  });
  await pinRepoBaseline(repo.main);
  await pinRegisteredFolderConfigsOnce(async () => [{ id: AGENT, projectPath: home }]);
  approvedPackages = ['notes'];
  facts = runtimeFacts();
  setRuntimeFacts({ ...facts, consentedGlobalPackages: async () => approvedPackages });

  chats = [];
  silent = false;
  cli = new FakeCli();
  vi.mocked(query).mockImplementation(((args: Parameters<FakeCli['query']>[0]) => {
    cli.nextSdkSessionId = randomUUID();
    const started = cli.query(args);
    if (silent) cli.latest!.goSilent();
    return started;
  }) as unknown as typeof query);
  bare = new ClaudeCodeRuntime(dorkHome, home);
  bare.setMeshCore({
    getByPath: (dir: string) => (dir === home ? { id: AGENT, name: 'wren' } : undefined),
    listWithPaths: () => [{ id: AGENT, name: 'wren', projectPath: home }],
    updateLastSeen: () => {},
  } as unknown as Parameters<ClaudeCodeRuntime['setMeshCore']>[0]);
  const owner = new RuntimeRegistry();
  db = createTestDb();
  owner.setDb(db);
  bare.setSessionSettings(owner);
  setMessageQueueStore(new MessageQueueStore(db));
  runtime = withTestRunIds(decorateRuntime(bare, owner)) as ClaudeCodeRuntime;
  await bare.refreshActivatedPlugins();
});

afterEach(async () => {
  await bare.endSessionsWhere(() => true);
  for (const process of cli.processes) process.endStream();
  resetMessageDispatcher();
  setMessageQueueStore(undefined);
  for (const chat of chats) disposeProjector(chat);
  setRuntimeFacts(facts);
  db.$client.close();
  resetPermissionGate();
  clearTestHomes();
  vi.unstubAllEnvs();
  restoreGit();
  repo.cleanup();
  fs.rmSync(scratch, { recursive: true, force: true });
});

/** A new chat standing in `cwd`. */
function chatIn(cwd: string): string {
  const id = randomUUID();
  chats.push(id);
  runtime.ensureSession(id, { cwd, permissionMode: 'default' });
  return id;
}

/** Words a person typed into a chat's window: they wait in the chat's queue. */
async function typed(chat: string, cwd: string): Promise<void> {
  await dispatchMessage({
    origin: { kind: 'interactive' },
    sessionId: chat,
    clientId: 'person-window',
    content: 'check the build',
    projector: getOrCreateProjector(chat, cwd),
    runtime,
    cwd,
  });
}

/** Words from a chat app: the turn itself waits. Answers with the turn's first event. */
async function fromChatApp(chat: string, cwd: string): Promise<StreamEvent> {
  const turn = runtime.sendMessage(chat, 'check the build', {
    cwd,
    permissionCeiling: 'runtime-default',
    unattended: true,
  });
  const events = turn[Symbol.asyncIterator]();
  const first = await events.next();
  void (async () => {
    while (!(await events.next()).done);
  })();
  return first.value as StreamEvent;
}

/** How a case sends its words. */
type Send = (chat: string, cwd: string) => Promise<StreamEvent | void>;

/** What a launch loads: its setting sources, its settings, its servers and its packages. */
function loaded(): unknown {
  const { settingSources, settings, mcpServers, plugins, strictMcpConfig, managedSettings } = cli
    .latest!.options as Record<string, unknown>;
  return JSON.parse(
    JSON.stringify({
      settingSources,
      settings,
      servers: Object.keys((mcpServers as object | undefined) ?? {}).sort(),
      plugins,
      strictMcpConfig,
      managedSettings,
    })
  );
}

/** Send while another chat holds the one program: the chat that waits, and how to free it. */
async function sendBehind(
  send: Send,
  cwd: string
): Promise<{ chat: string; launches: number; free: () => Promise<void> }> {
  const busy = chatIn(home);
  const before = cli.launches;
  silent = true;
  void typed(busy, home);
  await vi.waitFor(() => expect(cli.launches).toBe(before + 1));
  silent = false;
  const program = cli.latest!;
  const chat = chatIn(cwd);
  const first = await send(chat, cwd);
  if (send === fromChatApp) expect(first).toMatchObject({ data: { status: SLOT_WAIT_STATUS } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(cli.launches).toBe(before + 1);
  const free = async () => {
    await bare.endSessionsWhere((session) => session.sessionId === busy);
    program.endStream();
  };
  return { chat, launches: before + 1, free };
}

/** Send while every program is busy, change the setup, and free one. */
async function launchAfterWait(send: Send, cwd: string, change: () => unknown): Promise<unknown> {
  const { launches, free } = await sendBehind(send, cwd);
  await change();
  await free();
  await vi.waitFor(() => expect(cli.launches).toBe(launches + 1), { timeout: 5000 });
  return loaded();
}

/** The launch of a turn sent with every program free. */
async function launchNow(send: Send, cwd: string): Promise<unknown> {
  const before = cli.launches;
  await send(chatIn(cwd), cwd);
  await vi.waitFor(() => expect(cli.launches).toBe(before + 1), { timeout: 5000 });
  const now = loaded();
  await bare.endSessionsWhere(() => true);
  cli.latest!.endStream();
  return now;
}

const CHANGES = [
  [
    'the hooks in the agent’s folder',
    () => home,
    () => writeFile(path.join(home, '.claude/settings.json'), hooks('node other.mjs')),
  ],
  [
    'the servers in the agent’s folder',
    () => home,
    () => writeFile(path.join(home, '.mcp.json'), mcp('other')),
  ],
  [
    'the hooks in the repo',
    () => worktree,
    () => writeFile(path.join(worktree, '.claude/settings.json'), hooks('node other.mjs')),
  ],
  [
    'the servers in the repo',
    () => worktree,
    () => writeFile(path.join(worktree, '.mcp.json'), mcp('other')),
  ],
  [
    'the approved packages',
    () => home,
    async () => {
      approvedPackages = [];
      await bare.refreshActivatedPlugins();
    },
  ],
] as const;

describe.each([
  ['a message somebody typed', typed, true],
  ['a message from a chat app', fromChatApp, true],
  ['a message from a chat app, with Warm agents off,', fromChatApp, false],
] as const)('%s launches with the setup in force after its wait', (_name, send, warm) => {
  beforeEach(() => config.setDot('runtimes.claudeCode.persistentSession', warm));

  it.each(CHANGES)('%s', async (_what, folder, change) => {
    const unchanged = await launchNow(send, folder());
    const waited = await launchAfterWait(send, folder(), change);
    await bare.endSessionsWhere(() => true);
    // The same change, made before the turn was sent.
    expect(waited).toEqual(await launchNow(send, folder()));
    expect(waited).not.toEqual(unchanged);
  });
});

describe.each([
  ['a message somebody typed', typed],
  ['a message from a chat app', fromChatApp],
] as const)('%s, while it waits', (_name, send) => {
  it('keeps its chat’s record past the idle sweep', async () => {
    const { chat, launches, free } = await sendBehind(send, home);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + SESSIONS.TIMEOUT_MS + 60_000);
    try {
      bare.checkSessionHealth();
    } finally {
      clock.mockRestore();
    }
    expect(bare.hasSession(chat)).toBe(true);
    await free();
    await vi.waitFor(() => expect(cli.launches).toBe(launches + 1), { timeout: 5000 });
  });

  it('starts nothing in a shutdown', async () => {
    const { chat, launches } = await sendBehind(send, home);
    await shutdownSessionPumps();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(cli.launches).toBe(launches);
    if (send === typed) expect(listQueuedMessages(chat)).toHaveLength(1);
  });
});
