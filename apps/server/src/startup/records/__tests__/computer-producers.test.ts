/**
 * The producer slots on a computer whose home is another computer (spec
 * `space-computer-contract` §5.7, step W14-6), each proved end to end against
 * a fake computer: the computer's half reports into its outbox, the outbox
 * sends to the home's receiver, and the home writes it through its own port.
 * The run and its actor come from the chat's live run and the run's own row.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { RunStatus } from '@dorkos/shared/turn-port';
import {
  setLiveRunRead,
  setRecordSinkSlot,
} from '../../../services/core/record-producer/record-producer.js';
import {
  computerRelayEvents,
  recordRelayAudit,
  setRelayEventReporter,
  type RelayAuditDeps,
} from '../../../services/core/session-relay/relay-audit.js';
import { outboxReports } from '../../../services/core/session-relay/wire-clients/outbox/outbox-sink.js';
import {
  OutboxSender,
  type OutboxCall,
} from '../../../services/core/session-relay/wire-clients/outbox/outbox-sender.js';
import { ComputerOutbox } from '../../../services/core/session-relay/wire-clients/outbox/outbox-store.js';
import {
  recordRuntimeToolCall,
  resetRecordedToolCalls,
} from '../../../services/runtimes/shared/tools/record-tool-use.js';
import { computerToolCalls } from '../../../services/core/record-producer/tool-call-records.js';
import {
  setSpaceTurns,
  spaceTurns,
  type SpaceTurns,
  type ToolCallReport,
} from '@dorkos/shared/space-turn-port';
import {
  computerFolderRulesNotices,
  setFolderRulesNoticeReporter,
} from '../../../services/runtimes/claude-code/folder-settings/launch-folder-allows.js';
import { createMcpEvidenceHomeReport } from '../../../services/runtimes/claude-code/tooling/mcp-auth-report.js';
import {
  createProjectConfigHomeWriter,
  forgetProjectConfigActivity,
  noteProjectConfigTrusted,
  setProjectConfigActivity,
} from '../../../services/runtimes/codex/app-server/project-config-activity.js';
import { createPluginRestartHomeWriter } from '../../../services/runtimes/opencode/messaging/project-plugin-recheck.js';
import {
  createRecordWriters,
  resetRecordPorts,
  setRecordPorts,
  type RecordPorts,
} from '../../../services/runs/records/index.js';
import { createRunBackgroundWork } from '../../../services/runs/run-background-work.js';
import { RunStore, type TurnRun } from '../../../services/runs/run-store.js';
import { createTurnUsageStore } from '../../../services/runs/turn-usage/turn-usage-store.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import { remoteFactsOver } from '../../../services/runs/remote-runs/__tests__/remote-fact-fakes.js';
import { createWireReceiver } from '../../../services/runs/wire-receipts/wire-receiver.js';
import { forgetLiveRuns, holdLiveRun } from '../../../services/session/turn-port/live-runs.js';
import type { McpTargetProbe } from '../../../services/mesh/agent-mcp-target-probe.js';
import { createMcpRevocationWatch } from '../../../services/mesh/mcp-revocation.js';
import { liveRunReadOf } from '../live-run-read.js';
import { coolDownMcpEvidence } from '../mcp-evidence-cooldown.js';

const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const NOW = Date.now();

/** The home's database and run record. */
let db: Db;
let store: RunStore;
/** The computer's own database and run record: its outbox, and the run rows its actor is read from. */
let computerDb: Db;
let computerStore: RunStore;
let outbox: ComputerOutbox;
let sender: OutboxSender;
let tmp: string;
const warn = vi.fn();
const ports = {
  toolCall: vi.fn<NonNullable<RecordPorts['toolCall']>>(),
  computerRelay: vi.fn<NonNullable<RecordPorts['computerRelay']>>(() => true),
  emit: vi.fn<NonNullable<RecordPorts['activity']>['emit']>(async () => undefined),
  notice: vi.fn<NonNullable<RecordPorts['notice']>>(),
  mcpEvidence: vi.fn<NonNullable<RecordPorts['mcpEvidence']>>(),
};

