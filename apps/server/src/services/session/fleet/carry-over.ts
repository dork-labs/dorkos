/**
 * Carry a limited session's work over to a new session on another account
 * (spec `claude-account-fleet` D9, "Carry-over").
 *
 * The new session runs in the source session's folder (and for its agent), on
 * the chosen account, on the source's runtime. Its settings row is written
 * first with the source's model, effort and permission mode, so it has no more
 * power than the session it continues; it starts under the `account-handoff`
 * origin, which seeds nothing of its own. On ANOTHER runtime (an account the
 * advisor offered there), the target runtime picks its own model and effort,
 * and the mode is the source's trust stop capped at `act`
 * (`carry-over-power.ts`).
 *
 * An automatic carry-over (the advisor's `auto` plan, fired by core) has
 * nobody watching: it runs unattended and counts against the launch cap. Its first message carries a background seed: the
 * advisor's (`carryOver`), else the default summary, which no model writes.
 * The source's plan then points at the new session, and one Activity entry
 * records who moved it, from which account to which.
 *
 * @module services/session/fleet/carry-over
 */
import { randomUUID } from 'node:crypto';
import type { MeshCore } from '@dorkos/mesh';
import { LEDGER_RUNTIMES, type LedgerRuntime } from '@dorkos/shared/account-usage';
import { logger } from '../../../lib/logger.js';
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import { recordProducer } from '../../core/record-producer/record-producer.js';
import { chatNoticeActor } from './notices/chat-notice-actor.js';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { sessionAgentFacts } from '../turn-port/agent-facts.js';
import { reportChatCarried } from '../turn-port/chat-carried.js';
import { callAdvisor, validateCarryOverSeed } from '../../core/usage/account-advisor.js';
import { getAccountUsageStore } from '../../core/usage/current-usage-store.js';
import { configReader } from '../../core/config-port.js';
import { assertAccountEligible, projectOfFolder } from '../../core/usage/account-eligibility.js';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { spaceTurns } from '@dorkos/shared/space-turn-port';
import { CarryOverError, recordsUnreadable } from './carry-over-error.js';
import { startCarriedTurn, type CarryOverTurns } from './carry-over-launch.js';
import type { RoomSessionPlacePort } from '../../workspace/room-session-place.js';
import {
  CarriedStarterTaken,
  reserveCarriedStarter,
  type CarriedStarterReservation,
} from '@dorkos/shared/turn-start-hooks';
import { gatherCarryOverSummary, runGitForSummary } from './carry-over-summary.js';
import { readChatHistory, transcriptPointer } from './chat-history-source.js';
import {
  PlanChangedError,
  cwdOf,
  limitedInfoOf,
  readStoredLimit,
  writePlan,
} from './limit-plans.js';
import type { StoredSessionLimit } from './session-limit-store.js';
import { capsFullAutonomy, carriedSettings } from './carry-over-power.js';
import { episodeKey } from './continue-in-flight.js';

/** The first message of a carried-over session when the advisor gives none (spec D9, quoted). */
export const CARRY_OVER_PROMPT =
  'Continue the work from the previous session. The background says where it stopped.';

/** The runtime whose sessions carry usage limits, and so are carried over. */
const SOURCE_RUNTIME = 'claude-code';

export { CarryOverError } from './carry-over-error.js';

/** Who moved the work: a person, the account advisor, or DorkOS's own move of an agent's chat. */
export type CarryOverActor = 'person' | 'advisor' | 'dorkos';

/** What {@link carryOverSession} needs. */
export interface CarryOverRequest {
  /** The limited session's stored limit. */
  source: StoredSessionLimit;
  /** The account to continue on. */
  targetAccountId: string;
  /** Who asked. */
  by: CarryOverActor;
  /** The new session's model, when chosen; else the source's (same runtime) or the target's default. */
  model?: string;
  /**
   * The runtime the new session runs on; the source's own when absent. The
   * caller has already checked the advisor offered the account there.
   */
  targetRuntime?: string;
  /** What starting a session needs from the app. */
  launch: {
    meshCore: MeshCore | undefined;
    roomSessionPlace: RoomSessionPlacePort | undefined;
    /** The new session's first turn's ceiling; see `CarryOverLaunchDeps.permissionCeiling`. */
    permissionCeiling?: TurnPermissionCeiling;
    /** The turn port the new chat starts through (T6e); absent on a bare server. */
    turns?: CarryOverTurns;
  };
  /** The space's id for a person's request (C6): what lets the space name them. */
  requestId?: string;
}

