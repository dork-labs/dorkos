/**
 * The chat box through the turn port (spec `turns-survive-restarts` §3.8,
 * T6c, DOR-5510): `POST /api/sessions/:id/messages` hands its message over
 * with `handOverTurn`, as every other chat caller does, once the route's own
 * checks have passed.
 *
 * The start carries what the route handed the launch path before, and no
 * more: the words, the folder, the agent by its Mesh id, the seed context,
 * the runtime and account hints, who placed the chat and the ceiling and
 * marks its caller carries (`httpLaunchOf`), and the chat box's own details
 * (`chatBox`): the sending window, the disposition, the client's context, the
 * workspace and who asked for it, and a person's chat source.
 *
 * What changes for whom:
 *
 * - **A person's own message** is never held for load and a paused agent
 *   refuses it with today's sentence, so it is handed over or refused. It
 *   waits only while this computer's face is not wired yet.
 * - **An agent's message** waits for a free slot when the computer is full,
 *   and waits while its agent is paused, where it used to be refused. Its
 *   words are kept in its own start until they become a queue row (§3.7).
 *
 * Its own module so `session-send-message.ts` stays small.
 *
 * @module routes/session-chat-box
 */
import type { MoveRunPort } from '../services/session/fleet/carry-over-launch.js';
import type { MeshCore } from '@dorkos/mesh';
import { problemBody } from '@dorkos/http-kit';
import type { SendMessageRequest, SendMessageResponse } from '@dorkos/shared/schemas';
import type { Problem } from '@dorkos/shared/problem';
import type { StartTurnInput, TurnOrigin } from '@dorkos/shared/turn-port';
import type { HandOverNowAnswer, HandOverRefusal } from '@dorkos/shared/turn-hand-over';
import { isDorkosWindowId } from '@dorkos/shared/turn-chat-box';
import type { HttpCallerFacts } from '../services/core/capabilities/context/caller-facts.js';
import { DEFAULT_CWD } from '../lib/resolve-root.js';
import { env } from '../env.js';
import type { ChatBirthSource } from '../services/session/launch/resolve-chat-place.js';
import { auditRefusedLaunch } from '../services/session/launch/launch-audit.js';
import { launchedByOf, launchPlaceRefusal } from '../services/session/launch/launch-caller.js';
import type {
  DispatchSessionMessageOpts,
  SessionLaunchRefusal,
} from '../services/session/launch/launch-session.js';
import { registeredSpellingOf } from '../services/session/launch/verify-chat-agent.js';
import type { httpLaunchOf } from './session-launcher.js';
import type { ChatWorkRefusal } from './chat-work-answer.js';
import { sessionMessageReceipt } from './session-message-receipt.js';
import { isPersonChatWriteRefusal, personChatMissing } from './session-person-birth.js';
import { accountNotAllowedProblem, launchRefusalProblem } from './session-route-replies.js';

/** The turn port, as startup hands it to the session routes. */
export interface SessionTurns {
  /** Save a run and hand it over now (`handOverTurn`); `undefined` before the run record is wired. */
  handOver: (input: StartTurnInput) => Promise<HandOverNowAnswer> | undefined;
  /** The space face: taking back a signed-out window's waiting runs, and a move's run (T6e). */
  port: () => MoveRunPort | undefined;
}

/** One message the route has checked, ready to hand over. */
export interface ChatBoxMessage {
  sessionId: string;
  /** The request, with the person's prepared folder and agent spelling applied. */
  request: SendMessageRequest;
  origin: TurnOrigin;
  /** Who placed the chat, and the ceiling and marks it carries (`httpLaunchOf`). */
  launch: ReturnType<typeof httpLaunchOf>;
  /** The sending window (`X-Client-Id`, or the id the route minted). */
  clientId: string;
  /** Who asked for a new workspace (`workspaceCallerOf`). */
  workspaceCaller: { trusted: boolean; requestedBy?: string };
  /**
   * The message's id, a UUID as the receipt always carried; its queue row's
   * id. `handOverChatBox` mints it.
   */
  messageId?: string;
  /** The person's chat source or owned room seat, when the route prepared one. */
  personSource?: ChatBirthSource;
  /** Records the message once it is accepted, against the sign-in that sent it. */
  sender: NonNullable<HttpCallerFacts['messageSender']>;
  meshCore: Pick<MeshCore, 'listWithPaths'> | undefined;
}

/** What a message sent before the run record is wired is told. */
export const STILL_STARTING = 'DorkOS is still starting. Try again in a moment.';

/**
 * A full server mounted the message route without the turn port. Thrown while
 * the routes are composed, so the server does not boot (as a producer that
 * finds no facts sink does, `computer-side-starts-alone` §5.5).
 */
class SessionTurnsMissingError extends Error {
  /** Name what is missing. */
  constructor() {
    super('The session routes were composed without the turn port (SessionRouteDeps.turns).');
    this.name = 'SessionTurnsMissingError';
  }
}

