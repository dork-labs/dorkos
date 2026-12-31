/**
 * How a pump's process is booted, and how the next dispatch decides whether it
 * may ride the one already running (spec `persistent-session-runtime` §4.5,
 * task 3.10).
 *
 * This is the launcher side of the pump seam. `SessionPump` is handed a live
 * query and never sees an `Options` object, so everything a launch is PINNED to
 * is resolved here — by the same `resolveLaunch` the resume-per-message path
 * uses, which is what makes the fingerprint comparison meaningful rather than a
 * comparison of one code path against itself.
 *
 * ## The plan is per DISPATCH, the launch is per PROCESS
 *
 * Every dispatch resolves a full plan: what it WOULD launch with today. Most of
 * them then ride a process that already exists, and the plan is spent only on
 * {@link decideProcessReuse}. The launch reads the plan of whichever dispatch
 * happened to find no process — which is why the launcher takes a getter rather
 * than a plan: the pump decides when to boot, inside `pump.dispatch`, and the
 * caller has already parked the current plan by then.
 *
 * ## `resuming` is deliberately not read
 *
 * {@link PumpLaunchInput.resuming} tells a launcher that this boot is a crash
 * recovery. It is not consulted, and that is the correct answer rather than an
 * omission: `resolveLaunch` sets `resume` from `session.hasStarted`, which is
 * already true for any session that has produced a turn — so a recovery
 * launch resumes for exactly the same reason, and by exactly the same code, as
 * every other launch of a started conversation. Branching on `resuming` would
 * add a second way to spell one decision.
 *
 * @module services/runtimes/claude-code/sessions/pump-launch
 */
import nodePath from 'node:path';
import type { Options, Query } from '@anthropic-ai/claude-agent-sdk';
import type { QueuedWaitingOn, StreamEvent } from '@dorkos/shared/types';
import { SESSIONS } from '../../../../config/constants.js';
import { logger } from '../../../../lib/logger.js';
import type { AgentSession } from '../agent-types.js';
import { fireLaunchProbes } from '../messaging/launch-probes.js';
import { noteLaunchedAppend } from '../messaging/turn-context/turn-context-record.js';
import { launchQuery } from '../sdk/launch-query.js';
import { startHeavyJobsProcess } from '../tool-gate/load-gate-hook.js';
import { processEnded, processStarted } from '../../shared/references/process-token-port.js';
import type { MessageSenderOpts, ResolvedLaunch } from '../messaging/message-sender-shared.js';
import { captureLaunchFingerprint } from './launch-fingerprint.js';
import type { DispatchDecision, LaunchFingerprint } from './launch-fingerprint.js';
import {
  applyLiveChanges,
  MCP_SERVERS_UNKNOWN,
  prepareDispatch,
  type LiveChangeOptions,
} from './launch-live-settings.js';
import type {
  PumpControlQuery,
  PumpLauncher,
  PumpQuery,
  SessionPumpOptions,
  Quietness,
} from './session-pump-contract.js';
import { createTrackedSpawn } from './tracked-spawn.js';
import { holdChatProcess } from './processes/chat-processes.js';
import { sharedWarmProcessLedger } from './warm-process-ledger.js';
import { validatedRecoveryRoute } from '../messaging/launch/required-launch.js';
import { isCreditsClaudeRoot } from '../credits-root.js';
import { claudeConfigDirEnv } from '../claude-config-dir.js';

type RecoveryRoute = ReturnType<typeof validatedRecoveryRoute>;

