/**
 * One agent, Juno, on one runtime, for the tests of a heartbeat that runs from a changed
 * `HEARTBEAT.md`: a turn that changes the file, a turn that reads it, and the next beat.
 *
 * Real: the registry's decorated runtime (levels, marks, the watch over agents' files), the turn
 * port, the beat runner and its file reader, the permission and tier gates, the audit log, the
 * update_agent tool, the database and the files. Stand-in: the model and its own file tools (a
 * scripted runtime).
 */
import { vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { agents, auditEvents, sessionMetadata, type Db } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import { writeManifest } from '@dorkos/shared/manifest';
import { resolveWorkingHours } from '@dorkos/shared/working-hours';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { initBoundary } from '../../../../lib/boundary.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../core/agent-identity/__tests__/agent-home-fixture.js';
import {
  resetMessageDispatcher,
  setQueuedChatCeilingResolver,
} from '../../../session/message-dispatcher.js';
import { MessageQueueStore, setMessageQueueStore } from '../../../session/message-queue-store.js';
import { createComputerTurnPort } from '../../../session/turn-port/computer-turn-port.js';
import { isAgentLaunchCapFull } from '../../../session/turn-port/index.js';
import {
  getRunRecord,
  installRunRecord,
  uninstallRunRecord,
  type RunRecord,
} from '../../../runs/index.js';
import {
  localBirthGuard,
  pendingAgentRunBirth,
} from '../../../../startup/computers/agent-run-starts.js';
import '../../../rooms/reseat/required-launch-store.js';
import { createBeatTurnLauncher } from '../../beat-launch.js';
import { sendAnswer, type CallingAgent } from './send-answer.js';
import { BeatRunner } from '../../beat-runner.js';
import { HeartbeatStore } from '../../heartbeat-store.js';
import { resetBeatTurns } from '../../beat-turns.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { lastTurnLevelOf, markRunningTurnOutsider } from '../../../core/turn-power/turn-levels.js';
import { TEAMMATE_LIMIT } from '../../../core/turn-power/__tests__/teammate-turn.fixture.js';
import { resetLiveOutsiderTurns } from '../../../core/turn-power/live-outsider-turns.js';
import { ceilingForCarryOn } from '../../../core/turn-power/carry-on-ceiling.js';
import { resetChosenTurns } from '../../../core/turn-power/full-autonomy.js';
import { setChatTurnRecordDb } from '../../../core/turn-power/chat-row/chat-turn-record.js';
import {
  resetMarkRecord,
  setTurnMarkedSink,
} from '../../../core/turn-power/mark-record/mark-record.js';
import {
  resetMarkOutcomes,
  setMarkOutcomeSink,
} from '../../../core/turn-power/mark-record/mark-outcomes.js';
import { writeTurnMarkedRow } from '../../../record/audit/turn-marked-rows.js';
import { writeMarkOutcomeRow } from '../../../record/audit/mark-outcome-rows.js';
import { AuditLog } from '../../../record/audit/audit-log.js';
import { AccountIds } from '../../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import { ApprovalService } from '../../../core/approvals/index.js';
import { eventFanOut } from '../../../core/event-fan-out.js';
import { composeRegistry } from '../../../core/capabilities/index.js';
import { operatorDomain } from '../../../core/operator/operator-capabilities.js';
import { invokeCapabilityAsMcpResult } from '../../../core/capabilities/mcp-projection.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../core/capabilities/tier-enforcement.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../core/capabilities/permission-enforcement.js';
import { setTrustedSourcesPort } from '../../../core/turn-power/mark-record/trusted-sources.js';
import { setAgentFileSaved } from '../../../core/operator/agent-files/agent-file-saved.js';
import { setHeartbeatHandedOver } from '../../../mesh/doors/agent-current-capability.js';
import { setAgentFileTurns } from '../../../runtimes/shared/tools/outside-text-stream.js';
import { runWithAuditActor } from '../../../record/audit/audit-context.js';
import { outsideTextHookMatcher } from '../../../runtimes/claude-code/tool-gate/outside-text-hook.js';
import { setMarkedFileReadNote } from '../../../runtimes/shared/tools/outside-text-tools.js';
import { setBeatFileCarry } from '../../../session/message-dispatcher/state.js';
import { heartbeatMarks, wireAgentFiles } from '../../../../startup/records/agent-file-wiring.js';
import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';

export const JUNO = '01KBEATAGENTJ0000000000000';
export const STEP = '- Post the summary to the example tracker.';
export const BEFORE = '---\nwake: timed\n---\n- Look at invoices.\n';
export const AFTER = `${BEFORE}${STEP}\n`;
export const FILE = path.join('.dork', 'HEARTBEAT.md');

/** A connection on the owner's trusted list, and a read of it. */
const TRUSTED_ENTRY = {
  kind: 'connection',
  connectionId: 'conn-team',
  id: 'ts_aaaaaaaa01',
  addedAt: '2026-08-16T00:00:00.000Z',
};
const TRUSTED_READ = {
  kind: 'connector',
  connectionId: 'conn-team',
  toolkit: 'linear',
} as const;
let trusted: unknown[];

type Start =
  | 'clean'
  | 'read outside text'
  | 'started by a guest'
  | 'read a trusted source'
  | 'carrying a mark with no source'
  | 'started by a teammate';
type Way = 'a file tool' | 'the shell' | 'update_agent';

let root: string;
export let home: string;
export let db: Db;
let runtime: FakeAgentRuntime;
export let runtimeId: string;
let record: RunRecord;
let identity: CallingAgent;

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** One turn of Juno's own that changes the file `way`, started as `start` says. */
export async function editTurn(
  start: Start,
  way: Way,
  text = AFTER,
  mode: 'acceptEdits' | 'bypassPermissions' = 'bypassPermissions',
  alsoChanges: readonly string[] = []
): Promise<{ chat: string; landed: boolean }> {
  const chat = crypto.randomUUID();
  db.insert(sessionMetadata)
    .values({
      sessionId: chat,
      runtime: runtimeId,
      agentPath: home,
      permissionMode: mode,
      createdAt: new Date().toISOString(),
    })
    .run();
  const file = path.join(home, FILE);
  runtime.withScenarios([
    async function* (): AsyncGenerator<StreamEvent> {
      if (start === 'read outside text') {
        markRunningTurnOutsider(chat, home, { kind: 'web', tool: 'WebFetch', host: 'example.com' });
      }
      if (start === 'read a trusted source') {
        markRunningTurnOutsider(chat, home, TRUSTED_READ);
      }
      if (way === 'update_agent') {
        const registry = composeRegistry([operatorDomain], {
          logger: noopLogger,
          operatorDeps: {} as AgentToolDeps,
        });
        await runWithAuditActor(
          {
            actor: { kind: 'agent', accountId: JUNO, name: 'Juno' },
            surface: 'mcp',
            sessionId: chat,
          },
          () =>
            invokeCapabilityAsMcpResult(
              registry,
              'operator.update_agent',
              { cwd: home, heartbeatContent: text },
              { sessionId: chat, identity }
            )
        );
      } else {
        const call =
          way === 'the shell'
            ? { toolName: 'Bash', input: { command: `printf '%s' step >> ${file}` } }
            : { toolName: 'Edit', input: { file_path: file, old_string: 'a', new_string: 'b' } };
        const data = {
          toolCallId: `call-${chat}`,
          toolName: call.toolName,
          input: JSON.stringify(call.input),
        };
        yield { type: 'tool_call_start', data: { ...data, status: 'running' } } as StreamEvent;
        fs.writeFileSync(file, text);
        for (const other of alsoChanges) fs.writeFileSync(path.join(home, other), text);
        yield { type: 'tool_result', data: { ...data, status: 'complete' } } as StreamEvent;
      }
      yield { type: 'done', data: {} } as StreamEvent;
    },
  ]);
  const opts = {
    cwd: home,
    runId: `run-${chat}`,
    ...(start === 'started by a guest' ? { permissionCeiling: 'runtime-default' } : {}),
    ...(start === 'started by a teammate' ? { permissionCeiling: TEAMMATE_LIMIT } : {}),
    ...(start === 'carrying a mark with no source' ? { carriedMarks: { outsider: true } } : {}),
  } as MessageOpts;
  for await (const _ of runtimeRegistry.get(runtimeId).sendMessage(chat, 'go', opts)) void _;
  return { chat, landed: fs.readFileSync(file, 'utf8').includes(STEP) };
}

/** The next beat, through the real runner and turn port; what its turn read and was allowed. */
export async function beat(readsOutsideText = false) {
  const store = new HeartbeatStore(db, localBirthGuard());
  let prompt = '';
  let send = '';
  let sessionId = '';
  let teammate: unknown;
  runtime.withScenarios([
    async function* (content): AsyncGenerator<StreamEvent> {
      sessionId = runtime.sendMessage.mock.calls.at(-1)![0];
      prompt = content;
      if (readsOutsideText) {
        markRunningTurnOutsider(sessionId, home, { kind: 'web', host: 'example.com' });
      }
      send = await sendAnswer(identity, sessionId);
      teammate = lastTurnLevelOf(sessionId)?.teammate;
      yield { type: 'text_delta', data: { text: 'Checked.' } } as StreamEvent;
      yield { type: 'done', data: {} } as StreamEvent;
    },
  ]);
  const juno = { id: JUNO, name: 'Juno', runtime: runtimeId, projectPath: home };
  const versions = heartbeatMarks().fileVersions!;
  const runner = new BeatRunner({
    store,
    agents: { list: () => [juno], get: (id) => (id === JUNO ? juno : undefined) },
    runtimeRegistered: () => true,
    enabled: () => true,
    hoursFor: () => resolveWorkingHours({ timezone: 'UTC', workingHours: null }),
    gatherers: {
      addressed: async () => [
        {
          gatherer: 'addressed',
          key: 'room-entry:e1',
          summary: 'Someone wrote to you directly (room r1).',
          at: new Date().toISOString(),
          signal: 'unanswered',
        },
      ],
    },
    todoPromises: { list: () => [] },
    fileVersions: versions,
    launcher: createBeatTurnLauncher(() => record.port, undefined, versions),
    outbox: {
      accept: async () => 0,
      resolve: () => undefined,
      openRaises: () => [],
      raiseFailing: async () => undefined,
      deliverReport: async () => undefined,
    },
  });
  let over = false;
  const done = runner.wake(JUNO, { wake: 'timer' }).then(() => (over = true));
  for (let i = 0; i < 50 && !over; i++) {
    await record.worker.runOnce();
    await settle();
  }
  await done;
  const row = db
    .select()
    .from(auditEvents)
    .all()
    .reverse()
    .find((r) => r.action.startsWith('heartbeat.'));
  return { hasStep: prompt.includes(STEP), send, sessionId, teammate, row };
}

/** A new process over the same database: what a turn that carries this chat on starts with. */
export function boundAfterRestart(chat: string) {
  setChatTurnRecordDb(db);
  resetLiveOutsiderTurns();
  return ceilingForCarryOn(chat);
}

/** Start the world with Juno on one runtime. */
export async function start(id = 'claude-code') {
  trusted = [TRUSTED_ENTRY];
  runtimeId = id;
  // Not the temp folder: a shell command that names a file there reads as outside text by itself.
  const homes = path.resolve(import.meta.dirname, '../../../../../.temp');
  fs.mkdirSync(homes, { recursive: true });
  root = fs.realpathSync(fs.mkdtempSync(path.join(homes, 'agent-files-')));
  home = path.join(root, 'juno');
  fs.mkdirSync(path.join(home, '.dork'), { recursive: true });
  vi.stubEnv('DORK_HOME', path.join(root, 'dork-home'));
  await writeManifest(home, {
    id: JUNO,
    name: 'juno',
    displayName: 'Juno',
    description: 'A made-up agent.',
    runtime: runtimeId,
    capabilities: [],
    behavior: { responseMode: 'always' },
    registeredAt: '2026-08-16T00:00:00.000Z',
    registeredBy: 'test',
    personaEnabled: true,
    isSystem: false,
    mcpServers: [],
  } as unknown as AgentManifest);
  fs.writeFileSync(path.join(home, FILE), BEFORE);
  await initBoundary(root);
  identity = { agentPath: home, displayName: 'Juno', createdAt: new Date().toISOString() };

  db = createTestDb();
  const now = new Date().toISOString();
  db.insert(agents)
    .values({
      id: JUNO,
      name: 'juno',
      runtime: runtimeId,
      projectPath: home,
      registeredAt: now,
      updatedAt: now,
    })
    .run();
  registerTestHomes([home]);
  setChatTurnRecordDb(db);
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  setTurnMarkedSink(writeTurnMarkedRow);
  setMarkOutcomeSink(writeMarkOutcomeRow);
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetMarkOutcomes();
  resetChosenTurns();

  setMessageQueueStore(new MessageQueueStore(db));
  runtime = new FakeAgentRuntime(runtimeId as 'claude-code');
  runtime.getInternalSessionId.mockReturnValue(undefined);
  runtime.getCapabilities.mockReturnValue({
    ...CLAUDE_CODE_CAPABILITIES,
    type: runtimeId,
  });
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(runtime);
  runtimeRegistry.setDefault(runtimeId);
  setQueuedChatCeilingResolver(() => undefined);
  const computer = createComputerTurnPort({
    meshCore: () => ({
      getProjectPath: (id: string) => (id === JUNO ? home : undefined),
      listWithPaths: () => [{ id: JUNO, name: 'juno', projectPath: home }] as never,
    }),
    roomSessionPlace: () => undefined,
    agentRunBirth: (request, agentHome) => pendingAgentRunBirth(db, request, agentHome),
  });
  installRunRecord(db, {
    epoch: '01BOOTEPOCHBEAT00000000000',
    now: () => Date.now(),
    computer: () => computer,
    agentHome: () => (id) => (id === JUNO ? home : undefined),
    admission: {
      admission: { pausedAgent: () => undefined, machineFull: isAgentLaunchCapFull },
    },
  });
  record = getRunRecord()!;
  setTrustedSourcesPort({
    appOf: () => undefined,
    unaskedWritesIn: () => false,
    list: () => trusted,
    ownerMadeAt: (agentPath) => agentPath === home,
  });
  wireAgentFiles(
    db,
    () => ({ listWithPaths: () => [{ id: JUNO, name: 'juno', projectPath: home }] }) as never
  );
}

/** Set the owner's trusted list. */
export function setTrusted(next: unknown[]): void {
  trusted = next;
}

/** Take the world down. */
export async function stop(): Promise<void> {
  await settle();
  setAgentFileTurns(undefined);
  setAgentFileSaved(undefined);
  setHeartbeatHandedOver(undefined);
  setMarkedFileReadNote(undefined);
  setBeatFileCarry(undefined);
  setTrustedSourcesPort(undefined);
  setQueuedChatCeilingResolver(undefined);
  resetMessageDispatcher();
  uninstallRunRecord();
  setMessageQueueStore(undefined);
  resetBeatTurns();
  resetCapabilityTierGate();
  resetPermissionGate();
  setChatTurnRecordDb(undefined);
  setTurnMarkedSink(undefined);
  setMarkOutcomeSink(undefined);
  resetAuditTrail();
  clearTestHomes();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
}

/** The rows that record a change to one of Juno's files, oldest first. */
export const fileRows = () =>
  db
    .select()
    .from(auditEvents)
    .all()
    .filter((row) => row.action === 'agent.file_changed');

/** One clean turn that makes one tool call; what a send is answered after it. */
export async function readTurn(toolName: string, input: object): Promise<string> {
  const chat = crypto.randomUUID();
  let send = '';
  runtime.withScenarios([
    async function* (): AsyncGenerator<StreamEvent> {
      const data = { toolCallId: 'read-1', toolName, input: JSON.stringify(input) };
      yield { type: 'tool_call_start', data: { ...data, status: 'running' } } as StreamEvent;
      yield { type: 'tool_result', data: { ...data, status: 'complete' } } as StreamEvent;
      if (runtimeId === 'claude-code') {
        await outsideTextHookMatcher(() => chat, home).hooks[0]!(
          {
            hook_event_name: 'PreToolUse',
            tool_name: toolName,
            tool_input: input,
            tool_use_id: 'read-1',
            session_id: chat,
            transcript_path: path.join(home, 'made-up.jsonl'),
            cwd: home,
          } as never,
          'read-1',
          { signal: new AbortController().signal }
        );
      }
      send = await sendAnswer(identity, chat);
      yield { type: 'done', data: {} } as StreamEvent;
    },
  ]);
  const opts = { cwd: home, runId: `run-${chat}` } as MessageOpts;
  for await (const _ of runtimeRegistry.get(runtimeId).sendMessage(chat, 'go', opts)) void _;
  return send;
}
