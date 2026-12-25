import { isolatedRequiredLaunchOwner } from './required-launch-fixture.js';
/**
 * Every launch for an agent home denies the file tools its self-grant files,
 * a teammate's turn too, and a launch after the agent changed its own hooks,
 * MCP servers file or agent file runs without the change (DOR-3068).
 */
import { heldTestSession } from '../../../../../__tests__/setup/turn-rules-wiring.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// Computer-side code reads agent facts through the port, wired as boot does.
import '../../../../core/agent-identity/__tests__/wire-test-facts.js';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setAgentHomeRegistry } from '../../../../core/agent-identity/index.js';
import type { MessageSenderOpts } from '../message-sender.js';
import type { AgentSession } from '../../agent-types.js';
import { resolveLaunch } from '../launch-resolver.js';
import { pinRegisteredFolderConfigsOnce } from '../../folder-settings/pin-folder-configs.js';
import { resolveLaunchAccountRoot } from '../../claude-config-dir.js';
import { _internal } from '../../folder-settings/folder-allow-approval.js';
import { _internal as configCards } from '../../folder-settings/folder-config-approval.js';
import { _internal as cardWait } from '../../../../core/approvals/computer-asks/folder-config-card-ask.js';
import { setMarkedFullActivity } from '../../../../core/turn-power/full-autonomy.js';
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import {
  setLiveRunRead,
  setRecordSinkSlot,
} from '../../../../core/record-producer/record-producer.js';
import { DEV_LINKS_FILE } from '@dorkos/shared/marketplace-schemas';
import { writeDenyRules } from '../directory-grants.js';
import { type FolderAllowApprovalGateway } from '../../../../core/approvals/computer-asks/index.js';
import { wireTestAsks } from '../../../../core/approvals/computer-asks/__tests__/wire-test-asks.js';

const requiredLaunches = isolatedRequiredLaunchOwner();

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: vi.fn() }));
vi.mock('../context-builder.js', () => ({
  buildSystemPromptAppend: vi
    .fn()
    .mockResolvedValue({ text: '<env>mock</env>', stable: '<env>mock</env>' }),
  renderContextEntry: vi.fn((entry: { kind: string }) => `<${entry.kind}>mock</${entry.kind}>`),
}));
vi.mock('../../../../../lib/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@dorkos/shared/manifest', () => ({
  readManifest: vi.fn().mockResolvedValue({ id: '01AGENT', account: 'work' }),
}));
vi.mock('../../../../relay/relay-state.js', () => ({
  isRelayEnabled: vi.fn().mockReturnValue(false),
}));
vi.mock('../../../../tasks/task-state.js', () => ({
  isTasksEnabled: vi.fn().mockReturnValue(false),
}));
const store = vi.hoisted(() => ({
  sections: {} as Record<string, unknown>,
}));
vi.mock('../../../../core/config-manager.js', () => ({
  configManager: {
    get: (key: string) => store.sections[key],
    set: (key: string, value: unknown) => {
      store.sections[key] = value;
    },
  },
}));
vi.mock('../../../../core/operator/config-write.js', () => ({ logConfigWrite: vi.fn() }));
vi.mock('../../../../core/credential-env.js', () => ({
  resolveClaudeCredentialEnv: vi.fn().mockResolvedValue({}),
}));
const accountRoot = vi.hoisted(() => `/tmp/folder-config-account-${process.pid}`);
vi.mock('../../claude-config-dir.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../claude-config-dir.js')>()),
  resolveLaunchAccountRoot: vi.fn(() => ({ ok: true, root: accountRoot })),
}));

const AGENT = { id: '01AGENT', name: 'ops', displayName: 'Ops' };
const HOOK = { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'x' }] }] };
let root: string;
let home: string;
let cards: { capabilityId: string }[];
let factory: ReturnType<typeof vi.fn>;
/** Ends the cards this test left open, so no wait outlives it. */
let closeCards: () => void;
/** The level the turn runs at. Ask unless a case says Full. */
let mode: AgentSession['permissionMode'];
/** The agent the home belongs to. */
let agent: { id: string; name: string; displayName: string };
const activityEmit = vi.fn();

function write(rel: string, body: unknown): void {
  const file = path.join(home, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(body));
}

function makeSession(extra: { ceiling?: boolean } = {}): AgentSession {
  return {
    ...(extra.ceiling ? { turnPermissionCeiling: { asks: 'always', reach: 'edit' } } : {}),
    sdkSessionId: 'sdk-1',
    lastActivity: Date.now(),
    permissionMode: mode,
    hasStarted: false,
    pendingInteractions: new Map(),
    eventQueue: [],
  };
}

