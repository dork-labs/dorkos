/**
 * The open-call table (spec `one-wake-and-watchers` §7.1, §10.1, DOR-5305):
 * every extension tool call that is running right now, by its `callId`.
 *
 * The binding (`tool-binding.ts`) opens an entry when a call starts and closes
 * it when the call ends, however it ends. The `callId` is the only thing the
 * extension is handed; the chat stays here. The chat comes only from the
 * surface's own binding (the session id the capability registry was given),
 * never from the tool's input. A call with no session has no chat.
 *
 * The session id is kept as the surface gave it. The wake store resolves it to
 * the chat's own key when it registers a wake, inside the live call: the
 * resolver belongs to the run record, which this domain may not import.
 *
 * Each entry also keeps the chat's live run when the call opened (`runId`), read
 * from the run record through the wake port. A watch may be registered only
 * while that same run is still the chat's live run, so a call whose turn ended,
 * or one made while the next turn runs, can't register (spec
 * `one-wake-and-watchers` §7.1). With no run at open, there is none to match.
 *
 * Nothing outside tests reads the table yet: a later wake API resolves a
 * `callId` through {@link getOpenCall}, for the calling extension only.
 *
 * @module services/extensions/agent-tools/open-calls
 */
import { ulid } from 'ulidx';
import { logError, logger } from '../../../lib/logger.js';
import { extensionWakes } from '../wakes/wake-port.js';

/**
 * One running tool call, as the core keeps it.
 *
 * @internal Read only through {@link getOpenCall}.
 */
export interface OpenCall {
  /** The extension whose tool is running. */
  readonly extensionId: string;
  /** The tool's name inside that extension. */
  readonly toolName: string;
  /** The calling chat's session id, as the surface bound it; `null` when the call has no chat. */
  readonly sessionId: string | null;
  /** The calling agent's Mesh id, when known. */
  readonly agentId: string | null;
  /** When the call started, in epoch milliseconds. */
  readonly openedAt: number;
  /** The chat's live run when the call opened, or `null` (no chat, no run, or no wake port). */
  readonly runId: string | null;
}

const openCalls = new Map<string, OpenCall>();

/** Calls that have made (or are making) their one registration, until they close. */
const registering = new Set<string>();

/**
 * Open an entry for a call that is starting and return its new `callId`.
 *
 * @param input - The call's extension, its tool, the session the surface bound
 *   the call to (never taken from the tool's input) and the calling agent.
 * @returns A fresh ULID, valid until {@link closeCall}.
 */
export function openCall(input: {
  extensionId: string;
  toolName: string;
  sessionId: string | undefined;
  agentId: string | null;
}): string {
  const callId = ulid();
  openCalls.set(
    callId,
    Object.freeze({
      extensionId: input.extensionId,
      toolName: input.toolName,
      sessionId: input.sessionId || null,
      agentId: input.agentId,
      openedAt: Date.now(),
      runId: liveRunAtOpen(input.sessionId),
    })
  );
  return callId;
}

/**
 * Close a call's entry once the call ended. Closing twice is harmless.
 *
 * @param callId - The id {@link openCall} returned.
 */
export function closeCall(callId: string): void {
  openCalls.delete(callId);
  registering.delete(callId);
}

/**
 * Claim an open call's one registration (spec `one-wake-and-watchers` §7.1):
 * `true` the first time, `false` for a call that already claimed it.
 *
 * @param callId - An open call's id, already checked with {@link getOpenCall}.
 */
export function claimRegistration(callId: string): boolean {
  if (registering.has(callId)) return false;
  registering.add(callId);
  return true;
}

/**
 * Give a claim back when the registration was refused, so nothing was saved
 * and the call may try again while it is open.
 *
 * @param callId - The call whose claim to drop.
 */
export function releaseRegistration(callId: string): void {
  registering.delete(callId);
}

/**
 * A running call, only if it is still open AND belongs to `extensionId`.
 * Another extension's id, an ended call and an unknown id all read as
 * `undefined`, so one extension can never learn about another's calls.
 *
 * @param callId - The id the extension was handed.
 * @param extensionId - The extension asking.
 * @internal Read only by tests until the wake API's `register` uses it.
 */
export function getOpenCall(callId: string, extensionId: string): OpenCall | undefined {
  const entry = openCalls.get(callId);
  return entry && entry.extensionId === extensionId ? entry : undefined;
}

/**
 * The chat's live run as the call opens, or `null`. The run record answers
 * (retiring a gone boot's dead runs first, as every read of a live run does);
 * a failed read leaves the call with no run, so it can't register.
 */
function liveRunAtOpen(sessionId: string | undefined): string | null {
  if (!sessionId) return null;
  try {
    return extensionWakes.get()?.liveRunOf(sessionId) ?? null;
  } catch (err) {
    logger.warn('[extensions] could not read a tool call’s run', logError(err));
    return null;
  }
}
