/**
 * A person continues a started chat on another runtime (ADR `261130-135004`,
 * spec `chat-continues-on-another-runtime` part B, DOR-5552).
 *
 * A chat never changes runtime. The move makes a NEW chat, on the same
 * computer and in the same folder, as a carry-over does: its settings row (the
 * old chat's trust stop in the new runtime's words, never higher), its seed (a
 * summary of the old chat that no model writes), and the old chat's marks and
 * saved hold. It starts no turn. The settings row, the hold and the link
 * (`chat_links`, the one record of the move) are written in one transaction,
 * the seed on the link; the turn port moves the seed into the person's first
 * message there, once.
 *
 * The person's pick is the approval: there is no card. A runtime the old
 * chat's trust stop cannot cross to, or a source whose history the summary
 * cannot read yet, is offered as unavailable and refused here.
 *
 * @module services/session/fleet/continue-on-runtime
 */
import { randomUUID } from 'node:crypto';
import { runtimeDisplayName } from '@dorkos/shared/agent-runtime';
import { CHAT_ALREADY_MOVED, type AccountLeaveReason } from '@dorkos/shared/turn-account';
import type { HistoryMessage } from '@dorkos/shared/types';
import type {
  ChatLinkAccounts,
  ChatLinksResponse,
  RuntimeMoveTarget,
  RuntimeMoveUnavailable,
} from '@dorkos/shared/chat-links';
import { logger } from '../../../lib/logger.js';
import { validateBoundaryOrDorkHome } from '../../../lib/boundary.js';
import type { ChatLinkRow, DbTransaction } from '@dorkos/db';
import type { SessionSettings } from '@dorkos/shared/schemas';
import type { RuntimeRegistry } from '../../core/runtime-registry.js';
import { resolveSessionCwdOrNull } from '../resolution/resolve-read-cwd.js';
import { sessionExists } from '../launch/session-exists.js';
import { CarryOverError } from './carry-over-error.js';
import { carriedSettings, crossRuntimePermissionMode } from './carry-over-power.js';
import {
  gatherCarryOverSummary,
  runGitForSummary,
  type CarryOverSummaryInput,
} from './carry-over-summary.js';
import {
  readChatHistory,
  summaryReadsHistoryOf,
  transcriptPointer,
} from './chat-history-source.js';
import { getChatLinkStore } from './chat-link-store.js';

/** What a move needs to know about the old chat. */
interface SourceChat {
  sessionId: string;
  runtime: string;
  cwd: string;
}

/** The old chat, or the refusal for a chat that has not started here. */
async function sourceChat(sessionId: string): Promise<SourceChat> {
  const resolved = await movePorts().registry.resolveSessionRuntime(sessionId);
  if (!resolved.bound) {
    throw new CarryOverError(
      409,
      'NOT_STARTED',
      'This chat hasn’t started yet. Pick its runtime in the composer instead.'
    );
  }
  if (!movePorts().registry.has(resolved.type)) {
    throw new CarryOverError(
      409,
      'NOT_READY',
      'This chat’s runtime isn’t set up on this computer.'
    );
  }
  const runtime = movePorts().registry.get(resolved.type);
  const cwd = await resolveSessionCwdOrNull(runtime, sessionId, undefined);
  if (!cwd) {
    throw new CarryOverError(
      409,
      'CWD_UNKNOWN',
      'DorkOS doesn’t know which folder this chat worked in, so it can’t continue it elsewhere.'
    );
  }
  // The summary reads this folder's git: only a folder DorkOS may open.
  if (!(await isWithinBoundaryOrDorkHome(cwd))) {
    throw new CarryOverError(
      409,
      'OUTSIDE_BOUNDARY',
      'This chat’s folder is outside the folders DorkOS may open.'
    );
  }
  return { sessionId, runtime: resolved.type, cwd };
}

/** Whether a folder is one DorkOS may open; any other failure counts as no. */
async function isWithinBoundaryOrDorkHome(cwd: string): Promise<boolean> {
  try {
    await validateBoundaryOrDorkHome(cwd);
    return true;
  } catch {
    return false;
  }
}