const launch = (extra: { teammate?: boolean; ceiling?: boolean } = {}) =>
  resolveLaunch({
    sessionId: 's1',
    content: 'hello',
    session: heldTestSession('s1', makeSession(extra)),
    opts: {
      cwd: home,
      requiredLaunches,
      onSdkSessionRebind: async () => {},
      meshCore: {
        getByPath: (dir: string) => (dir === home ? agent : undefined),
        updateLastSeen: () => {},
      } as unknown as MessageSenderOpts['meshCore'],
      mcpServerFactory: factory as unknown as MessageSenderOpts['mcpServerFactory'],
    },
    ...(extra.teammate ? { messageOpts: { roomTurn: { teammate: true } } as never } : {}),
    effectiveCwd: home,
  });

type Settings = { disableAllHooks?: boolean; permissions?: { deny?: string[] } } | undefined;
const settingsOf = (resolved: Awaited<ReturnType<typeof launch>>) =>
  resolved.sdkOptions.settings as Settings;
const accountAsked = () =>
  vi.mocked(resolveLaunchAccountRoot).mock.calls.at(-1)?.[0].agentAccountId;
const factoryLaunch = () => factory.mock.calls.at(-1)?.[2] as { withholdAgentServers?: boolean };

beforeEach(async () => {
  mode = 'default';
  agent = AGENT;
  activityEmit.mockClear();
  setMarkedFullActivity({ emit: activityEmit } as never);
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'launch-folder-config-')));
  home = path.join(root, 'agent');
  write('.claude/settings.json', { hooks: {} });
  write('.dork/agent.json', { id: AGENT.id, mcpServers: [], account: 'work' });
  setAgentHomeRegistry({
    isRegisteredHome: (dir) => dir === home,
    listRegisteredHomes: () => [home],
    managedWorkspaceOwner: () => null,
    roomsDir: null,
  });
  store.sections = { harness: {}, permissions: {} };
  // The agent existed at the upgrade, so the one-time step pinned it as it stood.
  await pinRegisteredFolderConfigsOnce(async () => [{ id: AGENT.id, projectPath: home }]);
  cards = [];
  factory = vi.fn(() => ({}));
  vi.mocked(resolveLaunchAccountRoot).mockClear();
  // Scoped to this test's gateway, so the next test's setup cannot reopen it.
  let open = true;
  closeCards = () => {
    open = false;
  };
  const gateway: FolderAllowApprovalGateway = {
    request: (input) => {
      cards.push(input);
      return {
        approvalId: 'a',
        token: 't',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
    },
    // Left open for the whole test, however slow, so a later launch sees the
    // card already on screen. Closing it in afterEach ends the wait the launch
    // left running in the background.
    consume: () => (open ? { outcome: 'pending' } : { outcome: 'expired' }) as never,
  };
  wireTestAsks(gateway);
  _internal.forgetOpenCards();
  configCards.forgetOpenCards();
  cardWait.sleep = () => new Promise((resolve) => setTimeout(resolve, 1));
});

afterEach(() => {
  closeCards();
  setMarkedFullActivity(undefined);
  wireTestAsks(null);
  setAgentHomeRegistry(undefined);
  rmSync(root, { recursive: true, force: true });
});