/**
 * What an account is called, for the summary and the Activity entry.
 *
 * @param accountId - The account, when registered.
 * @param accountPath - Its folder, when it has no id.
 * @param runtime - Its runtime; Claude Code when not given.
 */
export function accountLabelOf(
  accountId: string | null,
  accountPath: string | null,
  runtime: string = SOURCE_RUNTIME
): string {
  const store = getAccountUsageStore();
  const ledger = (LEDGER_RUNTIMES as readonly string[]).includes(runtime)
    ? (runtime as LedgerRuntime)
    : null;
  try {
    const usage = !ledger
      ? undefined
      : accountId
        ? store?.peek(ledger, [accountId])[0]
        : accountPath
          ? store?.usageAtPath(ledger, accountPath)
          : undefined;
    if (usage?.label) return usage.label;
  } catch {
    // Fall through to the plain description.
  }
  return accountId ?? 'an account that is not registered';
}

/** The seed and first message: the advisor's when valid, else the default summary. */
async function seedFor(
  source: StoredSessionLimit,
  cwd: string,
  targetAccountId: string
): Promise<{ seedContext: string; prompt: string }> {
  const answer = await callAdvisor('carryOver', await limitedInfoOf(source), targetAccountId);
  if (answer !== undefined) {
    const seed = validateCarryOverSeed(answer);
    if (seed) return { seedContext: seed.seedContext, prompt: seed.prompt ?? CARRY_OVER_PROMPT };
    logger.warn('[carry-over] the advisor’s seed was refused; using the default summary', {
      sessionId: source.sessionId,
    });
  }
  const seedContext = await gatherCarryOverSummary(
    {
      sessionId: source.sessionId,
      accountLabel: accountLabelOf(source.limit.accountId, source.accountPath),
      window: source.limit.window,
      resetsAt: source.limit.resetsAt,
      cwd,
      transcriptPath: transcriptPointer(SOURCE_RUNTIME, cwd, source.sessionId, source.accountPath),
    },
    {
      runGit: runGitForSummary,
      readHistory: () => readChatHistory(runtimeRegistry, source.sessionId, cwd),
    }
  );
  return { seedContext, prompt: CARRY_OVER_PROMPT };
}

/** The source's agent, by Mesh id and home, when Mesh still knows it as a registered agent. */
async function verifiedAgent(
  sessionId: string,
  meshCore: MeshCore | undefined
): Promise<{ id: string; path: string } | undefined> {
  // The recorded agent, else its folder's: a chat started in an agent's folder
  // from the command line records none (DOR-5038). A failed read carries none.
  const agentPath = await sessionAgentFacts()
    .ofChat(sessionId)
    .catch(() => undefined);
  if (!agentPath || !meshCore) return undefined;
  const agent = meshCore.listWithPaths().find((known) => known.projectPath === agentPath);
  return agent ? { id: agent.id, path: agentPath } : undefined;
}

/** Carried chats, declared as this module loads so boot's check sees them (R4). */
const reportCarried = carriedProducer();