/** Why a runtime cannot take this chat, or `undefined` when it can. */
async function whyUnavailable(
  source: SourceChat,
  target: string
): Promise<RuntimeMoveUnavailable | undefined> {
  if (!movePorts().registry.has(target)) return 'not_ready';
  if (!summaryReadsHistoryOf(source.runtime)) return 'history_unreadable';
  const capabilities = movePorts().registry.getAllCapabilities();
  const settings = (await movePorts().registry.getSessionSettings(source.sessionId)) ?? {};
  const mode = crossRuntimePermissionMode(
    settings.permissionMode,
    capabilities[source.runtime]?.permissionModes,
    capabilities[target]?.permissionModes
  );
  return mode === undefined ? 'no_mode' : undefined;
}

/**
 * Every other runtime on this computer, and whether this chat can continue on it.
 *
 * @param sessionId - The started chat.
 * @throws {CarryOverError} When the chat has not started here.
 */
export async function runtimeMoveTargets(sessionId: string): Promise<RuntimeMoveTarget[]> {
  const source = await sourceChat(sessionId);
  const others = movePorts()
    .registry.listRuntimes()
    .map((runtime) => runtime.type)
    .filter((type) => type !== source.runtime);
  return Promise.all(
    others.map(async (runtime) => {
      const why = await whyUnavailable(source, runtime);
      return why ? { runtime, available: false, why } : { runtime, available: true };
    })
  );
}

/** The sentence for each reason a runtime cannot take the chat. */
const REFUSALS: Record<RuntimeMoveUnavailable, string> = {
  not_ready: 'That runtime isn’t set up on this computer.',
  history_unreadable: 'DorkOS can’t summarize chats from this runtime yet.',
  no_mode: 'That runtime has no permission level as safe as this chat’s.',
};

/**
 * What the move needs from the space side, handed in at startup (the
 * computer wall, spec `computer-side-starts-alone` §5).
 */
export interface RuntimeMovePorts {
  /**
   * Give the new chat every mark the old one carries and its saved hold
   * (`carryMovedChatMarks`). Called inside the move's transaction; throws when
   * the old chat's records cannot be read or the new chat's written.
   */
  carryMarks: (tx: DbTransaction, from: string, to: string) => void;
  /** This computer's runtimes and their session records (`runtimeRegistry`). */
  registry: Pick<
    RuntimeRegistry,
    | 'resolveSessionRuntime'
    | 'has'
    | 'get'
    | 'getAllCapabilities'
    | 'getSessionSettings'
    | 'listRuntimes'
    | 'resolveForSession'
  >;
  /** Save the new chat's carried settings in the move's transaction (`writeContinuationSettings`). */
  writeSettings: (tx: DbTransaction, sessionId: string, settings: SessionSettings) => void;
}

let ports: RuntimeMovePorts | undefined;

/**
 * Wire what the move needs from the space side (startup), or clear it (tests).
 *
 * @param next - The ports, or `undefined` to clear them.
 */
export function installRuntimeMove(next: RuntimeMovePorts | undefined): void {
  ports = next;
}

/** The installed ports, or the refusal while DorkOS is still starting. */
function movePorts(): RuntimeMovePorts {
  if (!ports) {
    throw new CarryOverError(409, 'NOT_READY', 'DorkOS is still starting. Try again in a moment.');
  }
  return ports;
}

/** What a move answers: the new chat, where it runs and where it came from. */
export interface RuntimeMove {
  sessionId: string;
  runtime: string;
  cwd: string;
}

/**
 * Continue a started chat on another runtime: make the new chat and its link,
 * with the old chat's summary saved as its seed. Starts no turn.
 *
 * @param sessionId - The started chat.
 * @param targetRuntime - The runtime to continue on.
 * @param by - The person who picked it, by user id, or `null` when unknown.
 * @returns The new chat.
 * @throws {CarryOverError} When the chat or the runtime cannot take the move.
 */
export async function continueOnRuntime(
  sessionId: string,
  targetRuntime: string,
  by: string | null
): Promise<RuntimeMove> {
  const source = await sourceChat(sessionId);
  if (targetRuntime === source.runtime) {
    throw new CarryOverError(400, 'SAME_RUNTIME', 'This chat already runs there.');
  }
  const why = await whyUnavailable(source, targetRuntime);
  if (why) {
    // `NOT_READY` would read as DorkOS still starting; the runtime is the one missing.
    const code = why === 'not_ready' ? 'RUNTIME_NOT_SET_UP' : why.toUpperCase();
    throw new CarryOverError(409, code, REFUSALS[why]);
  }
  const seedInput = {
    accountLabel: runtimeDisplayName(source.runtime),
    window: 'unknown',
    resetsAt: null,
    stoppedBecause: 'runtime' as const,
    runtimes: { from: runtimeDisplayName(source.runtime), to: runtimeDisplayName(targetRuntime) },
  };
  const newId = await forkChat(source, {
    targetRuntime,
    why: 'person',
    by,
    seedInput,
    nameTranscript: true,
  });
  return { sessionId: newId, runtime: targetRuntime, cwd: source.cwd };
}

