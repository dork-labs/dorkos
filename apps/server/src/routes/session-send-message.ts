/**
 * What sending a chat a message does on this computer, behind `sessions.send_message`
 * (`runtime-doors/chat-turns/send-message-capability.ts`), which checks the caller, the chat id,
 * the message and the account it names first (trigger-only, ADR-0264; accept-only, spec
 * `persistent-session-runtime` §3.3).
 *
 * It does not stream tokens, and does not wait for the chat to be free. It hands the message to
 * the dispatcher, which either starts the turn now or puts it on the chat's durable queue, then
 * answers with the canonical chat id, the message id, the delivery outcome and the queue
 * position. Everything after that (the turn starting, its tokens, its end) arrives on
 * `GET /:id/events`, the single delivery path.
 *
 * **There is no `409` for a busy chat.** A busy chat queues, and the person can edit or remove
 * what is waiting. The write-lock is the mutex one turn window holds, and its inactivity TTL
 * still reclaims a turn that went dark (DOR-782), but it is not an answer this call can give. A
 * detached failure is surfaced INTO the projector so `/events` consumers see it. See
 * `services/session/message-dispatcher.ts` and `trigger-turn.ts` for the orchestration and the
 * lock/error invariants, and `services/session/launch/launch-session.ts` for the binding this
 * shares with every other surface that starts a session from a message.
 *
 * @module routes/session-send-message
 */
import type { Problem } from '@dorkos/shared/problem';
import type { SendMessageResponse } from '@dorkos/shared/schemas';
import { problemBody } from '@dorkos/http-kit';
import {
  dispatchSessionMessage,
  isSessionLaunchRefusal,
} from '../services/session/launch/launch-session.js';
import type {
  MessageToSend,
  SendMessageControl,
} from '../services/core/runtime-doors/chat-turns/send-message-capability.js';
import type { SessionLocationStore } from '../services/core/runtime-seam/session-location-store.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import { asksForHelpers } from '../services/session/message-dispatcher/held-to-default.js';
import { withKeptCeiling } from '../services/session/message-dispatcher/carried-limits.js';
import { sessionExists } from '../services/session/launch/session-exists.js';
import { registeredSpellingOf } from '../services/session/launch/verify-chat-agent.js';
import { httpTurnOrigin } from '../services/session/origin/turn-origin.js';
import { chatStaysOnSentence } from '../lib/sends/chat-stays-on.js';
import { sessionIsReserved } from '../services/record/audit/session-visibility.js';
import { chainAnswered } from './chat-work-answer.js';
import { sessionMessageReceipt } from './session-message-receipt.js';
import {
  isPersonChatWriteRefusal,
  observePersonRoomSeat,
  observePersonChat,
  preparePersonChat,
  personChatMissing,
} from './session-person-birth.js';
import { launchRefusalProblem } from './session-route-replies.js';
import {
  assertChatBoxTurns,
  directLaunchOf,
  handOverChatBox,
  STILL_STARTING,
  type ChatBoxMessage,
} from './session-chat-box.js';
import type { SessionRouteDeps } from './sessions.js';
import { packageCommandMayRun } from '../startup/steps/capability-wiring/command-chat-scope.js';
import { PACKAGE_COMMAND_MESSAGE } from '../services/session/launch/turn-not-started.js';

/** What the send reads of this server: where chats stand, and the turn port. */
type SendDeps = Pick<
  SessionRouteDeps,
  'personBirth' | 'meshCore' | 'roomSessionPlace' | 'turns' | 'staysOn'
>;

/** The answer for a chat that is not there, or is another person's. */
const MISSING = { refused: personChatMissing.body };

/**
 * Build the work behind `sessions.send_message`.
 *
 * @param deps - The session's live placement and registration lookups.
 * @param mayReadChat - The session read guard's rule.
 * @param personBirth - The saved folders and person allocations, when mounted.
 */
