/**
 * The run record's hand-over to other computers (spec `space-computer-contract`
 * §5.2, §5.6, §6.1; step W15), composed for a home: where a run goes, the
 * remote faces, the prompt blocks a start carries, and the rules copies
 * `HomeRules` signs over step 6's rules builder (C16).
 *
 * Every source is the home's own record: the placements and the bindings, the
 * chat's agent, the computer's live connection and latest status, the agent's
 * home there as its `agents.sync` answer named it, the agent's level read
 * from the agent's home on this home, and a task's turn's task and task run
 * from the home's task store. Nothing a computer reports decides a level
 * (O7). An agent computer composes none of it: its runs are its home's.
 *
 * @module startup/computers/remote-hand-over
 */
import type { Db } from '@dorkos/db';
import type { RuntimeCapabilities, TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { READ_ONLY_LEVEL, levelOfMode } from '@dorkos/shared/permission-semantics';
import { parseDorkReference } from '@dorkos/shared/dork-ref';
import { hostRefOf } from '@dorkos/shared/space-computers';
import type { AgentFactsPort } from '@dorkos/shared/agent-facts';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import type { Task, TaskRun } from '@dorkos/shared/types';
import { FORWARDING_RUNTIME_PREFIX } from '@dorkos/shared/wire/reads';
import type { TurnPromptBlocks } from '@dorkos/shared/wire/turns';
import { logger } from '../../lib/logger.js';
import type { ServerRole } from '../../lib/server-role.js';
import { serverRolePolicy } from '../compose/role-policy.js';
import {
  computerConnection,
  forwardingRuntimes,
  homeComputers,
} from '../../services/core/hub-relay/index.js';
import {
  ComputerFaces,
  installComputerFaces,
} from '../../services/core/hub-relay/remote-face/computer-faces.js';
import {
  buildPromptBlocks,
  type PromptBlockFacts,
  type PromptBlocksFor,
} from '../../services/core/hub-relay/remote-face/prompt-blocks.js';
import {
  HomeRules,
  type RulesChannel,
} from '../../services/core/hub-relay/rules-copy/home-rules.js';
import {
  RemoteRunRules,
  installRemoteRunRules,
  type RemoteRunInputs,
} from '../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import { resolveAgentHome } from '../../services/core/agent-identity/agent-home.js';
import { toolsHeldInAMarkedTurn } from '../../services/core/capabilities/catalog/tool-visibility.js';
import { withBoundNow } from '../../services/core/turn-power/carry-on-ceiling.js';
import { hasMarks, marksForTurn } from '../../services/core/turn-power/turn-marks.js';
import { buildTurnRules } from '../../services/core/turn-power/turn-rules/builder.js';
import { chatFactsOf, sessionAgentNow } from '../../services/core/agent-identity/session-agent.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { resolveAgentIdForPath } from '../../services/mesh/agent-path-lookup.js';
import { agentPause } from '../../services/mesh/pause/agent-pause.js';
import { getRunRecord } from '../../services/runs/index.js';
import type { RemoteStartDeps } from '../../services/runs/effects/handlers/start-remote.js';
import { ChatComputerBindings } from '../../services/runs/remote-runs/chat-bindings.js';
import { RemoteChatQueue } from '../../services/runs/remote-runs/remote-chat-queue.js';
import { sendLateStop } from '../../services/runs/remote-runs/late-stops.js';
import { remoteRunLeases } from '../../services/runs/remote-runs/remote-lease.js';
import {
  keepRunBounds,
  runBoundsOf,
  runMarksOf,
} from '../../services/runs/remote-runs/run-bounds.js';
import { createRunBackgroundWork } from '../../services/runs/run-background-work.js';
import { stopRemoteRun } from '../../services/runs/remote-runs/remote-run-face.js';
import { installAfterEndStop } from '../../services/runs/turn-levels/after-end-stops.js';
import {
  installRunMarkKeeper,
  installRunMarkRaised,
} from '../../services/runs/turn-levels/run-marks.js';
import { createRunRulesVersion } from '../../services/runs/rules-version/run-rules-version.js';
import { PendingAnswers } from '../../services/runs/wire-receipts/pending-answers.js';
import { resolveAgentLaunchLevel } from '../../services/session/resolution/agent-launch-level.js';
import { everyIdOf } from '../../services/session/resolution/session-key-registry.js';
import { sessionAgentFacts } from '../../services/session/turn-port/agent-facts.js';
import { getComputerTurnPort } from '../../services/session/turn-port/index.js';
import { turnTrustOf } from '../../services/session/turn-port/intents/command-intent-launch.js';
import type { TaskStore } from '../../services/tasks/task-store.js';
import type { ServerRefs } from '../server-refs.js';
import { remoteComputerStateOf, wireComputerReads } from '../space-computers.js';
import { turnToolList } from '../runtimes/turn-tool-list.js';
import { localExtensionSource } from './extension-starts.js';
import { keepChatMarks, keepRunMarksOnChat, withChatMark } from './remote-chat-marks.js';
import { noteRemoteStart } from './remote-clean-turn.js';
import { RemoteRulesRestore } from './remote-rules-restore.js';
import { remoteRenewals, stopBackground } from './remote-renewals.js';
import { RemoteLivenessLines } from './remote-liveness.js';
import { installRemoteTurnEnd, recordBackgroundCopy, remoteTurnEnd } from './remote-turn-end.js';
import { composeRemoteRunControls, recordUnusedAnswer } from './remote-run-controls.js';
import { composeRemotePauses } from './remote-pauses.js';

/** How often a remote run's line is looked at again, so an absence shows. */
const LIVENESS_CHECK_MS = 30_000;

/** A run the home still counts as live. */
const LIVE = new Set(['starting', 'started', 'running']);

/**
 * Where the agent's level is read from, beside the runtime's modes.
 *
 * @internal Exported for testing.
 */
export interface HomeLevelSources {
  /** The agent's home on this home, or `undefined` when Mesh does not know it. */
  agentPath(agentId: string): string | undefined;
  /**
   * The agent's own runtime for a run (`claude-code`, never the forwarding
   * runtime the chat is bound to here): the chat binding's runtime type, else
   * the agent's configured runtime, or `null` when neither names one.
   */
  runtimeOf(sessionId: string, agentId: string): string | null;
  /** A runtime's declared capabilities, or `undefined`; the runtime registry's by default. */
  capabilitiesOf?: (type: string) => RuntimeCapabilities | undefined;
  /** The agent's level on a runtime; the server's own reader by default. */
  readLevel?: typeof resolveAgentLaunchLevel;
}

/** A runtime's capabilities from this home's runtime registry. */
function registeredCapabilities(type: string): RuntimeCapabilities | undefined {
  return runtimeRegistry.has(type) ? runtimeRegistry.get(type).getCapabilities() : undefined;
}

/**
 * The agent's level for one remote run, as this home reads it: from the
 * agent's home here, through the modes of the agent's own runtime as this home
 * registers it. A forwarding runtime declares no modes and no config section,
 * so it is never the one read through.
 *
 * It fails closed: a level that cannot be read holds the run to the strictest
 * level, read only and always asking, never the runtime's default. That is no
 * home, no runtime, a runtime that declares no modes (a forwarding one
 * included), a read that throws, a stop set with no mode for it, and a mode
 * the runtime does not declare. Nothing configured anywhere is no bound, as
 * for a chat on this Mac.
 *
 * @param sources - The agent's home, its runtime and the level reader.
 * @param inputs - The run's inputs.
 * @internal Exported for testing.
 */
export async function homeLevelOf(
  sources: HomeLevelSources,
  inputs: Pick<RemoteRunInputs, 'agentId' | 'sessionId'>
): Promise<TurnPermissionLevel | null> {
  const agentPath = sources.agentPath(inputs.agentId);
  const type = sources.runtimeOf(inputs.sessionId, inputs.agentId);
  const capabilities =
    type === null || type.startsWith(FORWARDING_RUNTIME_PREFIX)
      ? undefined
      : (sources.capabilitiesOf ?? registeredCapabilities)(type);
  if (agentPath === undefined || capabilities === undefined) return READ_ONLY_LEVEL;
  if (capabilities.permissionModes.values.length === 0) return READ_ONLY_LEVEL;
  try {
    const read = sources.readLevel ?? resolveAgentLaunchLevel;
    const { stop, mode } = await read({ agentPath, capabilities });
    if (mode === undefined) return stop === null ? null : READ_ONLY_LEVEL;
    return levelOfMode(capabilities.permissionModes, mode) ?? READ_ONLY_LEVEL;
  } catch {
    return READ_ONLY_LEVEL;
  }
}

/**
 * The task and task run a task's turn is for, from the home's task store: a
 * task's start carries its task settings and names its task run as its
 * `originRef` (`dork:run:<id>`, `task-turns.ts`). `undefined` for any other
 * start, or a run the store no longer knows: that start carries no task frame.
 *
 * @param store - The home's task store, while it is open.
 * @param request - The start.
 * @internal Exported for testing.
 */
export function taskOfStart(
  store: Pick<TaskStore, 'getRun' | 'getTask'> | undefined,
  request: Pick<TurnStartRequest, 'task' | 'originRef'>
): { task: Task; run: TaskRun } | undefined {
  if (store === undefined || request.task === undefined) return undefined;
  const ref = parseDorkReference(request.originRef, 'run');
  if (!ref.ok) return undefined;
  const run = store.getRun(ref.value.id);
  const task = run === null ? null : store.getTask(run.scheduleId);
  return run !== null && task !== null ? { task, run } : undefined;
}

/**
 * A start as it goes to another computer, with the task it is for. A task's
 * frame rides once, in `blocks.taskAppend`: the scheduler's own copy of it in
 * `systemPromptAppend` (the frame alone, `taskTurnOpts` and the relay's task
 * path) is left off. A start whose task the store does not know goes as it is,
 * so its frame still rides once. This Mac's own starts never come here.
 *
 * @param store - The home's task store, while it is open.
 * @param request - The start.
 * @internal Exported for testing.
 */
export function remoteTaskStart(
  store: Pick<TaskStore, 'getRun' | 'getTask'> | undefined,
  request: TurnStartRequest
): { request: TurnStartRequest; task?: { task: Task; run: TaskRun } } {
  const task = taskOfStart(store, request);
  if (task === undefined) return { request };
  const { systemPromptAppend: _frame, ...sent } = request;
  return { request: sent, task };
}

/**
 * The agent's own runtime for a remote run, whose modes this home declares:
 * the chat binding's runtime type, else the agent's configured runtime, else
 * `null`. Never the chat's forwarding runtime (`session_metadata.runtime`),
 * which declares no modes.
 *
 * @param bindingOf - The chat's binding to another computer, if any.
 * @param configuredOf - The agent's configured runtime, as Mesh knows it.
 * @internal Exported for testing.
 */
export function agentRuntimeOf(
  bindingOf: (sessionId: string) => { readonly runtimeType: string } | undefined,
  configuredOf: (agentId: string) => string | undefined
): HomeLevelSources['runtimeOf'] {
  return (sessionId, agentId) => bindingOf(sessionId)?.runtimeType ?? configuredOf(agentId) ?? null;
}

/**
 * What a remote run's rules are built from, from its start. Its marks are
 * merged as a Mac's turn merges them (`turnTrustOf`, then `marksForTurn`): the
 * bound's own, the marks it carries, and its origin's, so a turn marked by
 * what started it is signed marked.
 *
 * @param request - The start, which names its agent.
 * @param computerId - The computer it goes to.
 * @internal Exported for testing.
 */
export function remoteRunInputsOf(request: TurnStartRequest, computerId: string): RemoteRunInputs {
  const marks = marksForTurn({
    ...turnTrustOf(request),
    ...(request.continuationHold ? { continuationHold: true as const } : {}),
  });
  return {
    computerId,
    sessionId: request.sessionId,
    agentId: request.agentId!,
    ...(request.permissionCeiling ? { permissionCeiling: request.permissionCeiling } : {}),
    ...(hasMarks(marks) ? { marks } : {}),
    ...(request.unattended ? { unattended: true } : {}),
  };
}

/**
 * A start as this home sends it: a turn that carries its chat on takes the chat's bound as it is
 * now, here, where the chat's record is. The other computer has none to read, so `continues`
 * never crosses.
 *
 * @param request - The start.
 * @internal Exported for testing.
 */
export function boundAtHome(request: TurnStartRequest): TurnStartRequest {
  const { continues: _read, ...sent } = withBoundNow(request.sessionId, request);
  return sent as TurnStartRequest;
}

/**
 * A remote start's prompt blocks, built when it is sent: the agent's home and
 * manifest as the home's facts port reads them now, so a manifest that turns
 * memory off (`conventions.memory: false`) sends none, as a Mac's turn renders
 * none; an agent the port cannot read sends no memory either.
 *
 * @param facts - The home's agent facts port.
 * @param turn - The start, the computer it goes to, the placement read and its task.
 * @internal Exported for testing.
 */
export async function remoteStartBlocks(
  facts: Pick<AgentFactsPort, 'get'> & PromptBlockFacts,
  turn: Omit<PromptBlocksFor, 'agentHome' | 'manifest' | 'task'> & {
    readonly task?: PromptBlocksFor['task'];
  }
): Promise<TurnPromptBlocks> {
  const agentId = turn.request.agentId;
  const agent = agentId === undefined ? null : await facts.get(agentId).catch(() => null);
  const { task, ...rest } = turn;
  return buildPromptBlocks(facts, {
    ...rest,
    ...(agent ? { agentHome: agent.home, manifest: agent.manifest } : {}),
    ...(task ? { task } : {}),
  });
}

/** The computer's live connection while it is present, or `null`. */
function liveChannel(computerId: string): RulesChannel | null {
  return homeComputers.present(computerId) ? computerConnection(computerId) : null;
}

/** Whether the home still counts a run as live. */
function isLiveRun(runId: string): boolean {
  const status = getRunRecord()?.store.get(runId)?.status;
  return status !== undefined && LIVE.has(status);
}

/**
 * The home's rules copies for remote runs: `HomeRules` signing over the kept
 * rules, renewed in each status answer and pushed again on an agent change.
 *
 * @param db - The machine store.
 * @param levels - Where the agent's level is read from.
 */
function composeRules(db: Db, levels: HomeLevelSources): { home: HomeRules; kept: RemoteRunRules } {
  let home: HomeRules | null = null;
  const kept = new RemoteRunRules({
    build: (input) =>
      buildTurnRules({
        ...input,
        chatIds: everyIdOf(input.sessionId),
        heldTools: toolsHeldInAMarkedTurn(),
      }),
    rules: () => home!,
    channel: liveChannel,
    levelOf: (_runId, inputs) => homeLevelOf(levels, inputs),
    toolsOf: async (inputs) => {
      const home = levels.agentPath(inputs.agentId);
      return home ? turnToolList(resolveAgentHome(home), inputs.sessionId) : undefined;
    },
    // A pause rides each live run's copy as `paused: true` (W19).
    paused: (agentId) => agentPause()?.isPaused(agentId) !== undefined,
  });
  home = new HomeRules({
    builder: { rules: (run) => kept.rulesOf(run) },
    versions: createRunRulesVersion(db),
  });
  const rules = home;
  // A status answer renews only copies of runs still live, or in their background phase
  // after their turn (W17); any other ended run's copy is dropped first.
  const spared = (runId: string) =>
    isLiveRun(runId) || rules.views.live(runId)?.run.phase === 'background';
  homeComputers.setRenewals(remoteRenewals({ home, prune: () => kept.prune(spared) }));
  rules.onBackground(recordBackgroundCopy);
  installAfterEndStop(stopBackground(rules, liveChannel));
  installRunMarkKeeper(keepRunMarksOnChat);
  installRunMarkRaised((runId) => {
    void kept.marksRaised(runId, { outsider: true }).catch((error: unknown) => {
      logger.warn('[SpaceComputers] could not send a marked run its stricter rules', {
        error: (error as Error).name,
      });
    });
  });
  installRemoteRunRules(kept);
  return { home, kept };
}

/**
 * The remote hand-over for this home, or `undefined` on an agent computer.
 *
 * @param db - The machine store.
 * @param refs - The server's live references, for Mesh and the task store, read at call time.
 * @param role - This server's role.
 */
function remoteHandOver(
  db: Db,
  refs: Pick<ServerRefs, 'meshCore' | 'taskStore'>,
  role: ServerRole = serverRolePolicy().role
): RemoteStartDeps | undefined {
  if (role === 'agent-computer') return undefined;
  const computers = wireComputerReads(db);
  const bindings = new ChatComputerBindings(db);
  const keptAnswers = new PendingAnswers(db);
  const rules = composeRules(db, {
    agentPath: (agentId) => refs.meshCore?.getProjectPath(agentId),
    runtimeOf: agentRuntimeOf(
      (sessionId) => bindings.get(sessionId),
      (agentId) => refs.meshCore?.get(agentId)?.runtime
    ),
  });
  const faces = new ComputerFaces(
    getComputerTurnPort,
    () => null,
    (computerId) => ({
      channel: () => liveChannel(computerId),
      latest: () => homeComputers.reports.latest(computerId)?.runs ?? null,
      rules: rules.home,
      hostId: () => computers.hostOfChannel(computerId),
      cards: () => forwardingRuntimes.nativeCards,
      kept: () => keptAnswers,
      unused: (answer) => recordUnusedAnswer(hostRefOf(answer.hostId), answer.runId),
    })
  );
  installComputerFaces(faces);
  composeRemoteRunControls(computers, faces, rules.home);
  // After this home restarts, each run a computer still holds gets its copy again (W17).
  const restore = new RemoteRulesRestore({
    runs: { get: (runId) => getRunRecord()?.store.get(runId) },
    kept: rules.kept,
    home: rules.home,
    channel: liveChannel,
    latest: (computerId) => homeComputers.reports.latest(computerId)?.runs ?? null,
    hostOfChannel: (computerId) => computers.hostOfChannel(computerId),
    boundsOf: (runId) => {
      const store = getRunRecord()?.store;
      return store ? runBoundsOf(store.frozen, runId) : undefined;
    },
  });
  homeComputers.onReport((computerId) => void restore.statusApplied(computerId));
  // A remote turn's end signs its background copy, or drops it (W17, G13).
  const channelOfHost = (hostRef: string) => {
    const channel = computers.channelOf(hostRef);
    return channel === null ? null : liveChannel(channel);
  };
  installRemoteTurnEnd(
    remoteTurnEnd({
      home: rules.home,
      kept: rules.kept,
      channelOf: channelOfHost,
      bootOf: (hostRef) => {
        const channel = computers.channelOf(hostRef);
        return channel === null ? null : (homeComputers.reports.latest(channel)?.bootId ?? null);
      },
      itemsOf: (runId) => {
        const store = getRunRecord()?.store;
        return store ? createRunBackgroundWork(db, store).itemsOf(runId) : [];
      },
      marksOf: (runId) => {
        const store = getRunRecord()?.store;
        return store ? runMarksOf(store.frozen, runId) : undefined;
      },
    })
  );
  // A live run's line follows what the home hears of its computer (W17, `isLive`).
  const lines = new RemoteLivenessLines(() => getRunRecord()?.store);
  homeComputers.onReport(() => lines.check());
  setInterval(() => lines.check(), LIVENESS_CHECK_MS).unref();
  composeRemotePauses({
    computers,
    rules: rules.home,
    channel: liveChannel,
    onReport: (listener) => homeComputers.onReport(listener),
    bootOf: (computerId) => homeComputers.reports.latest(computerId)?.bootId,
    steady: () => homeComputers.clock.steady(),
  });
  const placementOf = (agentId: string) => {
    const placed = computers.placedOn(agentId);
    if (!placed) return null;
    const hostId = placed.hostRef;
    // A computer with no channel yet is away: its runs wait, never run here.
    return { hostId, computerId: computers.channelOf(hostId) ?? hostId };
  };
  return {
    queue: new RemoteChatQueue(db),
    leases: remoteRunLeases,
    stopRun: stopRemoteRun,
    sendLateStop,
    bindings,
    bindingOf: (sessionId) => bindings.get(sessionId),
    boundHere: (sessionId) => {
      const runtime = chatFactsOf(db, sessionId)?.runtime;
      return !!runtime && !runtime.startsWith(FORWARDING_RUNTIME_PREFIX);
    },
    placementOf,
    computerOfHost: (hostId) => computers.channelOf(hostId),
    agentOfChat: (sessionId) =>
      bindings.get(sessionId)?.agentId ?? resolveAgentIdForPath(sessionAgentNow(sessionId)),
    bindRuntime: (sessionId, runtime) => bindings.bindRuntime(sessionId, runtime),
    // The agent's own runtime, when the computer's latest status says it runs it there.
    runtimeTypeOf: (computerId, agentId) => {
      const type = refs.meshCore?.get(agentId)?.runtime;
      const named = homeComputers.reports.latest(computerId)?.runs.runtimes ?? [];
      return type !== undefined && named.some((runtime) => runtime.type === type) ? type : null;
    },
    homeOnComputer: (computerId, agentId) => {
      const placed = computers.placedOn(agentId);
      if (!placed || computers.channelOf(placed.hostRef) !== computerId) return null;
      return placed.homePath;
    },
    stateOf: remoteComputerStateOf,
    faceFor: (computerId) => {
      const face = faces.for(computerId);
      if (face?.kind !== 'remote') throw new Error('This computer has no remote face.');
      return face.face;
    },
    startOf: (run, asked, computerId) => {
      const request = boundAtHome(asked);
      const agentId = request.agentId!;
      const facts = sessionAgentFacts();
      const inputs = withChatMark(asked, remoteRunInputsOf(request, computerId));
      // First, as it throws when it cannot be kept: nothing is sent then.
      keepChatMarks(request.sessionId, inputs.marks ?? {});
      rules.kept.keep(run.id, inputs);
      noteRemoteStart(asked);
      // Kept on the row, so a copy signed again after a restart is never looser (W17).
      keepRunBounds(
        getRunRecord()!.store.frozen,
        run.id,
        {
          ...(inputs.permissionCeiling ? { permissionCeiling: inputs.permissionCeiling } : {}),
          ...(inputs.unattended ? { unattended: true } : {}),
        },
        {
          ...(inputs.marks?.outsider ? { outsider: true as const } : {}),
          ...(inputs.marks?.teammate ? { teammate: inputs.marks.teammate } : {}),
        }
      );
      const { request: sent, task } = remoteTaskStart(refs.taskStore, request);
      return {
        request: sent,
        promptFacts: facts.promptFacts(),
        // Built when the start is sent: the agent's level read then, before its copy is signed.
        blocks: async () => {
          await rules.kept.readLevel(run.id);
          const placement = (id: string) => placementOf(id)?.computerId ?? null;
          return remoteStartBlocks(facts, {
            request: sent,
            computerId,
            placement,
            ...(task ? { task } : {}),
          });
        },
        copy: { computerId, agentId, runId: run.id, sessionId: request.sessionId, phase: 'turn' },
      };
    },
  };
}

/**
 * What the run record's starts read on this server: a mini app's starts
 * (`localExtensionSource`) and the hand-over to other computers.
 *
 * @param db - The machine store.
 * @param refs - The server's live references, for Mesh and the task store.
 */
export function runStartSources(db: Db, refs: Pick<ServerRefs, 'meshCore' | 'taskStore'>) {
  return { extensionStarts: localExtensionSource(db), remote: remoteHandOver(db, refs) };
}