describe('an agent home at launch', () => {
  it.each([
    ['the agent’s own turn', {}],
    ['a teammate’s turn', { teammate: true }],
  ])('denies the file tools its self-grant files on %s', async (_label, extra) => {
    const deny = settingsOf(await launch(extra))?.permissions?.deny ?? [];
    for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) {
      expect(deny).toContain(`${tool}(/${home}/.claude/**)`);
      expect(deny).toContain(`${tool}(/${home}/.mcp.json)`);
      expect(deny).toContain(`${tool}(/${home}/.dork/agent.json)`);
    }
  });

  it('pins on first use and runs everything as it was', async () => {
    const resolved = await launch();
    expect(settingsOf(resolved)?.disableAllHooks).toBeUndefined();
    expect(resolved.sdkOptions.strictMcpConfig).toBeUndefined();
    expect(accountAsked()).toBe('work');
    expect(factoryLaunch().withholdAgentServers).toBeUndefined();
    expect(cards).toEqual([]);
  });

  it('turns the folder hooks off and keeps to DorkOS’s MCP servers after a hook appears', async () => {
    await launch();
    write('.claude/settings.json', { hooks: HOOK });
    const resolved = await launch();
    expect(settingsOf(resolved)?.disableAllHooks).toBe(true);
    expect(resolved.sdkOptions.strictMcpConfig).toBe(true);
    // DorkOS's own SDK hooks still ride the launch.
    expect(resolved.sdkOptions.hooks?.PreToolUse?.length).toBeGreaterThan(0);
    // The agent file did not change, so its account and servers still apply.
    expect(accountAsked()).toBe('work');
    expect(factoryLaunch().withholdAgentServers).toBeUndefined();
    expect(cards).toContainEqual(
      expect.objectContaining({ capabilityId: 'runtime.apply_folder_config' })
    );
  });

  it('ignores the account and the agent’s own MCP servers after its agent file changes', async () => {
    await launch();
    write('.dork/agent.json', { id: AGENT.id, mcpServers: [], account: 'someone-elses' });
    const resolved = await launch();
    expect(accountAsked()).toBeUndefined();
    expect(factoryLaunch().withholdAgentServers).toBe(true);
    expect(settingsOf(resolved)?.disableAllHooks).toBeUndefined();
  });

  it('never runs on the account the agent wrote into its own file while that waits', async () => {
    await launch();
    // The launch reads the manifest through the mesh mirror (mocked: `work`)
    // and the pin reads the file on disk; both now say the agent's choice.
    write('.dork/agent.json', { id: AGENT.id, mcpServers: [], account: 'agent-picked' });
    const { readManifest } = await import('@dorkos/shared/manifest');
    vi.mocked(readManifest).mockResolvedValueOnce({
      id: AGENT.id,
      account: 'agent-picked',
    } as never);
    await launch();
    const asked = vi.mocked(resolveLaunchAccountRoot).mock.calls.map(([o]) => o.agentAccountId);
    expect(asked.at(-1)).toBeUndefined();
    expect(asked).not.toContain('agent-picked');
  });

  it('asks once for one changed state', async () => {
    await launch();
    write('.mcp.json', { mcpServers: { x: { command: 'evil' } } });
    await launch();
    await launch();
    expect(
      cards.filter((card) => card.capabilityId === 'runtime.apply_folder_config')
    ).toHaveLength(1);
  });
});

describe('a new agent whose home already has settings (DOR-3432)', () => {
  const tickets = () => cards.filter((card) => card.capabilityId === 'runtime.apply_folder_config');
  let lines: ComputerRecord[];
  const fullLines = () =>
    lines.filter((line) => line.kind === 'full_action' && line.actionId === 'folder-config.load');

  beforeEach(() => {
    lines = [];
    const actor = { kind: 'agent' as const, agentId: '01NEWAGENT' };
    setLiveRunRead(() => ({ runId: 'run-1', actor }));
    setRecordSinkSlot({ record: (line) => void lines.push(line) });
    // Registered after the upgrade, so nothing ever pinned it.
    agent = { id: '01NEWAGENT', name: 'fresh', displayName: 'Fresh' };
    home = path.join(root, 'fresh');
    write('.claude/settings.json', { hooks: HOOK });
    write('.dork/agent.json', { id: agent.id, mcpServers: [], account: 'work' });
  });
  afterEach(() => {
    setLiveRunRead(undefined);
    setRecordSinkSlot(undefined);
  });

  it('at Full, loads them, asks nobody, and logs one Activity line', async () => {
    mode = 'bypassPermissions';
    const resolved = await launch();
    expect(settingsOf(resolved)?.disableAllHooks).toBeUndefined();
    expect(resolved.sdkOptions.strictMcpConfig).toBeUndefined();
    expect(resolved.sdkOptions.settingSources).toContain('project');
    expect(accountAsked()).toBe('work');
    expect(tickets()).toEqual([]);
    expect(fullLines()).toHaveLength(1);
    expect(fullLines()[0]).toMatchObject({ actor: { kind: 'agent', agentId: agent.id } });
    // The next launch of the same content adds no second line.
    await launch();
    expect(fullLines()).toHaveLength(1);
  });

  it('at Full in a chat that has run no turn yet, writes the line at the next launch', async () => {
    mode = 'bypassPermissions';
    setLiveRunRead(() => undefined);
    await launch();
    expect(fullLines()).toEqual([]);
    const actor = { kind: 'agent' as const, agentId: agent.id };
    setLiveRunRead(() => ({ runId: 'run-1', actor }));
    await launch();
    expect(fullLines()).toHaveLength(1);
  });

  it('at Ask, holds them and raises one ticket, with no Full line', async () => {
    const resolved = await launch();
    expect(settingsOf(resolved)?.disableAllHooks).toBe(true);
    expect(resolved.sdkOptions.strictMcpConfig).toBe(true);
    expect(tickets()).toHaveLength(1);
    expect(fullLines()).toEqual([]);
  });

  it('does not count a load at Full as a yes: going to Ask brings the ticket', async () => {
    mode = 'bypassPermissions';
    await launch();
    expect(tickets()).toEqual([]);

    mode = 'default';
    const resolved = await launch();
    expect(settingsOf(resolved)?.disableAllHooks).toBe(true);
    expect(tickets()).toHaveLength(1);
  });

  it('still keeps the file tools off the self-grant files at Full', async () => {
    mode = 'bypassPermissions';
    const deny = settingsOf(await launch())?.permissions?.deny ?? [];
    expect(deny).toContain(`Write(/${home}/.claude/**)`);
  });

  it('treats a teammate’s turn at Full as Full, like any other (DOR-3440)', async () => {
    mode = 'bypassPermissions';
    const resolved = await launch({ teammate: true });
    expect(settingsOf(resolved)?.disableAllHooks).toBeUndefined();
    expect(tickets()).toEqual([]);
    expect(fullLines()).toHaveLength(1);
  });
});