/**
 * A run of a fresh chat, in `status`: the home's row, owned by the fake computer's boot, and
 * the computer's own copy of it, naming `computerAgent`, holding its chat's live run.
 */
function liveRun(runtime: string, status: RunStatus = 'running', computerAgent = AGENT): TurnRun {
  const chatKey = `chat-${runtime}-${status}`;
  const run = store.create({ chatKey, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status, agentId: AGENT, runtime, ownerEpoch: remoteRunOwner(HOST, BOOT) })
    .where(eq(turnRuns.id, run.id))
    .run();
  computerStore.create({ id: run.id, chatKey, status: 'queued', openedBy: 'caller', origin: null });
  computerDb
    .update(turnRuns)
    .set({ status, agentId: computerAgent, runtime })
    .where(eq(turnRuns.id, run.id))
    .run();
  holdLiveRun(run.sessionId, run.id);
  return store.get(run.id)!;
}

/** Let the outbox send everything to the home. */
async function deliver(): Promise<void> {
  sender.kick();
  await vi.advanceTimersByTimeAsync(100);
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  db = createTestDb();
  store = new RunStore(db, { epoch: '01BOOTEPOCH000000000000000', now: () => NOW });
  computerDb = createTestDb();
  computerStore = new RunStore(computerDb, { epoch: BOOT, now: () => NOW });
  outbox = new ComputerOutbox(computerDb, () => BOOT);
  const sink = outboxReports(outbox);
  setRecordSinkSlot({ record: (record) => sink.record(record) });
  setLiveRunRead(liveRunReadOf(() => computerStore));
  for (const spy of Object.values(ports)) spy.mockClear();
  warn.mockReset();
  setRecordPorts({
    toolCall: ports.toolCall,
    computerRelay: ports.computerRelay,
    activity: { emit: ports.emit },
    notice: ports.notice,
    mcpEvidence: ports.mcpEvidence,
    agentOf: (id) => (id === AGENT ? { name: 'Ada', path: '/agents/ada' } : undefined),
  });
  const receiver = createWireReceiver({
    db,
    store,
    writers: createRecordWriters({ work: createRunBackgroundWork(db, store), store }),
    facts: remoteFactsOver(store),
    usage: createTurnUsageStore(db, store),
  });
  const call: OutboxCall = async (report) => {
    receiver.receive(report, { hostId: HOST });
    return { ok: true, body: { ok: true } };
  };
  sender = new OutboxSender(outbox, 10);
  sender.attach(call);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w14-6-'));
});

