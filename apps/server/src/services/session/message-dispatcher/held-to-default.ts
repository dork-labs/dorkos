/**
 * Messages held to the runtime's default level (DOR-3037): words DorkOS cannot
 * vouch for, such as a network sign-in's, carry `'runtime-default'` in their
 * turn's ceiling.
 *
 * Two things follow here. Their queue row is marked, so the hold survives a
 * restart and an edit (`MessageQueueStore.heldToDefault`, read at launch). And
 * they do not cut into a running turn that is looser than the hold: a running
 * turn cannot be lowered to a ceiling, so a steer joins only a turn already
 * held to the default, and a stage, which rides whatever turn runs next, never
 * does. Either one waits its turn on the queue instead.
 *
 * Words bounded at a level, such as a program's (spec `send-to-an-agent` D13a), wait the same
 * way: a steer joins only a running turn within the bound, and a stage never does. Words an API
 * key's level bounds join only a turn such a key started.
 *
 * @module services/session/message-dispatcher/held-to-default
 */
import type {
  AgentRuntime,
  TurnPermissionCeiling,
  TurnPermissionLevel,
} from '@dorkos/shared/agent-runtime';
import type { MessageDisposition } from '@dorkos/shared/schemas';
import {
  ceilingIsByKey,
  ceilingOnlyRecords,
  isNoLooserThan,
  resolveCeilingLevel,
} from '@dorkos/shared/permission-semantics';
import { spaceTurns } from '@dorkos/shared/space-turn-port';
import type { DispatchMessageOpts } from './types.js';

/**
 * Whether a ceiling holds its turn to the runtime's default: it is, or lists,
 * `'runtime-default'`.
 *
 * @param ceiling - The turn's ceiling, if any.
 */
export function ceilingHoldsToDefault(ceiling: TurnPermissionCeiling | undefined): boolean {
  if (ceiling === undefined) return false;
  return Array.isArray(ceiling)
    ? ceiling.includes('runtime-default')
    : ceiling === 'runtime-default';
}

/**
 * Whether a held message may land as asked rather than queue: a steer only
 * into a turn on this session that was itself held to the default and read
 * words from outside; a stage never. Unknown levels never join.
 *
 * @param runtime - The session's runtime, for its declared modes.
 * @param sessionKey - The session's primary id, as its turns are recorded.
 * @param requested - The disposition asked for.
 * @internal Exported for testing.
 */
export function heldMessageMayJoin(
  runtime: AgentRuntime,
  sessionKey: string,
  requested: Exclude<MessageDisposition, 'queue'>
): boolean {
  if (requested !== 'steer') return false;
  const running = spaceTurns().lastTurnLevel(sessionKey);
  if (!running?.outsider) return false;
  try {
    const held = resolveCeilingLevel(runtime.getCapabilities().permissionModes, 'runtime-default');
    return fitsWithin(held, running);
  } catch {
    return false;
  }
}

/** Whether a running turn's level is within a bound: no looser, and Auto only under Auto or never-asks. */
function fitsWithin(bound: TurnPermissionLevel, running: TurnPermissionLevel): boolean {
  return (
    isNoLooserThan(bound, running) &&
    (!running.auto || bound.auto === true || bound.asks === 'never')
  );
}

/**
 * Whether words sent under a ceiling may land as asked rather than queue. Held to the default,
 * they follow {@link heldMessageMayJoin}. Bounded at a level (a program's, spec `send-to-an-agent`
 * D13a), a steer joins only a running turn on this session within the whole ceiling, since a
 * running turn cannot be lowered to it, and a stage never, since it rides whichever turn runs
 * next. When the bound is an API key's, the running turn must be one such a key started too, so
 * a person's turn stays their own. A ceiling that only records, or bounds no power, joins as
 * words without one do. Unknown levels never join.
 *
 * @param runtime - The session's runtime, for its declared modes.
 * @param sessionKey - The session's primary id, as its turns are recorded.
 * @param requested - The disposition asked for.
 * @param ceiling - The ceiling the words were sent with, if any.
 */
function ceilingMayJoin(
  runtime: AgentRuntime,
  sessionKey: string,
  requested: Exclude<MessageDisposition, 'queue'>,
  ceiling: TurnPermissionCeiling | undefined
): boolean {
  if (ceiling === undefined || ceilingOnlyRecords(ceiling)) return true;
  if (ceilingHoldsToDefault(ceiling) && !heldMessageMayJoin(runtime, sessionKey, requested)) {
    return false;
  }
  let bound: TurnPermissionLevel;
  try {
    bound = resolveCeilingLevel(runtime.getCapabilities().permissionModes, ceiling);
  } catch {
    return false;
  }
  if (bound.asks === 'never' && bound.reach === 'everything') return true;
  if (requested !== 'steer') return false;
  const running = spaceTurns().lastTurnLevel(sessionKey);
  if (running === undefined || (ceilingIsByKey(ceiling) && !running.byKey)) return false;
  return fitsWithin(bound, running);
}

/**
 * Whether words that carry a network hold as a mark (`MessageOpts.carriedMarks`, DOR-3561) may
 * land as asked rather than queue: a steer only into a turn on this session that already carries
 * the hold, since a running turn cannot be marked; a stage never, since it rides whatever turn
 * runs next. A mark lowers nothing, so the running turn's level is not compared.
 *
 * @param sessionKey - The session's primary id, as its turns are recorded.
 * @param requested - The disposition asked for.
 */
function carriedHoldMayJoin(
  sessionKey: string,
  requested: Exclude<MessageDisposition, 'queue'>
): boolean {
  return requested === 'steer' && spaceTurns().lastTurnLevel(sessionKey)?.outsider === true;
}

/**
 * Only an explicit send or steer can ask for a protected helper turn. A file
 * upload adds a list ahead of the original message. Keep both intact so the
 * command is still there on retry and in drafts recovered from the queue.
 *
 * @param content - The person's message, including any upload list.
 * @param disposition - Add context carries words and starts no turn.
 */
export function asksForHelpers(content: string, disposition?: MessageDisposition): boolean {
  if (disposition === 'stage') return false;
  const start = 'Please read the following uploaded file(s):\n';
  const split = content.startsWith(start) ? content.indexOf('\n\n') : -1;
  const message =
    split > 0 &&
    content
      .slice(start.length, split)
      .split('\n')
      .every((line) => line.startsWith('- '))
      ? content.slice(split + 2)
      : content;
  return /^\/codex-helpers\s+\S/u.test(message.trimStart());
}

/**
 * Installed commands need their own turn. A protected helper request needs
 * its own filesystem profile even when the running turn has the same level.
 * Other messages still have to pass both the ceiling and carried-mark checks.
 *
 * @param opts - The message with its launch limits.
 * @param sessionKey - The session's primary id.
 * @param requested - The original disposition, preserved in the receipt.
 */
export function mustQueue(
  opts: DispatchMessageOpts,
  sessionKey: string,
  requested: Exclude<MessageDisposition, 'queue'>
): boolean {
  return (
    opts.packageCommand !== undefined ||
    (opts.origin.kind === 'interactive' &&
      opts.runtime.type === 'codex' &&
      opts.permissionCeiling !== undefined &&
      asksForHelpers(opts.content, requested)) ||
    !ceilingMayJoin(opts.runtime, sessionKey, requested, opts.permissionCeiling) ||
    (opts.carriedMarks?.outsider === true && !carriedHoldMayJoin(sessionKey, requested))
  );
}