/** What one dispatch resolved: the turn's message, and the launch behind it. */
export interface PumpLaunchPlan {
  toolTurnOwner?: AgentSession['connectorTurn'];
  toolTurnSettings?: ResolvedLaunch['toolTurnSettings'];
  /** The working directory this turn runs in — the gate's value and the launch's. */
  effectiveCwd: string;
  /** The message as it reaches the model, context bag prepended (ADR-0273). */
  enrichedContent: string;
  /** The SDK `origin` for words that did not come from the owner typing (`message-origin.ts`). */
  origin?: ResolvedLaunch['origin'];
  /** The mesh agent this directory hosts, for `last_seen` stamping. */
  meshAgentId: string | undefined;
  /** Events the turn must yield before any SDK output. */
  statusEvents: StreamEvent[];
  /** The save a credits swap owes once its notice is delivered (DOR-2636). */
  substitution?: NonNullable<ResolvedLaunch['substitution']>;
  /** Carry the launch's credits checks through a warm dispatch too. */
  credits?: ResolvedLaunch['credits'];
  /** Exactly the options a launch for this dispatch would use. */
  sdkOptions: Options;
  /** What such a launch would be pinned to. */
  fingerprint: LaunchFingerprint;
}

/**
 * The plan a turn's dispatch hands the pump, from what the shared resolver
 * worked out for it.
 *
 * @param resolved - The resolver's answer for this turn.
 * @param effectiveCwd - The working directory the turn runs in.
 */
export function pumpLaunchPlanOf(
  resolved: ResolvedLaunch,
  effectiveCwd: string,
  toolTurnOwner?: AgentSession['connectorTurn']
): PumpLaunchPlan {
  return {
    toolTurnOwner,
    toolTurnSettings: resolved.toolTurnSettings,
    effectiveCwd,
    enrichedContent: resolved.enrichedContent,
    ...(resolved.origin ? { origin: resolved.origin } : {}),
    meshAgentId: resolved.meshAgentId,
    statusEvents: resolved.statusEvents,
    ...(resolved.substitution ? { substitution: resolved.substitution } : {}),
    ...(resolved.credits && { credits: resolved.credits }),
    sdkOptions: resolved.sdkOptions,
    fingerprint: captureLaunchFingerprint(resolved.launch),
  };
}

/** What a launcher tells its pump's owner. */
export interface PumpLaunchCallbacks {
  /** A process started, and what it was launched with. */
  onLaunched: (live: Query, fingerprint: LaunchFingerprint, route?: RecoveryRoute) => void;
  /** That process did not answer for its external MCP servers in time. */
  onServersNotHeld: (live: Query) => void;
}

/** The slot a pump's owner keeps its live process and what it holds in. */
interface LiveProcessSlot {
  live: Query | undefined;
  fingerprint: LaunchFingerprint | undefined;
  recoveryRoute?: RecoveryRoute;
  recoveryBilling?: { sessionId: string; root: string; perToken: boolean };
}

/**
 * The callbacks that keep a slot current. A late answer about a process that has
 * since been replaced or has died changes nothing.
 *
 * @param slot - Where the owner keeps its live process.
 */
export function pumpLaunchCallbacks(slot: LiveProcessSlot): PumpLaunchCallbacks {
  return {
    onLaunched: (live, fingerprint, route) => {
      slot.live = live;
      slot.fingerprint = fingerprint;
      slot.recoveryRoute = route;
      slot.recoveryBilling = undefined;
    },
    onServersNotHeld: (live) => {
      if (slot.live !== live || slot.fingerprint === undefined) return;
      slot.fingerprint = {
        ...slot.fingerprint,
        live: { ...slot.fingerprint.live, mcpServers: MCP_SERVERS_UNKNOWN },
      };
    },
  };
}

/**
 * A persistent process is starting with `options`, for `chatId`. Its identity
 * token names that chat from now (DOR-5264): a token minted for a turn that
 * rode a warm process reaches no process and names nothing. What it holds is
 * given back when THIS process exits, never when another process of its chat
 * does: its heavy-job slots (DOR-4209) and its hold on the token's chat, so a
 * restart's new process keeps its own however late the old one's exit lands.
 * Never throws.
 *
 * @param options - The options the process is launched with.
 * @param chatId - The chat it runs.
 * @returns What to call when this process exits.
 * @internal Exported for testing.
 */
export function startLaunchedProcess(
  options: Pick<Options, 'hooks' | 'env'>,
  chatId: string
): () => void {
  const releaseHeavyJobs = startHeavyJobsProcess(options);
  processStarted(options.env, chatId);
  return () => {
    releaseHeavyJobs();
    processEnded(options.env);
  };
}

