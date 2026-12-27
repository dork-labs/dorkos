/**
 * A note staged into a cold chat reaches the model (C23b part 3, review item 1). Staging starts the
 * process the next message runs in, so its launch must read as that message's would: one relaunch
 * pin apart and the process is replaced, and the new one resumes from before the note.
 *
 * Everything here is real but the Agent SDK: the tool server, the prompt, the permission gate and
 * the rules object boot wires.
 *
 * @vitest-environment node
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { DEV_LINKS_FILE } from '@dorkos/shared/marketplace-schemas';
import type { AgentPermissions } from '@dorkos/shared/permissions';
import type { PermissionMode } from '@dorkos/shared/types';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { createTestDb } from '@dorkos/test-utils/db';
import { throughTestSeam } from '../../../../../__tests__/setup/turn-rules-wiring.js';
import { wireTurnRules } from '../../../../../startup/runtimes/turn-rules-wiring.js';
import { initBoundary } from '../../../../../lib/boundary.js';
import { composeDorkOsToolServer } from '../../../../../startup/agent-tool-reach/in-session-tools.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { initPermissionGate, resetPermissionGate } from '../../../../core/capabilities/index.js';
import { initConfigManager } from '../../../../core/config-manager.js';
import { permissionActions } from '../../../../core/permissions/index.js';
import { RuntimeRegistry } from '../../../../core/runtime-registry.js';
import { composeCapabilityRegistryForDocs } from '../../../../core/self-description/dorkos-registry.js';
import { noteRoomTurnWords } from '../../../../core/turn-power/outside-words.js';
import { noteSwitchRead } from '../../../../core/turn-power/mark-record/switch-reads.js';
import { resetLiveOutsiderTurns } from '../../../../core/turn-power/live-outsider-turns.js';
import { markRunningTurnOutsider } from '../../../../core/turn-power/turn-levels.js';
import { contentOf, tiedToAuthor } from '../../../../extensions/pin/path-trust-writers.js';
import { setTurnMarkReads } from '../../../shared/policy/turn-marks-held.js';
import type { AgentToolDeps } from '../../../../core/agent-tool-kit/agent-tool-kit.js';
import { ClaudeCodeRuntime } from '../../claude-code-runtime.js';
import { shutdownSessionPumps } from '../session-pump-registry.js';
import { FakeCli } from './fake-persistent-cli.js';

vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>()),
  query: vi.fn(),
}));

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const registry = composeCapabilityRegistryForDocs();
const ACTIONS = permissionActions(registry);

let scratch: string;
let home: string;
let cli: FakeCli;
let runtime: ClaudeCodeRuntime;
let db: ReturnType<typeof createTestDb>;
let permissions: AgentPermissions | undefined;
let gateReads: () => void;

beforeEach(async () => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'staged-note-')));
  home = path.join(scratch, 'wren');
  const dorkHome = path.join(scratch, 'dork');
  const account = path.join(scratch, 'account');
  for (const dir of [path.join(home, '.dork'), dorkHome, account])
    fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(home, '.dork', 'agent.json'),
    JSON.stringify({
      id: AGENT,
      name: 'wren',
      runtime: 'claude-code',
      registeredAt: '2026-01-01T00:00:00.000Z',
      registeredBy: 'test',
    })
  );
  vi.stubEnv('DORK_HOME', dorkHome);
  vi.stubEnv('CLAUDE_CONFIG_DIR', account);
  const config = initConfigManager(dorkHome);
  config.setDot('runtimes.claudeCode.persistentSession', true);
  await initBoundary(scratch);
  registerTestHomes([home]);
  permissions = undefined;
  gateReads = () => {};
  initPermissionGate({
    readConfig: () => ({ preset: 'full', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => permissions,
    listActions: () => {
      gateReads();
      return ACTIONS;
    },
  });
  cli = new FakeCli();
  vi.mocked(query).mockImplementation(cli.query as unknown as typeof query);
  const bare = new ClaudeCodeRuntime(dorkHome, home);
  bare.setMeshCore({
    getByPath: (dir: string) => (dir === home ? { id: AGENT, name: 'wren' } : undefined),
    listWithPaths: () => [{ id: AGENT, name: 'wren', projectPath: home }],
    updateLastSeen: () => {},
  } as unknown as Parameters<ClaudeCodeRuntime['setMeshCore']>[0]);
  const deps = { defaultCwd: home, dorkHome } as unknown as AgentToolDeps;
  bare.setMcpServerFactory((session, sessionId, launch) => ({
    dorkos: composeDorkOsToolServer(
      deps,
      session,
      sessionId,
      undefined,
      registry,
      launch?.hiddenToolNames,
      launch?.identity,
      launch?.connectorTools
    ),
  }));
  runtime = throughTestSeam(bare);
  const owner = new RuntimeRegistry();
  db = createTestDb();
  owner.setDb(db);
  runtime.setSessionSettings(owner);
});

afterEach(async () => {
  await runtime.endSessionsWhere(() => true);
  for (const process of cli.processes) process.endStream();
  db.$client.close();
  resetPermissionGate();
  resetLiveOutsiderTurns();
  clearTestHomes();
  vi.unstubAllEnvs();
  fs.rmSync(scratch, { recursive: true, force: true });
});

/** A chat in the agent's home that has run no turn yet. */
function coldChat(permissionMode: PermissionMode = 'default'): string {
  const id = randomUUID();
  runtime.ensureSession(id, { cwd: home, permissionMode });
  return id;
}