export function sendMessageControl(
  deps: SendDeps,
  mayReadChat: SendMessageControl['mayReadChat'],
  personBirth?: SessionLocationStore
): SendMessageControl {
  // A full server mounts the route with the turn port, or does not boot (T6c).
  assertChatBoxTurns(deps.turns);
  return {
    mayReadChat,
    folderRefusal: ({ folderRefusal }, chatId, folders) =>
      folderRefusal(deps.meshCore, folders, chatId),
    isUnusedId: async (chatId, cwd) =>
      !sessionIsReserved(chatId) &&
      // A chat that stays on a computer its agent left is a chat, whatever this computer holds of
      // it, so its caller is checked before it hears where (W18).
      !deps.staysOn?.(chatId) &&
      !(await sessionExists(chatId, cwd).catch(() => true)),
    send: (message) =>
      chainAnswered('POST', '/api/sessions/:id/messages', () =>
        sendMessage(deps, personBirth ?? deps.personBirth, message)
      ),
  };
}

/**
 * Take one checked message, or say why not.
 *
 * `{ kind: 'interactive' }` is what unlocks the trust stop, and this is where that claim is true:
 * a message sent to a chat here came from a person at a control panel holding the session's event
 * stream open. Rooms, tasks and bindings never pass through here, and each names itself at its
 * own call (DOR-2105). A caller presenting an agent identity is not that person: its chat is agent
 * work, so it can read what it started (spec `audit-trail` §3.4), and it seeds no operator stop.
 * Nor is a caller with no agent header but no session of the person's, once an owner exists who
 * could prove themselves (DOR-3330): its message runs as agent work, never as the person.
 * Whoever is not the person may only run a chat where they could start one themselves (DOR-3644),
 * and an agent's launch carries its own marks on. From the network, the turn runs at the runtime's
 * default at most (DOR-3037). `launch` holds all of that.
 *
 * @param deps - The session's live placement and registration lookups.
 * @param store - The saved folders and person allocations, when mounted.
 * @param message - The message; its `launch` is what the capability read of its caller.
 */