/**
 * Build the launcher for one session's pump.
 *
 * The returned function boots the process around the pump's held prompt and
 * hands the live query back to the caller, which is what every control path
 * that already exists — Stop, a live model change, a permission-mode switch —
 * eventually reaches. It does NOT publish that query on the session itself; see
 * the note in the body for why a process is not a turn.
 *
 * @param session - The session whose process this launches
 * @param opts - The runtime's ports, for the per-process capability probes
 * @param currentPlan - Reads the plan of the dispatch that triggered the boot
 * @param callbacks - Told what the new process is and what it holds, so the next
 *   dispatch has something to compare against and the turn has something to arm
 *   `session.activeQuery` with
 */
export function createPumpLauncher(
  session: AgentSession,
  opts: MessageSenderOpts,
  currentPlan: () => PumpLaunchPlan,
  callbacks: PumpLaunchCallbacks
): PumpLauncher {
  return ({ sessionId, prompt }): PumpQuery => {
    const plan = currentPlan();
    const root = plan.fingerprint.account.root;
    // The plan was read before this launch waited for a warm slot, and a
    // person can mark its folder never-use in that wait (DOR-3418). Asked
    // again here, so no process starts on a folder already excluded:
    // `claudeConfigDirEnv` refuses one, as it did when the plan was resolved.
    claudeConfigDirEnv(root);
    const route = validatedRecoveryRoute(
      root,
      isCreditsClaudeRoot(root),
      plan.sdkOptions.env ?? {},
      { cwd: plan.effectiveCwd, settings: plan.sdkOptions.settings }
    );
    // The one option this path adds to the resolved plan, and the reason it is
    // added HERE rather than in the shared resolver: only a persistent process
    // can be orphaned by a server that dies without running its shutdown, so
    // only a persistent process is written into the ledger the next boot sweeps
    // (DOR-1310). The resume-per-message path keeps the SDK's own spawn. The
    // same seam sees this process start and end, however it ends, and gives
    // back the heavy-job slots it held, and only its own: a recovery boot reuses
    // this plan, and the old process's exit can land after the new one started
    // (DOR-4209). A dead process runs no hook, so nothing else would.
    const live = launchQuery({
      prompt,
      options: {
        ...plan.sdkOptions,
        spawnClaudeCodeProcess: createTrackedSpawn(sharedWarmProcessLedger(), (pid) => {
          const ended = startLaunchedProcess(plan.sdkOptions, sessionId);
          const gone = holdChatProcess(session, pid);
          return () => {
            gone();
            ended();
          };
        }),
      },
      session,
      // What this subprocess supports, asked once per PROCESS, once its servers
      // are handed over — the same probes the resume path fires, for the same
      // reason. Skipping them here would leave a warm session's model cache, MCP
      // snapshot, command palette and subagent list empty for as long as it
      // stayed warm.
      afterServers: (running) =>
        fireLaunchProbes(running, opts, { sessionId, sdkOptions: plan.sdkOptions }),
      // What it holds is not known, so the next dispatch sends its list again.
      onServersNotHeld: (running) => callbacks.onServersNotHeld(running),
    });
    // Deliberately NOT `session.activeQuery = live` here. That field means "a
    // turn is in flight" to every consumer in this runtime — `interruptQuery`
    // escalates to `close()` when `interrupt()` rejects, which on a warm idle
    // process destroys a healthy subprocess and marks the session crashed. A
    // process is not a turn, so the field is armed and disarmed by the pump's
    // own `running` edge instead (`persistent-dispatch.ts`).
    callbacks.onLaunched(live, plan.fingerprint, route);
    // The append this process now holds, for every turn's context record.
    noteLaunchedAppend(session, plan.sdkOptions);
    logger.debug('[pump-launch] booted a persistent process', {
      sessionId,
      cwd: plan.effectiveCwd,
      resume: session.hasStarted ? session.sdkSessionId : 'N/A',
    });
    return live;
  };
}