/** How the old chat stopped, for the new chat's summary. */
type SeedInput = Pick<
  CarryOverSummaryInput,
  'accountLabel' | 'window' | 'resetsAt' | 'stoppedBecause' | 'runtimes'
>;

/**
 * Make the new chat a move continues the old one in: its settings row (the old
 * chat's stop, in the target runtime's words when it crosses), the old chat's
 * marks and saved hold, and its link with the summary saved as its seed, all
 * in one transaction. Starts no turn.
 *
 * @returns The new chat's id.
 * @throws {CarryOverError} When the old chat's history or records cannot be read.
 */
async function forkChat(
  source: SourceChat,
  opts: {
    targetRuntime: string;
    why: 'person' | 'account_out';
    by: string | null;
    seedInput: SeedInput;
    /** Whether the summary may point at the old transcript's path (it can name an account folder). */
    nameTranscript: boolean;
  }
): Promise<string> {
  const store = getChatLinkStore();
  const space = movePorts();
  if (!store) {
    throw new CarryOverError(409, 'NOT_READY', 'DorkOS is still starting. Try again in a moment.');
  }
  const { sessionId } = source;
  // The summary is built here, from the old runtime's own record and git:
  // the old runtime runs no turn for it. A record it cannot read refuses the
  // move rather than carrying an empty summary on.
  let history: HistoryMessage[];
  try {
    history = await readChatHistory(space.registry, sessionId, source.cwd);
  } catch {
    throw new CarryOverError(409, 'HISTORY_UNREADABLE', REFUSALS.history_unreadable);
  }
  const seed = await gatherCarryOverSummary(
    {
      sessionId,
      ...opts.seedInput,
      cwd: source.cwd,
      transcriptPath: opts.nameTranscript
        ? transcriptPointer(source.runtime, source.cwd, sessionId)
        : null,
    },
    { runGit: runGitForSummary, readHistory: async () => history }
  );
  const capabilities = space.registry.getAllCapabilities();
  const crossRuntime = opts.targetRuntime !== source.runtime;
  const settings = carriedSettings(
    (await space.registry.getSessionSettings(sessionId)) ?? {},
    crossRuntime
      ? {
          crossRuntime: {
            source: capabilities[source.runtime]?.permissionModes,
            target: capabilities[opts.targetRuntime]?.permissionModes,
          },
        }
      : {}
  );
  const newId = randomUUID();
  store.saveMove(
    {
      toSessionId: newId,
      fromSessionId: sessionId,
      why: opts.why,
      fromRuntime: source.runtime,
      toRuntime: opts.targetRuntime,
      createdAt: new Date().toISOString(),
      createdBy: opts.by,
      seed,
    },
    (tx) => {
      space.writeSettings(tx, newId, settings);
      // The seed carries the old chat's words, strangers' included: the new
      // chat starts with every mark the old one carries, and its saved hold,
      // with the link. If they cannot be carried, no link is kept.
      try {
        space.carryMarks(tx, sessionId, newId);
      } catch (err) {
        logger.warn('[continue-on-runtime] could not carry a chat’s records; the chat stays', {
          sessionId,
          err: err instanceof Error ? err.message : String(err),
        });
        throw new CarryOverError(
          409,
          'RECORDS_UNREADABLE',
          'DorkOS couldn’t read this chat’s records. Try again.'
        );
      }
    }
  );
  return newId;
}

/** The automatic moves being made now, by the chat they move from. */
const movingOn = new Map<string, Promise<string>>();

