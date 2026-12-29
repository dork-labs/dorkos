import {
  CanvasChannelDocEventsContextSchema,
  type CanvasChannelDocEventsContext,
} from '@dorkos/shared/canvas-channel-schemas';
/**
 * Runtime-neutral additional-context assembler (ADR-0273).
 *
 * Merges {@link ClientContext} signals (ui_state, queued) with SERVER-DERIVED
 * context (git_status) into the canonical per-turn {@link AdditionalContext}
 * bag. Git status is derived HERE — once, server-side — so EVERY runtime gets
 * identical structured data; formatting into a backend-specific block is the
 * adapter's job (`renderContextEntry`), not the assembler's.
 *
 * The assembler is the chokepoint for the `nativeContext` omission rule: a kind
 * a target runtime injects itself is never added to the bag (no double
 * injection). Today no runtime declares any native kind (Claude suppresses its
 * preset git via `excludeDynamicSections`, ADR-0273 A2), but the mechanism is
 * honored uniformly so a future runtime can opt out of a kind.
 *
 * @module services/session/context-assembler
 */
import type {
  AdditionalContext,
  ApprovalVerdictData,
  ClientContext,
  ContextKind,
  DirectNotesData,
  GitStatusData,
  RoomContextData,
} from '@dorkos/shared/additional-context';
import { SEED_CONTEXT_MAX_LENGTH } from '@dorkos/shared/schemas';
import { getGitStatus } from '../core/git-status.js';
import { logger } from '../../lib/logger.js';

/** Inputs for {@link assembleAdditionalContext}. */
export interface AssembleContextOpts {
  /** Effective working directory for git derivation. */
  cwd: string;
  /** Client-sourced signals (ui_state, queued); absent for non-interactive turns. */
  clientContext?: ClientContext;
  /**
   * Where this turn is happening, when a room triggered it. SERVER-derived and
   * deliberately not part of {@link ClientContext}: that bag is parsed off the
   * wire, and a roster a caller could supply is a roster a caller could forge.
   */
  roomContext?: RoomContextData;
  /**
   * Background the CALLER attached to this turn (`SendMessageRequest.seedContext`)
   * — the agent reads it, the person never sees it.
   *
   * A sibling of `roomContext` rather than part of {@link ClientContext}, and for
   * the opposite reason: that bag holds structured signals the server renders,
   * this holds prose a caller wrote. It is parsed off the wire, so it carries no
   * more authority than `content` does — the rendered block says so out loud
   * (`runtimes/shared/seed-context-block.ts`).
   *
   * Clamped to {@link SEED_CONTEXT_MAX_LENGTH} here as well as at the HTTP
   * route, so direct service callers cannot submit an unbounded seed.
   */
  seedContext?: string;
  /** When the person sent these words, set only when they waited long (ISO 8601). */
  sentAt?: string;
  /**
   * How an approval this session asked for ended, when a person answered it after
   * the in-session hold had already given up (spec `approval-verdict-delivery`).
   *
   * A sibling of `roomContext` and for the same reason: it is SERVER-derived,
   * composed entirely from the approval row, and nothing a caller could supply.
   * It reaches this function only from `approval-verdict-delivery.ts`, which is
   * the one place that reads a verdict off the store.
   */
  approvalVerdict?: ApprovalVerdictData;
  /**
   * The ids of the session this turn runs on, when it may be an agent's Direct
   * chat (rule S12). What reached that chat without being a turn here is taken
   * from the room log underneath it, never from a caller. A room turn reads its
   * room through `roomContext` instead and takes none.
   */
  directNotesFor?: readonly string[];
  /**
   * Kinds the target runtime injects itself (from `getCapabilities().nativeContext`)
   * — omitted from the bag to avoid double-injection.
   */
  nativeContext: ContextKind[];
}

/**
 * Derive structured git status for `cwd`, mapping `getGitStatus`'s
 * response/error union into {@link GitStatusData}. A non-git directory (or any
 * failure) yields `{ isRepo: false }` — git context is advisory, never fatal.
 *
 * @param cwd - Working directory to inspect.
 */