/**
 * Refuse to mount the message route without the turn port, except on a test
 * server (`NODE_ENV=test`), which the route's own tests build bare and which
 * alone may take the launch path directly.
 *
 * @param turns - The port, as composed.
 * @param nodeEnv - The process's `NODE_ENV`; tests pass another.
 * @throws {SessionTurnsMissingError} On any server but a test one, when the port is missing.
 */
export function assertChatBoxTurns(
  turns: SessionTurns | undefined,
  nodeEnv: string = env.NODE_ENV
): void {
  if (turns === undefined && nodeEnv !== 'test') throw new SessionTurnsMissingError();
}

/** What a window that presents an id DorkOS writes itself is told. */
const RESERVED_WINDOW = 'This window id is reserved. Send the message without it.';

/** What the launch path says of a folder that is no registered agent's. */
const NO_SUCH_AGENT = 'Choose a registered agent before starting this chat';

/**
 * Hand a checked message over through the turn port and say what became of it,
 * or `undefined` when the run record is not wired yet: the route then answers
 * that DorkOS is still starting, and nothing is saved.
 *
 * @param turns - The turn port.
 * @param message - The checked message.
 */
export async function handOverChatBox(
  turns: SessionTurns,
  message: ChatBoxMessage
): Promise<SendMessageResponse | ChatWorkRefusal | undefined> {
  const { request, sessionId, clientId, sender } = message;
  // A window may not present an id DorkOS writes for a caller of its own
  // (a chat's, a mini app's, a beat's): the dispatcher would read it as one.
  if (isDorkosWindowId(clientId)) {
    return { refused: problemBody('invalid_request', { detail: RESERVED_WINDOW }) };
  }
  const agentId = request.agentPath === undefined ? null : agentIdAt(message, request.agentPath);
  if (agentId === undefined) return { refused: unregisteredAgent(message) };
  const messageId = crypto.randomUUID();
  let answered: Promise<HandOverNowAnswer> | undefined;
  let answer: HandOverNowAnswer;
  try {
    answered = turns.handOver(chatBoxStart({ ...message, messageId }, agentId));
    if (!answered) return undefined;
    answer = await answered;
  } catch (error) {
    // Refused before anything was saved, with the plain sentence: words past
    // the port's cap, or a request it cannot carry.
    if (error instanceof Error && error.name === 'TurnStartRefusedError') {
      return { refused: problemBody('invalid_request', { detail: error.message }) };
    }
    // The person's chat source no longer matches, thrown by the launch path's
    // own write: the run is cancelled, and the answer is today's.
    if (message.personSource && isPersonChatWriteRefusal(error)) {
      return { refused: personChatMissing.body };
    }
    throw error;
  }
  if (answer.kind === 'refused') return { refused: refusedHandOver(answer) };
  const outcome =
    answer.kind === 'handed' && answer.receipt
      ? answer.receipt.outcome
      : {
          messageId,
          requested: request.disposition ?? 'queue',
          applied: 'queue' as const,
        };
  const accepted = {
    canonicalId: answer.kind === 'handed' ? (answer.receipt?.canonicalId ?? sessionId) : sessionId,
    outcome,
    queuePosition:
      answer.kind === 'handed' ? (answer.receipt?.queuePosition ?? 1) : answer.queuePosition,
    ...(answer.kind === 'handed' && answer.receipt?.warnings
      ? { warnings: answer.receipt.warnings }
      : {}),
  };
  // Accepted, so it counts as you writing here; signing the sending device
  // out takes back what it sent, waiting runs included.
  sender.accepted({ accepted, sessionId, clientId, runId: answer.runId }, (runId) =>
    Boolean(turns.port()?.withdraw(runId, 'signed_out'))
  );
  return sessionMessageReceipt(accepted);
}

/**
 * What the route hands the launch path when it calls it directly, as it did
 * before T6c and still does on a test server built with no turn port
 * (`assertChatBoxTurns`). The parity tests hold the port's hand-over to it,
 * field by field. DOR-5523 moves the route's own tests onto the port and
 * deletes this and the direct branch.
 *
 * @param message - The checked message.
 * @param place - Mesh and the room binding port, which the launch path reads.
 */
export function directLaunchOf(
  message: ChatBoxMessage,
  place: Pick<DispatchSessionMessageOpts, 'meshCore' | 'roomSessionPlace'>
): DispatchSessionMessageOpts & { countsTowardLaunchCap?: false } {
  return {
    origin: message.origin,
    ...message.launch,
    sessionId: message.sessionId,
    request: message.request,
    ...(message.personSource ? { chatBirthSource: message.personSource } : {}),
    clientId: message.clientId,
    meshCore: place.meshCore,
    roomSessionPlace: place.roomSessionPlace,
    workspaceCaller: message.workspaceCaller,
  };
}

/**
 * The start the port is handed for a checked message. See the module
 * documentation for what it carries.
 *
 * @param message - The checked message.
 * @param agentId - The agent the message names, by its Mesh id; `null` for none.
 * @internal Exported for testing.
 */
