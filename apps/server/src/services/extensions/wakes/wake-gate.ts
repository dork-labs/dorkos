/**
 * The host's gate on `ctx.wakes` for an isolated extension (spec
 * `one-wake-and-watchers` §7.4): a member gated `wakes` is answered only when
 * the real ctx the host built for this one extension has `wakes`, which it has
 * only for a copy that runs separately and declares `allow.wakes: true`. The
 * child drops the member too; this is the check that holds.
 *
 * @module services/extensions/wakes/wake-gate
 */
import type { DataProviderContext } from '@dorkos/extension-api/server';
import type { WireError } from '../isolation/ipc-protocol.js';

/** What the host tells an isolated extension that has no `allow.wakes`. */
export const WAKES_REFUSAL = "This app didn't ask to wake your chats.";

/**
 * The refusal for a call gated `wakes` on a ctx without `wakes`, or `null`
 * when the call may go on (any other gate, or a ctx that has it).
 *
 * @param gate - The member's gate.
 * @param ctx - The real ctx built for this extension.
 */
export function wakeGateRefusal(
  gate: string | undefined,
  ctx: Pick<DataProviderContext, 'wakes'>
): WireError | null {
  if (gate !== 'wakes' || ctx.wakes) return null;
  return { name: 'WakeError', message: WAKES_REFUSAL, code: 'not_allowed' };
}

/**
 * Which optional members the host built into an extension's real ctx, as the
 * child's `init` carries them: the child drops the members it was not given,
 * so probing for one tells the truth (`ctx.connections`, DOR-3547; `ctx.wakes`).
 *
 * @param ctx - The real ctx built for this extension, when there is one.
 */
export function optionalMembersOf(
  ctx: Pick<DataProviderContext, 'connections' | 'wakes'> | undefined
): { connections: boolean; wakes: boolean } {
  return { connections: ctx?.connections !== undefined, wakes: ctx?.wakes !== undefined };
}