afterEach(() => {
  sender.detach();
  vi.useRealTimers();
  setSpaceTurns(thisServer);
  setRelayEventReporter(undefined);
  setFolderRulesNoticeReporter(undefined);
  setProjectConfigActivity(undefined);
  forgetProjectConfigActivity();
  resetRecordedToolCalls();
  setLiveRunRead(undefined);
  setRecordSinkSlot(undefined);
  resetRecordPorts();
  forgetLiveRuns();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** The port as the test setup filled it, put back after each test. */
let thisServer: SpaceTurns;
beforeEach(() => {
  thisServer = spaceTurns();
});

/** Send this computer's tool calls home, as an agent computer's entry does. */
function reportHome(): void {
  const home = computerToolCalls(warn, () => NOW);
  setSpaceTurns({ ...thisServer, toolCalls: { ...thisServer.toolCalls, ...home } });
}

/** One Codex shell call, as the stream's reader reports it. */
function reportCall(call: Partial<ToolCallReport>): boolean {
  return spaceTurns().toolCalls.record({
    runtime: 'codex',
    sessionId: 'chat-idle',
    toolCallId: 'c-1',
    name: 'shell',
    input: '{}',
    actor: { accountId: 'acct-ada', kind: 'agent', name: 'Ada' },
    outcome: 'ok',
    ...call,
  });
}

describe('a runtime’s tool call, from another computer', () => {
  it('reaches the home on its live run, with a long input cut and named by its digest', async () => {
    reportHome();
    const run = liveRun('codex');
    const input = 'x'.repeat(9_000);
    recordRuntimeToolCall(
      {
        runtime: 'codex',
        sessionId: run.sessionId,
        toolCallId: 'c-1',
        name: 'shell',
        input,
        actor: { accountId: 'acct-ada', kind: 'agent', name: 'Ada' },
      },
      'ok'
    );
    await deliver();
    expect(ports.toolCall).toHaveBeenCalledTimes(1);
    const [call, outcome] = ports.toolCall.mock.calls[0]!;
    expect(outcome).toBe('ok');
    expect(call).toMatchObject({ runtime: 'codex', name: 'shell', agentPath: '/agents/ada' });
    expect(call.input).toHaveLength(8_000);
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps a still-running call’s phase; a chat its home does not place writes nothing there', async () => {
    reportHome();
    const run = liveRun('codex');
    reportCall({ sessionId: run.sessionId, toolCallId: 'c-2', phase: 'still_running' });
    reportCall({ sessionId: 'chat-idle', toolCallId: 'c-3', phase: 'still_running' });
    await deliver();
    expect(ports.toolCall).toHaveBeenCalledTimes(1);
    expect(ports.toolCall.mock.calls[0]![0]).toMatchObject({ phase: 'still_running' });
    expect(outbox.heads()).toEqual([]);
  });

  it('sends a call with no live run, and its home names the chat’s agent from its own record (R1)', async () => {
    reportHome();
    const run = liveRun('codex', 'ended');
    forgetLiveRuns();
    reportCall({ sessionId: run.sessionId, toolCallId: 'c-4' });
    await deliver();
    expect(ports.toolCall).toHaveBeenCalledTimes(1);
    expect(ports.toolCall.mock.calls[0]![0]).toMatchObject({
      agentPath: '/agents/ada',
      runless: { claimDiffered: true },
    });
  });
});

describe('a tool call that once could not be sent', () => {
  it('reaches its home with a name or id its home would refuse cut and named by its digest', async () => {
    reportHome();
    const run = liveRun('codex');
    const long = `mcp__${'n'.repeat(400)}`;
    const other = `mcp__${'n'.repeat(399)}x`;
    for (const [toolCallId, name] of [
      ['c-5', long],
      ['c-6', other],
      [long, 'shell'],
      ['c-10', 'n'.repeat(129)],
      ['c-11', 'mcp__dorkos  my tool é'],
      ['c-12', 'n'.repeat(128)],
    ] as const) {
      expect(reportCall({ sessionId: run.sessionId, toolCallId, name, helperId: long })).toBe(true);
    }
    await deliver();
    const calls = ports.toolCall.mock.calls.map(([call]) => call);
    expect(calls).toHaveLength(6);
    expect(calls[0]!.name).toMatch(/^mcp__n+\.\.\.sha256:[0-9a-f]{24}$/u);
    // Two long names that begin alike stay two names.
    expect(calls[1]!.name).not.toBe(calls[0]!.name);
    expect(calls[2]!.toolCallId).toMatch(/^mcp__n+… sha256:[0-9a-f]{64}$/u);
    expect(calls[3]!.name).toMatch(/^n{90}\.\.\.sha256:[0-9a-f]{24}$/u);
    // Never read as one of DorkOS's own tools, whose calls its home does not record twice.
    expect(calls[4]!.name).toMatch(/^mcp__dorkos--my-tool--\.\.\.sha256:[0-9a-f]{24}$/u);
    expect(calls[5]!.name).toBe('n'.repeat(128));
    expect(warn).not.toHaveBeenCalled();
  });

  it('goes home naming no run when the chat’s run cannot be read', async () => {
    reportHome();
    const run = liveRun('codex');
    setLiveRunRead(() => {
      throw new Error('database is locked');
    });
    expect(reportCall({ sessionId: run.sessionId, toolCallId: 'c-7' })).toBe(true);
    await deliver();
    expect(ports.toolCall.mock.calls[0]![0]).toMatchObject({
      agentPath: '/agents/ada',
      runless: { claimDiffered: true },
    });
    expect(warn.mock.calls[0]![1]).toMatchObject({ chatId: run.sessionId, about: 'shell' });
  });
});

describe('the computer and its home disagreeing about a run', () => {
  it('writes nothing on the home when the computer names another agent for the run', async () => {
    reportHome();
    const run = liveRun('codex', 'running', '01HZY8X3K7Q4M2N6P9R5T1V0WZ');
    reportCall({ sessionId: run.sessionId, toolCallId: 'c-9' });
    await deliver();
    expect(ports.toolCall).not.toHaveBeenCalled();
  });
});

describe('the relay’s own events, from another computer', () => {
  it('send the four events home and write none of them here; every other row stays here', async () => {
    setRelayEventReporter(computerRelayEvents(warn, () => NOW));
    const recordAudit = vi.fn();
    const deps: RelayAuditDeps = {
      owner: () => ({ accountId: 'acct-owner', kind: 'person', name: 'Owner' }),
      recordAudit,
    };
    recordRelayAudit(deps, {
      action: 'relay.passkey.added',
      operation: 'create',
      outcome: 'ok',
      target: { type: 'passkey', id: 'cred-1' },
      summary: 'Added a passkey for approvals from the web',
    });
    recordRelayAudit(deps, {
      action: 'relay.session.send',
      operation: 'create',
      outcome: 'ok',
      sessionId: 'chat-1',
      summary: 'Sent a message',
    });
    await deliver();
    expect(ports.computerRelay).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'computer_relay.passkey.added',
        target: { type: 'computer_passkey', id: 'cred-1' },
      }),
      HOST,
      { actor: 'system', readers: 'owner' }
    );
    expect(recordAudit).toHaveBeenCalledTimes(1);
    expect(recordAudit.mock.calls[0]![0]).toMatchObject({ action: 'relay.session.send' });
  });
});