const NOTE = 'use the staging bucket';

async function stage(chat: string): Promise<void> {
  const messageId = randomUUID();
  const result = await runtime.deliverIntoTurn(chat, NOTE, { mode: 'stage', messageId });
  expect(result).toMatchObject({ delivered: true });
}

async function send(chat: string, opts: MessageOpts = {}): Promise<void> {
  for await (const _event of runtime.sendMessage(chat, 'now deploy', { cwd: home, ...opts })) {
    // drain
  }
}

/** The DorkOS tools the latest process was launched with. */
function toolsShown(): string[] {
  const server = cli.latest!.options.mcpServers?.dorkos as unknown as {
    instance: { _registeredTools: Record<string, unknown> };
  };
  return Object.keys(server.instance._registeredTools);
}

/** Whether the latest process keeps the agent's file tools out of its own mini apps. */
function ownMiniAppsDenied(): boolean {
  const { settings } = cli.latest!.options;
  const deny = (settings as { permissions?: { deny?: string[] } }).permissions?.deny ?? [];
  return deny.some((rule) => rule.includes(`${home}/.dork/extensions`));
}

/** The latest process read the note and then answered the message. */
function expectNoteThenMessage(launches: number): void {
  expect(cli.launches).toBe(launches);
  expect(cli.latest!.staged.map((note) => note.content)).toEqual([NOTE]);
  expect(cli.latest!.inbox).toHaveLength(1);
}

describe('a note staged into a cold chat', () => {
  it.each(['default', 'bypassPermissions'] as const)(
    'starts the process the next message runs in, which has read the note (%s)',
    async (mode) => {
      permissions = { areas: { rooms: 'blocked' } };
      const chat = coldChat(mode);
      await stage(chat);
      expect(toolsShown()).toContain('tasks_create');
      expect(toolsShown()).not.toContain('merge_to_room_main');
      expect(ownMiniAppsDenied()).toBe(false);
      await send(chat);
      expectNoteThenMessage(1);
    }
  );

  it('does too in a chat whose earlier turn and process are gone', async () => {
    const chat = coldChat();
    await send(chat);
    await shutdownSessionPumps();
    await stage(chat);
    await send(chat);
    expectNoteThenMessage(2);
  });
});

/** Write a file through the process's own hooks, as the CLI does: `held` when one refuses it. */
async function writeThroughGates(file: string): Promise<'held' | 'written'> {
  const { options, sdkSessionId } = cli.latest!;
  const call = {
    session_id: sdkSessionId,
    transcript_path: '',
    cwd: home,
    tool_name: 'Write',
    tool_input: { file_path: file, content: 'x' },
    tool_use_id: randomUUID(),
  };
  const run = async (event: 'PreToolUse' | 'PostToolUse') => {
    const refused: unknown[] = [];
    for (const { matcher, hooks } of options.hooks?.[event] ?? []) {
      if (matcher && !new RegExp(`^(?:${matcher})$`).test('Write')) continue;
      for (const hook of hooks) {
        const input = { ...call, hook_event_name: event, tool_response: {} };
        const signal = new AbortController().signal;
        const answer = await hook(input as never, call.tool_use_id, { signal });
        if (JSON.stringify(answer).includes('"permissionDecision":"deny"')) refused.push(answer);
      }
    }
    return refused.length > 0;
  };
  if (await run('PreToolUse')) return 'held';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'x');
  await run('PostToolUse');
  return 'written';
}

/** A folder a person linked, as the link file records it. */
function linkedFolder(): string {
  const linked = path.join(scratch, 'work', 'sample-plugin');
  const links = path.join(scratch, 'dork', DEV_LINKS_FILE);
  fs.mkdirSync(linked, { recursive: true });
  fs.mkdirSync(path.dirname(links), { recursive: true });
  const link = { name: 'sample-plugin', type: 'plugin', scope: 'global', linkedVia: 'app' };
  const at = { slot: linked, target: linked, linkedAt: '2026-11-21T00:00:00.000Z' };
  fs.writeFileSync(links, JSON.stringify({ version: 1, links: [{ ...link, ...at }] }));
  return linked;
}