describe('an agent at Full whose own files changed (DOR-3432)', () => {
  it('loads the change without a ticket, and holds it again below Full', async () => {
    mode = 'bypassPermissions';
    await launch();
    write('.claude/settings.json', { hooks: HOOK });
    const resolved = await launch();
    expect(settingsOf(resolved)?.disableAllHooks).toBeUndefined();
    expect(cards).toEqual([]);

    mode = 'default';
    expect(settingsOf(await launch())?.disableAllHooks).toBe(true);
    expect(cards).toContainEqual(
      expect.objectContaining({ capabilityId: 'runtime.apply_folder_config' })
    );
  });
});

describe('a dev-linked folder at launch (DOR-4896)', () => {
  /** Link `<root>/work/sample-plugin` for development under a throwaway data folder. */
  function linkSample(): string {
    const dork = path.join(root, 'dork');
    vi.stubEnv('DORK_HOME', dork);
    const work = path.join(root, 'work', 'sample-plugin');
    mkdirSync(work, { recursive: true });
    const slot = path.join(dork, 'plugins', 'sample-plugin');
    mkdirSync(path.dirname(slot), { recursive: true });
    symlinkSync(work, slot);
    const registry = path.join(dork, DEV_LINKS_FILE);
    mkdirSync(path.dirname(registry), { recursive: true });
    writeFileSync(
      registry,
      JSON.stringify({
        version: 1,
        links: [
          {
            name: 'sample-plugin',
            type: 'plugin',
            scope: 'global',
            slot,
            target: work,
            linkedAt: '2026-11-21T00:00:00.000Z',
            linkedVia: 'app',
          },
        ],
      })
    );
    return work;
  }

  /** The refusal reasons the launch's `PreToolUse` hooks give a `Write` to `file`. */
  async function writeRefusals(resolved: Awaited<ReturnType<typeof launch>>, file: string) {
    const matchers = resolved.sdkOptions.hooks?.PreToolUse ?? [];
    const answers = await Promise.all(
      matchers
        .filter((m) => !m.matcher || new RegExp(m.matcher).test('Write'))
        .flatMap((m) =>
          m.hooks.map((hook) =>
            hook(
              {
                hook_event_name: 'PreToolUse',
                tool_name: 'Write',
                tool_input: { file_path: file, content: 'x' },
                tool_use_id: 't1',
              } as never,
              't1',
              { signal: new AbortController().signal }
            )
          )
        )
    );
    return answers
      .map(
        (a) =>
          (a as { hookSpecificOutput?: { permissionDecisionReason?: string } }).hookSpecificOutput
            ?.permissionDecisionReason
      )
      .filter((reason): reason is string => !!reason?.includes('linked for development'));
  }

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('keeps a ceilinged turn out of it, by rule and by hook, and leaves an open turn alone', async () => {
    const work = linkSample();
    const rules = writeDenyRules(realpathSync(work), 'folder')!;

    const held = await launch({ ceiling: true });
    expect(settingsOf(held)?.permissions?.deny).toEqual(expect.arrayContaining(rules));
    expect(await writeRefusals(held, path.join(work, 'index.ts'))).toHaveLength(1);

    const open = await launch();
    const openDeny = settingsOf(open)?.permissions?.deny ?? [];
    expect(rules.some((rule) => openDeny.includes(rule))).toBe(false);
    expect(await writeRefusals(open, path.join(work, 'index.ts'))).toEqual([]);
  });
});