/**
 * Keep the account-health seam beside the launcher that pins that account.
 *
 * @param session - The session whose process this launches
 * @param opts - The runtime's ports
 * @param currentPlan - Reads the plan of the dispatch that triggered the boot
 * @param slot - Where the pump's owner keeps its live process
 */
export function createPumpLaunchOptions(
  session: AgentSession,
  opts: MessageSenderOpts,
  currentPlan: () => PumpLaunchPlan,
  slot: LiveProcessSlot
): Pick<SessionPumpOptions, 'launch' | 'credentialAccountRoot' | 'accountRoot' | 'validateLaunch'> {
  return {
    validateLaunch: () => currentPlan().credits?.checkCredential(),
    launch: createPumpLauncher(session, opts, currentPlan, pumpLaunchCallbacks(slot)),
    credentialAccountRoot: () =>
      session.launchedPerToken ? undefined : session.launchedAccountRoot,
    accountRoot: () => session.launchedAccountRoot ?? session.accountRoot,
  };
}

/** What a dispatch must do to the live process before its turn can open. */
export type ProcessReuse =
  /** Nothing: the process was launched with these values. */
  | { action: 'ride' }
  /**
   * Move the live process onto new values first — awaited, never fired blind.
   *
   * `apply` ANSWERS with the fingerprint to store for the process, because only
   * the call knows it: a setter that is refused or goes unanswered inside its
   * bound leaves its pin where it was (DOR-1301), and storing what the dispatch
   * wanted would leave DorkOS believing a stale process is current.
   */
  | { action: 'adjust'; apply: (query: PumpControlQuery) => Promise<LaunchFingerprint> }
  /**
   * Replace the process: a pin the SDK cannot set live has moved. `changed`
   * names the pins, so a held message can say what the switch is for.
   */
  | { action: 'replace'; reason: string; changed: readonly string[] };

/**
 * May this dispatch ride the process already running, and what has to change
 * first?
 *
 * A first launch is deliberately unmodeled by {@link prepareDispatch} — there is
 * no live fingerprint to compare against — so that case is answered here, before
 * the comparison, rather than by handing the comparator a fabricated baseline.
 *
 * @param live - What the running process was launched with, or `undefined` when
 *   this session holds no process yet
 * @param wanted - What this dispatch would launch with today
 * @param options - Whether a plugin reload on this dispatch may wait for a
 *   cheaper moment rather than rebuild the conversation's prompt cache
 */
export function decideProcessReuse(
  live: LaunchFingerprint | undefined,
  wanted: LaunchFingerprint,
  options?: LiveChangeOptions
): ProcessReuse {
  // Nothing is running, so nothing can be stale. The launch that follows IS the
  // pinning event, and its fingerprint becomes the baseline.
  if (live === undefined) return { action: 'ride' };
  const decision: DispatchDecision = prepareDispatch(live, wanted);
  if (decision.action === 'relaunch') {
    return { action: 'replace', reason: decision.reason, changed: decision.changed };
  }
  if (decision.liveChanges.length === 0) return { action: 'ride' };
  return {
    action: 'adjust',
    apply: async (control) => (await applyLiveChanges(control, decision, options)).fingerprint,
  };
}

/**
 * What a held message shows the person: what is running, and what the restart
 * is for (spec `warm-process-lifecycle` D2a, DOR-2065).
 *
 * @param busy - What the process is doing
 * @param changed - The pins that moved
 * @param effectiveCwd - Where the message would run
 */
export function waitingOnFor(
  busy: Extract<Quietness, { quiet: false }>,
  changed: readonly string[],
  effectiveCwd: string
): QueuedWaitingOn {
  return {
    reason: 'background-work',
    holding: { agents: busy.holding.agents, shells: busy.shells, other: busy.holding.other },
    because: busy.because,
    pins: [...changed],
    ...(changed.includes('cwd') ? { targetFolderName: nodePath.basename(effectiveCwd) } : {}),
    since: busy.busySince,
    releaseAt: busy.busySince + SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS,
  };
}