async function sendMessage(
  deps: SendDeps,
  store: SessionLocationStore | undefined,
  { chatId: sessionId, request: asked, windowId, launch, sender }: MessageToSend
): Promise<SendMessageResponse | { readonly refused: Problem }> {
  const byPerson = launch.launcher.kind === 'person';
  const source = store && observePersonChat(store, sessionId);
  // An id nobody started is a 404, never a new session (DOR-2712): a stale id
  // used to start a stranger session on the default runtime in the default
  // folder. Starting a chat is said out loud with `create: true`.
  if (asked.create !== true && !(await sessionExists(sessionId, asked.cwd))) {
    return {
      refused: problemBody('session_not_found', {
        detail: 'No session has this id. To start a new one, send create: true.',
      }),
    };
  }

  // A pending room seat opens only for a person, checked as a person-chat birth is: anyone
  // else gets the same missing chat, and nothing is written (DOR-1692).
  const roomSeat =
    !source && asked.create === true
      ? observePersonRoomSeat(
          sessionId,
          {
            refusal: () => sender.personChat.refusal(),
            clearsAgentBar: sender.commandScope.clearsAgentBar,
          },
          deps.roomSessionPlace
        )
      : undefined;
  if (roomSeat === 'refused' || ((roomSeat || source) && !byPerson)) return MISSING;
  const prepared =
    store && source
      ? await preparePersonChat(
          store,
          sessionId,
          sender.personChat,
          source,
          deps.meshCore,
          asked.cwd
        )
      : undefined;
  if (prepared && 'refusal' in prepared) return { refused: prepared.refusal.body };
  // The acknowledged agent, named in any spelling of its folder (DOR-5117).
  if (
    prepared?.registeredAgentPath !== undefined &&
    asked.agentPath !== undefined &&
    registeredSpellingOf(asked.agentPath, [prepared.registeredAgentPath]) === undefined
  )
    return MISSING;
  // Its agent runs on another computer now, so the chat takes no new turn: nothing is saved or
  // queued (W18). Asked last, so only a caller the checks above let into this chat is told where.
  const staysOn = deps.staysOn?.(sessionId);
  if (staysOn) {
    const detail = `${chatStaysOnSentence(staysOn)} Start a new chat with its agent.`;
    return { refused: problemBody('conflict', { detail }) };
  }
  // A seat stands where its room put it, as its agent (the launch reads both from the seat):
  // the body names neither.
  const { cwd: _seatCwd, agentPath: _seatAgent, ...seatRequest } = asked;
  const request = prepared
    ? {
        ...asked,
        ...(prepared.cwd !== undefined && { cwd: prepared.cwd }),
        ...(prepared.registeredAgentPath !== undefined && {
          agentPath: prepared.registeredAgentPath,
        }),
      }
    : roomSeat
      ? seatRequest
      : asked;
  // A person's prepared chat, or the room seat they own and are opening.
  const chatBirthSource = prepared?.binding ?? (roomSeat ? { roomSeat } : undefined);
  // An installed command that cannot run is refused before anything is saved (DOR-4440).
  if (
    request.packageCommand &&
    !(await packageCommandMayRun(
      { personBirth: store, meshCore: deps.meshCore, roomSessionPlace: deps.roomSessionPlace },
      sender.commandScope,
      sessionId,
      request,
      byPerson
    ))
  )
    return {
      refused: problemBody('package_command_unavailable', { detail: PACKAGE_COMMAND_MESSAGE }),
    };
  const clientId = windowId || crypto.randomUUID();
  const message: ChatBoxMessage = {
    sessionId,
    request,
    origin: httpTurnOrigin(!byPerson),
    launch: await helperLaunch(sessionId, request, launch),
    clientId,
    // Who is asking, for a new workspace a workspaceKey names (DOR-2335).
    workspaceCaller: sender.workspaceCaller,
    ...(chatBirthSource ? { personSource: chatBirthSource } : {}),
    sender: sender.messageSender,
    meshCore: deps.meshCore,
  };
  // Through the turn port (T6c, `session-chat-box.ts`). Only a test server,
  // built with no port, takes the launch path directly (DOR-5523 removes it).
  if (deps.turns) {
    return (
      (await handOverChatBox(deps.turns, message)) ?? {
        refused: problemBody('temporarily_unavailable', { detail: STILL_STARTING }),
      }
    );
  }
  const result = await dispatchSessionMessage(
    directLaunchOf(message, { meshCore: deps.meshCore, roomSessionPlace: deps.roomSessionPlace })
  ).catch((error: unknown) => {
    if (chatBirthSource && isPersonChatWriteRefusal(error)) return null;
    throw error;
  });
  if (!result) return MISSING;
  if (isSessionLaunchRefusal(result)) return { refused: launchRefusalProblem(result) };

  // Accepted, so it counts as you writing here (spec `your-activity-first`
  // D4). A dispatch that answered `accepted: false` refused the message and
  // records nothing. An accepted one names the chat's canonical id; the
  // fallback only covers the type, which leaves the field optional. Signing
  // the sending device out stops the chat (DOR-3172).
  if (result.accepted) sender.messageSender.accepted({ accepted: result, sessionId, clientId });

  return sessionMessageReceipt({ ...result, canonicalId: result.canonicalId ?? sessionId });
}

/**
 * Save the ceiling with the original start. Restart recovery may run before
 * Codex has even reported the first helper. An existing binding wins over a
 * launch hint, exactly as it does for the message itself.
 *
 * @param sessionId - The target chat.
 * @param request - The prepared request after the caller and folder checks.
 * @param launch - The caller's original limits.
 * @internal Exported for testing.
 */
export async function helperLaunch(
  sessionId: string,
  request: MessageToSend['request'],
  launch: MessageToSend['launch']
): Promise<MessageToSend['launch']> {
  if (
    launch.launcher.kind !== 'person' ||
    request.packageCommand?.kind === 'selected' ||
    !asksForHelpers(request.content, request.disposition)
  )
    return launch;
  const existing = await runtimeRegistry.resolveSessionRuntime(sessionId, {
    allowUnbound: request.create === true,
  });
  // Two first sends can race. Until the binding is settled, a hint cannot
  // rule out Codex winning. Save the limit on the explicit request now.
  if (existing.bound && existing.type !== 'codex') return launch;
  const ceiling = launch.permissionCeiling;
  if (Array.isArray(ceiling) && !ceiling.length) throw new Error('Empty helper ceiling.');
  return {
    ...launch,
    permissionCeiling: withKeptCeiling(ceiling, { asks: 'when-risky', reach: 'workspace' }),
  };
}