/**
 * An agent's chat whose account is out goes on in a new chat on the same
 * runtime, for admission's `continue` (DOR-5190): the new chat and its link
 * (`account_out`), with the old chat's summary saved as its seed, which the
 * moved run takes for its first turn. Starts no turn. A move this chat already
 * made that has not started yet is used again, so a retry or a restart never
 * makes a second chat. A chat whose move already started is never moved
 * again: work sent to it follows the move (`followChat`). One move per chat at
 * a time: a second caller waits for the first's move, then asks again, so two
 * runs at once never fork the chat twice. The summary names no account and no
 * account folder: it may be read where outsiders can (Security Must 7).
 *
 * @param sessionId - The chat whose account is out.
 * @param why - Why its account cannot take the turn.
 * @param resetsAt - When that account is usable again, or `null` when unknown.
 * @returns The new chat's id.
 * @throws {CarryOverError} When the chat has not started here, already moved,
 *   or its record cannot be read.
 */
export async function continueOnAccount(
  sessionId: string,
  why: AccountLeaveReason,
  resetsAt: string | null
): Promise<string> {
  const earlier = movingOn.get(sessionId);
  if (earlier) {
    // Its move is used again, or refused as made; its failure is the first caller's.
    await earlier.catch(() => undefined);
    return continueOnAccount(sessionId, why, resetsAt);
  }
  const moving = moveOnAccount(sessionId, why, resetsAt);
  movingOn.set(sessionId, moving);
  try {
    return await moving;
  } finally {
    if (movingOn.get(sessionId) === moving) movingOn.delete(sessionId);
  }
}

/** {@link continueOnAccount}'s one move, with no other move of the chat under way. */
async function moveOnAccount(
  sessionId: string,
  why: AccountLeaveReason,
  resetsAt: string | null
): Promise<string> {
  const links = getChatLinkStore();
  const pending = links?.unstartedMoveFrom(sessionId);
  if (pending) return pending.toSessionId;
  if (links?.newestAccountMoveFrom(sessionId)) {
    throw new CarryOverError(409, CHAT_ALREADY_MOVED, 'This chat already went on in another chat.');
  }
  const source = await sourceChat(sessionId);
  if (!summaryReadsHistoryOf(source.runtime)) {
    throw new CarryOverError(409, 'HISTORY_UNREADABLE', REFUSALS.history_unreadable);
  }
  return forkChat(source, {
    targetRuntime: source.runtime,
    why: 'account_out',
    by: null,
    seedInput: {
      accountLabel: 'its previous account',
      window: 'unknown',
      resetsAt,
      stoppedBecause: why === 'out' ? 'limit' : 'moved',
    },
    nameTranscript: false,
  });
}

/**
 * The accounts an automatic move left and went on, by the chat it made and the
 * chat it left, read from the space side's run record (wired at startup), or
 * `undefined` when no run says.
 */
export type AccountMoveReader = (
  newChatId: string,
  fromChatId: string
) => ChatLinkAccounts | undefined;

/**
 * What a chat's links say, for its "Continued on" and "Continued from" lines:
 * the chat it continues and the newest chat that continues it, each by id,
 * runtime and why, with whether the other chat is gone. A move because an
 * account was out (DOR-5190) keeps the runtime, so it also names the accounts
 * when the run record has them.
 *
 * @param sessionId - The chat.
 * @param accountsOf - Reads an account move's accounts by the chat it made.
 */
export async function chatLinks(
  sessionId: string,
  accountsOf: AccountMoveReader = () => undefined
): Promise<ChatLinksResponse> {
  const lines = getChatLinkStore()?.linesFor(sessionId) ?? {};
  const from = lines.continuedFrom;
  const on = lines.continuedOn;
  /** The accounts of an account move the link records; nothing for a person's move. */
  const accounts = (link: ChatLinkRow) => {
    const read =
      link.why === 'account_out' ? accountsOf(link.toSessionId, link.fromSessionId) : undefined;
    return read ? { accounts: read } : {};
  };
  return {
    ...(from
      ? {
          continuedFrom: {
            sessionId: from.fromSessionId,
            runtime: from.fromRuntime,
            at: from.createdAt,
            why: from.why,
            ...accounts(from),
            gone: !(await chatStillThere(from.fromSessionId)),
          },
        }
      : {}),
    ...(on
      ? {
          continuedOn: {
            sessionId: on.link.toSessionId,
            runtime: on.link.toRuntime,
            at: on.link.createdAt,
            why: on.link.why,
            ...accounts(on.link),
            more: on.more,
          },
        }
      : {}),
  };
}

/** Whether a chat a link names is still here; a failed lookup counts as here. */
async function chatStillThere(sessionId: string): Promise<boolean> {
  return sessionExists(sessionId).catch(() => true);
}