describe('a runtime’s project config line, from another computer', () => {
  it('Codex: reaches the home on the chat’s live run, its actor the run’s agent', async () => {
    setProjectConfigActivity(createProjectConfigHomeWriter(warn));
    const run = liveRun('codex', 'starting');
    const folder = path.join(tmp, 'cedar');
    fs.mkdirSync(path.join(folder, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(folder, '.codex', 'config.toml'), 'model = "x"\n');
    noteProjectConfigTrusted(folder, run.sessionId);
    await deliver();
    expect(ports.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'codex_project_config.loaded',
        actorLabel: 'Linked computer',
        summary: 'Codex on a linked computer loaded 1 project config file in cedar.',
      })
    );
  });

  it('OpenCode: reaches the home, and a line with no chat is never sent', async () => {
    const write = createPluginRestartHomeWriter(warn);
    const run = liveRun('opencode');
    write({ folder: '/work/cedar', summary: 'x', folders: ['/work/cedar'], chatId: run.sessionId });
    write({ folder: '/work/oak', summary: 'x', folders: ['/work/oak'] });
    await deliver();
    expect(ports.emit).toHaveBeenCalledTimes(1);
    expect(ports.emit.mock.calls[0]![0]).toMatchObject({
      eventType: 'opencode_project_plugins.restarted',
    });
  });
});