async function deriveGitStatus(cwd: string): Promise<GitStatusData> {
  try {
    const status = await getGitStatus(cwd);
    if ('error' in status) return { isRepo: false };
    return {
      isRepo: true,
      branch: status.branch,
      ahead: status.ahead,
      behind: status.behind,
      detached: status.detached,
      clean: status.clean,
      modified: status.modified,
      staged: status.staged,
      untracked: status.untracked,
      conflicted: status.conflicted,
    };
  } catch {
    return { isRepo: false };
  }
}

/** What a clamped seed ends with, so the agent knows it is reading a fragment. */
const SEED_TRUNCATION_NOTE = '\n\n[…truncated: this background was longer than DorkOS carries.]';

/**
 * Bound a caller's seed, telling the reader when it was cut.
 *
 * Clamped rather than refused, because of where this runs. The HTTP route has a
 * response to refuse WITH — an over-length seed there is a `400` the caller can
 * read and fix. By the time the assembler runs, the turn is starting and the
 * only ways to "refuse" are to throw (killing a turn over advisory background,
 * which is the same posture `git_status` explicitly rejects) or to drop the
 * entry silently (the failure this feature must not have). So the seed is cut
 * and SAYS it was cut: an agent reading a fragment must not mistake it for the
 * whole of what it was told.
 *
 * @param text - The caller's seed, of any length.
 */
function clampSeed(text: string): string {
  if (text.length <= SEED_CONTEXT_MAX_LENGTH) return text;
  return text.slice(0, SEED_CONTEXT_MAX_LENGTH) + SEED_TRUNCATION_NOTE;
}

/**
 * The order {@link assembleAdditionalContext} puts its kinds in, which is the
 * order their blocks reach the agent ahead of its words. Outside code reads a
 * first message by its blocks, so this order is a contract: change it only
 * with `contributing/turn-context-blocks.md` and a line in its Change log
 * section (DOR-5656). {@link assembleAdditionalContext} sorts its bag by it, so
 * this list, not the order of the pushes below, is what decides.
 *
 * @internal Exported for testing.
 */
export const ASSEMBLED_CONTEXT_ORDER: readonly ContextKind[] = [
  'git_status',
  'ui_state',
  'queue_note',
  'room_context',
  'seed_context',
  'approval_verdict',
  'direct_notes',
];

/**
 * Merge client signals with server-derived context into the canonical per-turn
 * {@link AdditionalContext} bag, in {@link ASSEMBLED_CONTEXT_ORDER}. Omits any
 * kind in `nativeContext`.
 *
 * Behavior:
 * - `git_status`: derived server-side and added when `cwd` is a git repo,
 *   unless native. A folder that is not one gets no block at all: "not a repo"
 *   tells the agent nothing it needs (DOR-5656).
 * - `ui_state`: added when `clientContext.uiState` is present, unless native.
 * - `queue_note`: added when `clientContext.queued === true`, unless native.
 * - `env`: NOT emitted — env flows via `systemPrompt.append` (`buildEnvBlock`),
 *   not the bag (ADR-0273 G2). The `env` kind exists in the union for a future
 *   runtime that cannot suppress its preset env block.
 * - `relay_context`: NOT emitted here — relay delivery builds its own block in
 *   `@dorkos/relay`. The kind exists so the assembler can carry it later.
 * - `room_context`: added when the caller supplies one, which only a
 *   room-triggered turn does. It is the fourth kind that actually flows through
 *   this bag, and the first genuine extension of it since ADR-0273 landed.
 * - `seed_context`: added when the caller supplies one — a surface that opened
 *   this conversation already knowing something the person would otherwise have
 *   had to type. The fifth kind that flows, and the only one this function
 *   BOUNDS rather than merely passes through ({@link clampSeed}).
 * - `approval_verdict`: added when a late approval answer is being delivered to
 *   this session. The sixth kind that flows, and the only one that is not about
 *   the turn's own circumstances at all — it IS the reason the turn exists.
 * - `direct_notes`: added when this session is an agent's Direct chat and
 *   messages reached it without being turns here (rule S12, DOR-2997).
 * - `context_warning`: NOT emitted here. It is owed by the session, not derived
 *   from this turn's inputs, and must be TAKEN exactly once, so `triggerTurn`
 *   takes it beside the staged-context fold (`agent-compaction/context-warning.ts`, DOR-2732).
 *
 * @param opts - Effective cwd, optional client signals, optional room context,
 *   optional caller-supplied seed, and the runtime's native-context omission
 *   list.
 */