describe('a turn in a process a note started', () => {
  it('writes freely until a mark lands while it runs, which holds its next call', async () => {
    const linked = linkedFolder();
    const folder = path.join(home, '.dork/extensions/demo');
    const files = [path.join(folder, 'index.ts'), path.join(linked, 'index.ts')];

    const chat = coldChat('bypassPermissions');
    await stage(chat);
    cli.latest!.goSilent();
    const turn = send(chat);
    await vi.waitFor(() => expect(cli.latest!.inbox).toHaveLength(1));
    for (const file of files) expect(await writeThroughGates(file)).toBe('written');
    // Its author wrote it unheld, so the app still runs without a click.
    const next = { 'index.ts': await contentOf(files[0]!) };
    expect(tiedToAuthor({ id: 'demo', folder, authorHome: home, trusted: {}, next })).toBe(true);
    markRunningTurnOutsider(chat, home);
    for (const file of files) expect(await writeThroughGates(file)).toBe('held');
    cli.latest!.answer(cli.latest!.inbox[0]!.uuid);
    await turn;
    expectNoteThenMessage(1);
  });
});

describe('a turn sent with no folder goes by the folder it launches in', () => {
  it.each([
    ['holds the agent’s setup when another of its chats read outside text', true, 'held'],
    ['leaves the setup open when none did', false, 'written'],
  ] as const)('%s', async (_name, readBefore, answer) => {
    const linked = path.join(linkedFolder(), 'index.ts');
    permissions = { filesAndCommands: 'autonomy', areas: {} };
    if (readBefore) noteSwitchRead(randomUUID(), home, 'off');
    vi.mocked(query).mockImplementationOnce(((args: Parameters<typeof cli.query>[0]) => {
      const started = cli.query(args);
      cli.latest!.goSilent();
      return started;
    }) as unknown as typeof query);
    const chat = randomUUID();
    const turn = send(chat, { cwd: undefined, permissionMode: 'bypassPermissions' });
    await vi.waitFor(() => expect(cli.latest?.inbox).toHaveLength(1));
    expect(cli.latest!.options.cwd).toBe(home);
    // The folder setup of an agent at Full opens at launch, which tells it so.
    const setupOpen = JSON.stringify(cli.latest!.options.systemPrompt).includes('<own_folder>');
    expect({
      miniApp: await writeThroughGates(path.join(home, '.dork/extensions/demo/index.ts')),
      folderSetup: setupOpen ? 'written' : 'held',
      linkedFolder: await writeThroughGates(linked),
    }).toEqual({ miniApp: answer, folderSetup: answer, linkedFolder: answer });
    cli.latest!.answer(cli.latest!.inbox[0]!.uuid);
    await turn;
  });
});

describe('a turn sent with another folder', () => {
  it('is shown the tools of the agent its chat stands with', async () => {
    permissions = { areas: { rooms: 'blocked' } };
    const elsewhere = path.join(scratch, 'elsewhere');
    fs.mkdirSync(elsewhere);
    await send(coldChat(), { cwd: elsewhere });
    expect(cli.latest!.options.cwd).toBe(elsewhere);
    expect(toolsShown()).toContain('tasks_create');
    expect(toolsShown()).not.toContain('merge_to_room_main');
  });
});

describe('a process started only to stage a note', () => {
  it('is shown and may write what a marked turn may, in a chat that read outside words', async () => {
    permissions = { areas: { rooms: 'blocked' } };
    const chat = coldChat('bypassPermissions');
    markRunningTurnOutsider(chat, home);
    await stage(chat);
    expect(toolsShown()).toContain('tasks_create');
    expect(toolsShown()).not.toContain('merge_to_room_main');
    expect(ownMiniAppsDenied()).toBe(true);
  });

  it('counts outside words noted only under the id the runtime gave the chat', async () => {
    const chat = coldChat('bypassPermissions');
    cli.nextSdkSessionId = randomUUID();
    await send(chat);
    await shutdownSessionPumps();
    noteRoomTurnWords(cli.nextSdkSessionId, true);
    await stage(chat);
    expect(ownMiniAppsDenied()).toBe(true);
  });

  it('stays held after a stranger’s turn', async () => {
    const chat = coldChat('bypassPermissions');
    await send(chat, { permissionCeiling: 'runtime-default' });
    await shutdownSessionPumps();
    await stage(chat);
    expect(cli.launches).toBe(2);
    expect(cli.latest!.options.permissionMode).toBe('default');
    expect(ownMiniAppsDenied()).toBe(true);
  });

  it('is shown no DorkOS tool when the space cannot list them', async () => {
    gateReads = () => {
      throw new Error('disk I/O error');
    };
    await stage(coldChat());
    expect(ACTIONS.filter((a) => a.toolName && toolsShown().includes(a.toolName))).toEqual([]);
  });

  it('is shown none and held as marked when the space gives no answer at all', async () => {
    setTurnMarkReads(undefined);
    try {
      await stage(coldChat('bypassPermissions'));
    } finally {
      wireTurnRules();
    }
    expect(ACTIONS.filter((a) => a.toolName && toolsShown().includes(a.toolName))).toEqual([]);
    expect(ownMiniAppsDenied()).toBe(true);
  });
});