/** The carry-over producer: its report, warning instead of throwing. */
function carriedProducer(): (record: ComputerRecordOf<'chat_carried_over'>) => void {
  const report = recordProducer('carry-over', ['chat_carried_over']);
  return (record) => {
    try {
      report(record);
    } catch (error) {
      logger.warn('[carry-over] a carried chat could not be recorded', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
}

/**
 * Report a carry-over for the space's Activity feed (Security's C6 ruling):
 * which chat went from which account to which, and how it was asked for. A
 * person's move names only the space's request id; the space decides who
 * asked. Never throws.
 *
 * @param entry - The move.
 */
export async function recordCarryOverActivity(entry: {
  by: CarryOverActor;
  /** The space's id for a person's request, when the door gave one. */
  requestId?: string;
  /** The advisor's extension id, when the advisor moved it. */
  advisorId?: string;
  sourceSessionId: string;
  fromAccountId: string | null;
  toAccountId: string;
  /** The runtime the new session runs on, when not the source's. */
  toRuntime?: string;
  newSessionId: string;
}): Promise<void> {
  const by = entry.by === 'person' ? 'request' : entry.by;
  reportCarried({
    kind: 'chat_carried_over',
    actor: await chatNoticeActor(entry.sourceSessionId),
    at: Date.now(),
    chatId: entry.sourceSessionId,
    toChatId: entry.newSessionId,
    fromAccountId: entry.fromAccountId,
    toAccountId: entry.toAccountId,
    ...(entry.toRuntime !== undefined ? { toRuntime: entry.toRuntime } : {}),
    by,
    ...(by === 'request' && entry.requestId !== undefined ? { requestId: entry.requestId } : {}),
    ...(by === 'advisor' && entry.advisorId !== undefined ? { advisorId: entry.advisorId } : {}),
  });
}

/** How long to wait before each retry of a pointer write that failed. */
export const POINTER_RETRY_DELAYS_MS = [1_000, 5_000] as const;

/**
 * New sessions already started for a limit episode whose source plan does not
 * point at them yet (the pointer write failed), keyed by episode. In memory
 * only, like the timers: every continue for that episode answers with this
 * session instead of starting another. Dropped once the pointer lands.
 */
const unpointed = new Map<string, string>();

/**
 * The session a carry-over already started for this episode while its source
 * plan does not point at it yet, if any.
 *
 * @param stored - The source's stored limit.
 */
export function unpointedCarryOver(stored: StoredSessionLimit): string | undefined {
  return unpointed.get(episodeKey(stored));
}

/** Forget every unpointed carry-over (shutdown and tests). */
export function clearUnpointedCarryOvers(): void {
  unpointed.clear();
}

/**
 * Try the pointer again, 1 s and then 5 s later: it is idempotent through the
 * compare-and-set, and lands over whatever plan is there unless the episode is
 * gone or already continued.
 */
function retryPointer(
  source: StoredSessionLimit,
  newSessionId: string,
  accountId: string,
  attempt = 0
): void {
  const delay = POINTER_RETRY_DELAYS_MS[attempt];
  const key = episodeKey(source);
  if (delay === undefined) {
    logger.error('[carry-over] gave up pointing the old session at the new one', {
      sourceSessionId: source.sessionId,
      newSessionId,
    });
    return;
  }
  const timer = setTimeout(() => {
    if (unpointed.get(key) !== newSessionId) return;
    pointAtNewSession(source, newSessionId, accountId).then(
      () => {
        if (unpointed.get(key) === newSessionId) unpointed.delete(key);
      },
      () => retryPointer(source, newSessionId, accountId, attempt + 1)
    );
  }, delay);
  timer.unref?.();
}

/**
 * Point the source's plan at the new session. The session has started, so
 * the pointer must land: a compare-and-set miss re-reads and writes again over
 * whatever plan is there now, unless the episode is gone or already continued.
 */
async function pointAtNewSession(
  source: StoredSessionLimit,
  newSessionId: string,
  accountId: string
): Promise<void> {
  let current: StoredSessionLimit | undefined = source;
  for (let attempt = 1; current && attempt <= 3; attempt++) {
    if (current.limit.since !== source.limit.since || current.limit.plan.mode === 'continued') {
      return;
    }
    try {
      await writePlan(current, { mode: 'continued', sessionId: newSessionId, accountId });
      return;
    } catch (err) {
      if (!(err instanceof PlanChangedError)) throw err;
      current = readStoredLimit(source.sessionId);
    }
  }
  if (current) {
    logger.warn('[carry-over] could not point the old session at the new one after 3 tries', {
      sourceSessionId: source.sessionId,
      newSessionId,
    });
  }
}

/**
 * Start the new session and point the source's plan at it.
 *
 * @param request - The source, the target account, who asked, and the app's launch deps.
 * @returns The new session's canonical id.
 * @throws {CarryOverError} When the new session could not start.
 */
export async function carryOverSession(request: CarryOverRequest): Promise<string> {
  const { source, targetAccountId } = request;
  const cwd = cwdOf(source);
  if (!cwd) {
    throw new CarryOverError(
      409,
      'CWD_UNKNOWN',
      'DorkOS doesn’t know which folder this chat worked in, so it can’t continue it elsewhere.'
    );
  }
  // Defence in depth (spec `flow-multiproject` §8.4): whoever chose the
  // target, a person, the advisor or the automatic handoff, it must be an
  // account that may work in this folder's project. Callers check first; this
  // is the last word before anything is written.
  assertAccountEligible(
    configReader(),
    request.targetRuntime ?? SOURCE_RUNTIME,
    targetAccountId,
    await projectOfFolder(cwd)
  );
  const launched: CarriedLaunch = { cwd, reservation: null };
  try {
    return await launchCarriedSession(request, launched);
  } catch (err) {
    launched.onNotStarted?.();
    throw err;
  }
}

/** The launch folder and the provisional ownership held before handover. */
interface CarriedLaunch {
  cwd: string;
  reservation: CarriedStarterReservation | null;
  onNotStarted?: () => void;
  forgetCarriedWords?: () => void;
}

/** The send, and everything after it, for {@link carryOverSession}. */
async function launchCarriedSession(
  request: CarryOverRequest,
  launched: CarriedLaunch
): Promise<string> {
  const { source, targetAccountId, by, launch } = request;
  const { cwd } = launched;
  // Before the row: the old chat's records are read after the words they are for, and its settings
  // after the summary's wait, so a level picked meanwhile goes along.
  const { seedContext, prompt } = await seedFor(source, cwd, targetAccountId);
  const sourceRuntime = await runtimeRegistry
    .getSessionRuntimeType(source.sessionId)
    .catch(() => SOURCE_RUNTIME);
  const settings = (await runtimeRegistry.getSessionSettings(source.sessionId)) ?? {};
  const targetRuntime = request.targetRuntime ?? sourceRuntime;
  const capabilities = runtimeRegistry.getAllCapabilities();
  const crossRuntime = targetRuntime !== sourceRuntime;
  const sourceModes = capabilities[sourceRuntime]?.permissionModes;
  // Before the send: the row is the new session's power, and the
  // `account-handoff` origin claims it without adding the operator's stop.
  // Across runtimes the target picks its own model and effort defaults (the
  // bind seeds them) and the source's stop is capped at `act`.
  const carried = carriedSettings(settings, {
    ...(request.model ? { model: request.model } : {}),
    ...(crossRuntime
      ? {
          crossRuntime: {
            source: sourceModes,
            target: capabilities[targetRuntime]?.permissionModes,
          },
        }
      : {}),
  });
  // No mode at the source's stop or below on the target: nothing moves there
  // (ADR 261130-135004, decision 7); the turn waits, as at a full cap.
  if (crossRuntime && carried.permissionMode === undefined) {
    throw new CarryOverError(
      409,
      'NO_MODE',
      'That runtime has no permission level as safe as this chat’s.'
    );
  }
  // An extension chain keeps its starter, reason and folded prompt across the move
  // (flow-multiproject §7.7). The successor counts as running, never as extra work
  // against the extension's hourly limit. Save its starter with the fresh row.
  const newId = randomUUID();
  try {
    await runtimeRegistry.saveSessionSettings(newId, carried, {
      kind: 'limit-move-birth',
      sessionId: newId,
      source: {
        sessionId: source.sessionId,
        since: source.limit.since,
        accountId: source.limit.accountId,
        plan: source.planJson,
        claimedBy: source.claimedBy,
      },
      fullCapped: crossRuntime && capsFullAutonomy(settings.permissionMode, sourceModes),
      records() {
        try {
          return spaceTurns().movedChatRecord(source.sessionId);
        } catch (err) {
          throw recordsUnreadable(source.sessionId, err);
        }
      },
      reserveStarter(discardPending) {
        launched.reservation = reserveCarriedStarter({
          sessionId: newId,
          parentSessionId: source.sessionId,
        });
        launched.onNotStarted = () => {
          try {
            if (!discardPending()) return;
            launched.forgetCarriedWords?.();
            launched.reservation?.cancel();
          } catch {
            logger.warn('[carry-over] could not discard an unstarted chat', { sessionId: newId });
          }
        };
      },
    });
  } catch (err) {
    if (err instanceof Error && 'reason' in err && err.reason === 'write') throw err;
    if (
      err instanceof CarriedStarterTaken ||
      (err instanceof Error && 'code' in err && err.code === 'SESSION_BIRTH_CONTEXT_UNAVAILABLE')
    )
      throw new CarryOverError(409, 'MOVE_CHANGED', 'This chat changed. Try the move again.');
    throw err;
  }
  const agent = await verifiedAgent(source.sessionId, launch.meshCore);
  // Nobody is watching a move the advisor's plan made: it runs unattended, like
  // a timer-fired schedule, and counts against the cap on sessions nobody typed into.
  const automatic = by !== 'person';
  // The seed carries the old chat's words, strangers' included, so the new chat starts with every
  // mark the old one carried, as a moved room seat does (DOR-3204, Security).
  launched.forgetCarriedWords = spaceTurns().carryAccountMoveMarks(source.sessionId, newId);
  // Held to the default when asked from the network, or, for the advisor's own move,
  // when the chat's latest turn was (DOR-3037): nobody asked, and the seed
  // carries that turn's words on. A person's own continue here runs as asked.
  // A plain hold, never a continuation's: this turn READS those words in its
  // seed, so it is marked and recorded as held like the turn that read them. The advisor's move
  // also stays inside the limit of a teammate whose room turn started the chain, with or without
  // a ceiling it was asked with; a person's own move runs at what it was asked with.
  // A chat that only carried outside words on moves marked, at its own level (DOR-3390).
  const ceiling = automatic
    ? spaceTurns().ceilingForAutomaticMove(source.sessionId, launch.permissionCeiling)
    : launch.permissionCeiling;
  // Past this point only the launch path can distinguish refusal from a lost receipt.
  const onNotStarted = launched.onNotStarted;
  launched.onNotStarted = undefined;
  const newSessionId = await startCarriedTurn({
    newId,
    onNotStarted,
    byPerson: !automatic,
    prompt,
    seedContext,
    cwd,
    runtime: targetRuntime,
    // A runtime without accounts runs on this computer's own sign-in.
    ...(!crossRuntime || capabilities[targetRuntime]?.supportsAccounts
      ? { account: targetAccountId }
      : {}),
    ...(agent ? { agent } : {}),
    ...(ceiling !== undefined ? { permissionCeiling: ceiling } : {}),
    reservation: launched.reservation,
    launch,
  });
  // The new session is running: from here on nothing may reject, or a caller
  // that retries (the automatic handoff's re-fire, a person's second click)
  // would start a second one. A failed pointer is logged; the session stands.
  // Until the pointer lands, the episode remembers the new session in memory,
  // so a second continue answers with it rather than starting another.
  // What the old chat waited on goes on with the work (spec `one-wake-and-watchers` §6.7).
  reportChatCarried(source.sessionId, newSessionId);
  try {
    await pointAtNewSession(source, newSessionId, targetAccountId);
  } catch (err) {
    logger.error('[carry-over] started the new session but could not point the old one at it', {
      sourceSessionId: source.sessionId,
      newSessionId,
      err: err instanceof Error ? err.message : String(err),
    });
    unpointed.set(episodeKey(source), newSessionId);
    retryPointer(source, newSessionId, targetAccountId);
  }
  void recordCarryOverActivity({
    by,
    ...(request.requestId !== undefined ? { requestId: request.requestId } : {}),
    sourceSessionId: source.sessionId,
    fromAccountId: source.limit.accountId,
    toAccountId: targetAccountId,
    ...(crossRuntime ? { toRuntime: targetRuntime } : {}),
    newSessionId,
  });
  logger.info('[carry-over] continued a limited session on another account', {
    sourceSessionId: source.sessionId,
    newSessionId,
    by,
    to: targetAccountId,
    runtime: targetRuntime,
  });
  return newSessionId;
}