export async function assembleAdditionalContext(
  opts: AssembleContextOpts
): Promise<AdditionalContext> {
  const { cwd, clientContext, roomContext, seedContext, approvalVerdict, nativeContext } = opts;
  const bag: AdditionalContext = [];
  const omits = (kind: ContextKind): boolean => nativeContext.includes(kind);

  if (!omits('git_status')) {
    const data = await deriveGitStatus(cwd);
    if (data.isRepo) bag.push({ kind: 'git_status', scope: 'per-turn', data });
  }

  if (clientContext?.uiState && !omits('ui_state')) {
    bag.push({ kind: 'ui_state', scope: 'per-turn', data: clientContext.uiState });
  }

  const queued = clientContext?.queued === true;
  if ((queued || opts.sentAt !== undefined) && !omits('queue_note')) {
    bag.push({
      kind: 'queue_note',
      scope: 'per-turn',
      data: {
        ...(queued ? { composedDuringPrevTurn: true as const } : {}),
        ...(opts.sentAt !== undefined ? { sentAt: opts.sentAt } : {}),
      },
    });
  }

  if (roomContext && !omits('room_context')) {
    bag.push({ kind: 'room_context', scope: 'per-turn', data: roomContext });
  }

  if (seedContext && !omits('seed_context')) {
    bag.push({ kind: 'seed_context', scope: 'per-turn', data: { text: clampSeed(seedContext) } });
  }

  if (approvalVerdict && !omits('approval_verdict')) {
    bag.push({ kind: 'approval_verdict', scope: 'per-turn', data: approvalVerdict });
  }

  const takesNotes = opts.directNotesFor && !roomContext && !omits('direct_notes');
  const directNotes = takesNotes ? takeDirectNotes(opts.directNotesFor ?? []) : undefined;
  if (directNotes) {
    bag.push({ kind: 'direct_notes', scope: 'per-turn', data: directNotes });
  }

  return bag.sort(
    (a, b) => ASSEMBLED_CONTEXT_ORDER.indexOf(a.kind) - ASSEMBLED_CONTEXT_ORDER.indexOf(b.kind)
  );
}

/** Append validated server document context synchronously after the final private claim. */
export function appendDocEventsContext(
  context: AdditionalContext,
  data: CanvasChannelDocEventsContext
): void {
  context.push({
    kind: 'doc_events',
    scope: 'per-turn',
    data: CanvasChannelDocEventsContextSchema.parse(data),
  });
}

// === Direct chat notes (rule S12, DOR-2997) ===
//
// A Direct chat is an agent's standing 1:1 with the person, and the rooms
// domain owns the log underneath it. The rooms subsystem wires the answer to
// "did anything reach this session's Direct chat that it has not seen?" at
// startup, the way it wires `setRoomMessageLookup`, so this layer never
// imports the rooms store. Taking is a write: it moves the agent's read cursor
// past what it hands back, so a message reaches exactly one turn.

/** Takes what this session's Direct chat holds that the session has not seen, or null. */
export type DirectNotesSource = (sessionId: string) => DirectNotesData | null;

let source: DirectNotesSource | undefined;

/**
 * Wire the rooms domain's source. Called once by the rooms subsystem at
 * startup; `undefined` unwires it.
 *
 * @param next - The source.
 */
export function setDirectNotesSource(next: DirectNotesSource | undefined): void {
  source = next;
}

/**
 * The notes this turn should carry, or `undefined` when there are none.
 *
 * Never throws: a note is background, and a turn must not fail over it.
 *
 * @param sessionIds - The ids this turn answers to, most canonical first.
 */
export function takeDirectNotes(sessionIds: readonly string[]): DirectNotesData | undefined {
  if (!source) return undefined;
  const ids = [...new Set(sessionIds)];
  try {
    for (const id of ids) {
      const notes = source(id);
      if (notes) return notes;
    }
  } catch (err) {
    logger.warn('[DirectNotes] could not read a Direct chat for a turn', {
      sessionIds: ids,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return undefined;
}