export function chatBoxStart(message: ChatBoxMessage, agentId: string | null): StartTurnInput {
  const { request, launch } = message;
  const person = message.origin.kind === 'interactive';
  return {
    sessionId: message.sessionId,
    content: request.content,
    origin: message.origin,
    tier: 'owner',
    ...(request.cwd ? { cwd: request.cwd } : {}),
    ...(agentId !== null ? { agentId } : {}),
    ...(request.seedContext !== undefined ? { seedContext: request.seedContext } : {}),
    ...(request.runtime ? { runtime: request.runtime } : {}),
    ...(request.account !== undefined ? { accountHint: request.account } : {}),
    launcher: launch.launcher,
    ...(launch.permissionCeiling !== undefined
      ? { permissionCeiling: launch.permissionCeiling }
      : {}),
    ...(launch.carriedMarks ? { carriedMarks: launch.carriedMarks } : {}),
    chatBox: {
      window: message.clientId,
      ...(person &&
        launch.launcher.kind === 'person' &&
        request.create === true && { create: true as const }),
      ...(message.messageId !== undefined ? { messageId: message.messageId } : {}),
      ...(request.disposition !== undefined ? { disposition: request.disposition } : {}),
      ...(request.context !== undefined ? { clientContext: JSON.stringify(request.context) } : {}),
      ...(request.workspaceKey
        ? {
            workspace: {
              key: request.workspaceKey,
              ...(request.workspaceProvider !== undefined
                ? { provider: request.workspaceProvider }
                : {}),
              // Only a person's own message makes a workspace without asking;
              // the computer face refuses `trusted` on any other.
              caller: {
                ...message.workspaceCaller,
                trusted: person && message.workspaceCaller.trusted,
              },
            },
          }
        : {}),
      ...(message.personSource !== undefined && person
        ? { personSource: message.personSource }
        : {}),
      ...(request.packageCommand !== undefined && person
        ? { packageCommand: request.packageCommand }
        : {}),
    },
  };
}

/**
 * The Mesh id of the agent whose home is the folder named, in any spelling,
 * or `undefined` when no registered agent lives there.
 */
function agentIdAt(message: ChatBoxMessage, agentPath: string): string | undefined {
  const agents = message.meshCore?.listWithPaths();
  const spelled = registeredSpellingOf(
    agentPath,
    agents?.map((agent) => agent.projectPath)
  );
  return spelled === undefined ? undefined : agents?.find((a) => a.projectPath === spelled)?.id;
}

/**
 * A folder that is no registered agent's, answered as the launch path did:
 * a caller other than the person is held to its own place first, on what the
 * request names (DOR-3644), and only then told no agent lives there.
 */
function unregisteredAgent(message: ChatBoxMessage): Problem {
  const { request, launch } = message;
  const named = request.cwd ?? (request.workspaceKey ? DEFAULT_CWD : undefined);
  const place = {
    ...(named !== undefined ? { cwd: named, defaulted: request.cwd === undefined } : {}),
    ...(request.agentPath !== undefined ? { agentPath: request.agentPath } : {}),
  };
  const refusal = launchPlaceRefusal(message.meshCore, launch.launcher, place);
  if (refusal) {
    const by = launchedByOf(message.meshCore, launch.launcher);
    auditRefusedLaunch(message.sessionId, refusal, by, place);
    return launchRefusalProblem({
      refused: 'DESK_NOT_OWN',
      message: refusal.message,
      launcherRefused: refusal.code,
    });
  }
  return launchRefusalProblem({ refused: 'INVALID_AGENT_PATH', message: NO_SUCH_AGENT });
}

/** A refusal at the computer face's door, answered with the launch path's own code and sentence. */
function refusedHandOver(answer: Extract<HandOverNowAnswer, { kind: 'refused' }>): Problem {
  const refusal: HandOverRefusal | undefined = answer.refusal;
  // The chat's account is out: nothing was sent, and the composer offers the
  // continue choices from the chat's usage limit (DOR-5190).
  if (answer.reason === 'account_out') {
    return problemBody('conflict', {
      detail: refusal?.message ?? 'This chat’s account is out of usage.',
    });
  }
  if (refusal?.account) {
    const { projectName, accountId } = refusal.account;
    return accountNotAllowedProblem({
      message: refusal.message,
      accountId,
      project: projectName === null ? null : { name: projectName },
    });
  }
  // The launch path threw for a runtime its agent's computer does not run; the
  // route answered that as a failure, and still does.
  if (answer.reason === 'runtime_mismatch') throw new Error('COMPUTER_RUNTIME_MISMATCH');
  if (!refusal) {
    return launchRefusalProblem({ refused: 'INVALID_AGENT_PATH', message: NO_SUCH_AGENT });
  }
  return launchRefusalProblem({
    refused: refusal.code as SessionLaunchRefusal['refused'],
    message: refusal.message,
    ...(refusal.agentId !== undefined ? { agentId: refusal.agentId } : {}),
    ...(refusal.launcherRefused !== undefined
      ? {
          launcherRefused: refusal.launcherRefused as NonNullable<
            SessionLaunchRefusal['launcherRefused']
          >,
        }
      : {}),
  });
}
