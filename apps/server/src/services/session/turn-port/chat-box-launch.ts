/**
 * The chat box's launch details on this Mac's computer face (spec
 * `turns-survive-restarts` §3.8, T6c, DOR-5510): the checks the face holds a
 * `chatBox` to, and what it hands the launch path from it, so a message sent
 * by `POST /api/sessions/:id/messages` reaches the launch path exactly as the
 * route's direct call handed it.
 *
 * **The checks, each a refusal before anything is queued:**
 *
 * - only on `interactive` (a person's own turn) and `agent-launch` (any
 *   other caller of the route), and only on a run's first attempt: a
 *   continuation after a restart carries DorkOS's own words;
 * - a `window` is never an id DorkOS writes for itself (`isDorkosWindowId`):
 *   one that was would be read as that caller, a chat's message or a mini
 *   app's, by the dispatcher;
 * - `workspace.caller.trusted: true`, which shows a person a new workspace
 *   without a card, only on `interactive`;
 * - `personSource` only on `interactive`. It is a claim the launch path's
 *   own write compares with the stored source, as it always was.
 * - `packageCommand` only on `interactive`: the installed command a person's
 *   message names, which the launch path checks again (DOR-4440).
 * - `clientContext` must parse, as JSON, with `ClientContextSchema`; one that
 *   does not throws, and the hand-over cancels the run `start_failed`. It
 *   crosses as text until it has a closed shape on the port (DOR-5524).
 *
 * Its own file so `computer-turn-port.ts` stays small.
 *
 * @module services/session/turn-port/chat-box-launch
 */
import { isDorkosWindowId, type ChatBoxPersonSource } from '@dorkos/shared/turn-chat-box';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { ClientContextSchema } from '@dorkos/shared/additional-context';
import type { DispatchSessionMessageOpts } from '../launch/launch-session.js';
import type { ChatBirthSource } from '../launch/resolve-chat-place.js';
import type { MessageDispatchResult } from '../message-dispatcher.js';

/** What a chat box hands the launch path beside what every run hands it. */
export interface ChatBoxLaunch {
  /** The sending window: the turn's lock identity. */
  clientId: string;
  /** The message's id, its queue row's, when the route minted one. */
  messageId?: string;
  /** The request fields only the chat box sets. */
  request: Pick<
    DispatchSessionMessageOpts['request'],
    'create' | 'disposition' | 'context' | 'workspaceKey' | 'workspaceProvider' | 'packageCommand'
  >;
  /** Who asked for a new workspace, and the person's chat source. */
  launch: Pick<DispatchSessionMessageOpts, 'workspaceCaller' | 'chatBirthSource'>;
}

/** The person's chat source is the launch path's own type, both ways (never evaluated). */
const _sourceIn: (source: ChatBirthSource) => ChatBoxPersonSource = (source) => source;
const _sourceOut: (source: ChatBoxPersonSource) => ChatBirthSource = (source) => source;
void _sourceIn;
void _sourceOut;

/**
 * Check a request's chat box and say what the launch path is handed from it,
 * or `undefined` when the request carries none.
 *
 * @param request - The parsed request.
 * @throws Error when the chat box breaks one of the rules above.
 */
export function chatBoxLaunchOf(request: TurnStartRequest): ChatBoxLaunch | undefined {
  const box = request.chatBox;
  if (!box) return undefined;
  const person = request.origin.kind === 'interactive';
  if (!person && request.origin.kind !== 'agent-launch') {
    throw new Error('Only a message sent by the chat box carries its launch details');
  }
  if (request.attempt !== 1) {
    throw new Error('Only a chat box message’s first attempt carries its launch details');
  }
  if (isDorkosWindowId(box.window)) throw new Error('A window may not use an id DorkOS writes');
  if (box.workspace?.caller.trusted === true && !person) {
    throw new Error('Only a person’s own message makes a workspace without asking');
  }
  if (box.create && (!person || request.launcher?.kind !== 'person')) {
    throw new Error("Only a person's own message carries their first chat choice");
  }
  if (box.personSource !== undefined && !person) {
    throw new Error('Only a person’s own message carries their chat’s source');
  }
  if (box.packageCommand !== undefined && !person) {
    throw new Error('Only a person’s own message names an installed command');
  }
  const workspace = box.workspace;
  return {
    clientId: box.window,
    ...(box.messageId !== undefined ? { messageId: box.messageId } : {}),
    request: {
      ...(box.create && { create: true }),
      ...(box.disposition !== undefined ? { disposition: box.disposition } : {}),
      ...(box.clientContext !== undefined
        ? { context: ClientContextSchema.parse(JSON.parse(box.clientContext)) }
        : {}),
      ...(workspace ? { workspaceKey: workspace.key } : {}),
      ...(workspace?.provider !== undefined ? { workspaceProvider: workspace.provider } : {}),
      ...(box.packageCommand !== undefined ? { packageCommand: box.packageCommand } : {}),
    },
    launch: {
      // Absent means not a person, as the launch path reads it: every caller
      // that does not say gets the workspace's approval card.
      ...(workspace ? { workspaceCaller: workspace.caller } : {}),
      ...(box.personSource !== undefined ? { chatBirthSource: box.personSource } : {}),
    },
  };
}

/**
 * Whether the launch path's answer is a steer or a stage that landed without
 * a turn of its own (a native steer, a native stage, a folded stage): it took
 * the words, queued nothing and started nothing.
 *
 * @param result - What the launch path answered for an accepted message.
 */
export function landedWithoutTurn(
  result: Pick<MessageDispatchResult, 'accepted' | 'queued' | 'outcome'>
): boolean {
  // Named, never inferred: an answer that does not say `steer` or `stage` started a turn.
  const applied = result.outcome?.applied;
  return result.accepted && !result.queued && (applied === 'steer' || applied === 'stage');
}