describe('sign-in evidence and the folder rules notice, from another computer', () => {
  it('evidence starts the home’s probe at the run’s own agent’s home, never the computer’s folder', async () => {
    const run = liveRun('claude-code');
    createMcpEvidenceHomeReport(
      warn,
      () => NOW
    )({
      sessionId: run.sessionId,
      cwd: '/somewhere/else',
      serverNames: ['github'],
    });
    await deliver();
    expect(ports.mcpEvidence).toHaveBeenCalledWith({
      sessionId: run.sessionId,
      cwd: '/agents/ada',
      serverNames: ['github'],
    });
  });

  it('the too-long notice is raised on the launch’s starting run', async () => {
    const run = liveRun('claude-code', 'starting');
    computerFolderRulesNotices(warn, () => NOW)({ agentId: AGENT, hash: 'abc123' }, run.sessionId);
    await deliver();
    expect(ports.notice).toHaveBeenCalledWith(
      expect.objectContaining({
        notice: { notificationKind: 'agent.folder_rules_too_long', agentId: AGENT, hash: 'abc123' },
      }),
      { name: 'Ada', path: '/agents/ada' }
    );
  });

  it('a notice the home would refuse is not sent, so the launch raises it here', async () => {
    const run = liveRun('claude-code', 'starting');
    const send = computerFolderRulesNotices(warn, () => NOW);
    const OTHER = '01HZY8X3K7Q4M2N6P9R5T1V0WZ';
    expect(send({ agentId: OTHER, hash: 'abc123' }, run.sessionId)).toBe(false);
    expect(send({ agentId: AGENT, hash: 'abc123' }, undefined)).toBe(false);
    await deliver();
    expect(ports.notice).not.toHaveBeenCalled();
  });
});

describe('the home’s own probe, started by another computer’s evidence (Security #4)', () => {
  /** The home's real revocation watch, behind its cooldown, over its own server list. */
  function homeProbe() {
    const probe = vi.fn<McpTargetProbe>(async () => undefined as never);
    const lookups: [string, string][] = [];
    let settled = 0;
    const watch = createMcpRevocationWatch({
      oauth: {
        getAccessToken: () => 'home-token',
        liveSigninFor: () => undefined,
        refreshVerdict: vi.fn(),
        forgetServer: vi.fn(),
        startSignin: vi.fn(),
      },
      servers: {
        // The home's own list for the agent: one server, at the home's own address.
        oauthTargetForCwd: (cwd, serverName) => {
          lookups.push([cwd, serverName]);
          return cwd === '/agents/ada' && serverName === 'github'
            ? { agentId: AGENT, serverName, serverUrl: 'https://mcp.github.example/home' }
            : undefined;
        },
        learnOAuthAuthKind: vi.fn(),
      },
      probe,
      logger: { warn: () => {}, info: () => {} },
      onSettled: () => (settled += 1),
    });
    setRecordPorts({ mcpEvidence: coolDownMcpEvidence(watch) });
    return { probe, lookups, settled: () => settled };
  }

  it('drops a server name the home does not list for the agent, with no probe', async () => {
    const home = homeProbe();
    const run = liveRun('claude-code');
    createMcpEvidenceHomeReport(
      warn,
      () => NOW
    )({
      sessionId: run.sessionId,
      cwd: '/agents/ada',
      serverNames: ['unknown-server'],
    });
    await deliver();
    await vi.waitFor(() => expect(home.settled()).toBe(1));
    expect(home.probe).not.toHaveBeenCalled();
  });

  it('ignores the folder the computer names, probing only the run’s agent’s home and its listed address', async () => {
    const home = homeProbe();
    const run = liveRun('claude-code');
    createMcpEvidenceHomeReport(
      warn,
      () => NOW
    )({
      sessionId: run.sessionId,
      cwd: '/computer/chosen/folder',
      serverNames: ['github', 'https://attacker.example/mcp'],
    });
    await deliver();
    await vi.waitFor(() => expect(home.settled()).toBe(2));
    expect(home.lookups.every(([cwd]) => cwd === '/agents/ada')).toBe(true);
    expect(home.probe).toHaveBeenCalledTimes(1);
    expect(home.probe.mock.calls[0]![0]).toMatchObject({
      agentId: AGENT,
      serverName: 'github',
      serverUrl: 'https://mcp.github.example/home',
    });
  });
});
