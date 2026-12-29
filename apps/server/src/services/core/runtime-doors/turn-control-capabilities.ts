/**
 * Stopping a chat's turn, stopping one of its background tasks, and reading
 * what waits on it, as capabilities the mount serves on the paths the app
 * always used (DOR-4978):
 *
 * | Capability            | Path                                                  |
 * | --------------------- | ----------------------------------------------------- |
 * | `sessions.interrupt`  | `POST /api/sessions/{sessionId}/interrupt`            |
 * | `sessions.stop_task`  | `DELETE /api/sessions/{sessionId}/tasks/{taskId}`     |
 * | `sessions.queue`      | `GET /api/sessions/{sessionId}/queue`                 |
 * | `chat.stop_background_work` | `POST /api/sessions/{sessionId}/background-stops`     |
 *
 * The calls that start or shape a turn are served in this domain too, each in its own file under
 * `chat-turns/`: sending a message, changing a waiting one, a runtime's own command, a widget click, and an answer
 * to what a chat waits on.
 *
 * ## Who may call them: a person
 *
 * All three are person-only (`audience: 'person'`): an agent, and a program
 * that sends an `Authorization` header, are refused `person_only`. An agent
 * ends its own work by finishing its turn, and stops another chat with
 * `chat.stop`, which the refusal names (`agentsUse`). A person reads every chat the session read guard
 * (`routes/session-read-guard.ts`) lets them read, and no other: each call
 * folds the guard in, as the chat reads do, so a chat they may not read is
 * `session_not_found`, the same answer as a chat that does not exist.
 *
 * Both stops only lower an agent's power, so they work from a sign-in on your
 * network (`network: 'lowers-power'`), as the hand routes did.
 *
 * The work runs on the computer side and is wired in by the composition layer
 * ({@link setTurnControl}), so this front-door module imports no runtime or
 * session code. They refuse with the hand routes' codes and sentences, kept in
 * `runtime-read-refusals.ts`.
 *
 * @module services/core/runtime-doors/turn-control-capabilities
 */
import { z } from 'zod';
import type { BackgroundStopAnswer } from '@dorkos/shared/agent-runtime';
import {
  InterruptReceiptSchema,
  InterruptSessionResponseSchema,
  SessionQueueResponseSchema,
  type InterruptReceipt,
  type InterruptSessionResponse,
  type QueuedMessage,
} from '@dorkos/shared/schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../capabilities/index.js';
import { answerAskCapability } from './chat-turns/answer-ask-capability.js';
import { runCommandIntentCapability } from './chat-turns/command-intent-capability.js';
import { sendWidgetActionCapability } from './chat-turns/widget-action-capability.js';
import { sendMessageCapability } from './chat-turns/send-message-capability.js';
import { queuedMessageCapabilities } from './chat-turns/queued-message-capabilities.js';
import { RUNTIME_READ_SENTENCES as SAYS } from './runtime-read-refusals.js';

/** What a stop of a task concluded: the runtime's receipt, or that there was no such task. */
type TaskStopOutcome =
  | { readonly kind: 'stopped'; readonly receipt: InterruptReceipt }
  | { readonly kind: 'not-running'; readonly sessionKnown: boolean }
  | { readonly kind: 'failed' };

/** What the turn controls ask this computer. */
export interface TurnControl {
  /**
   * Whether this caller may read the chat: the session read guard's rule.
   *
   * @param context - Who calls.
   * @param chatId - A chat id that parsed.
   */
  mayReadChat(context: CapabilityHandlerContext, chatId: string): boolean;
  /**
   * Stop the chat's running turn and empty its queue, as the Stop button does.
   *
   * @param chatId - A chat id that parsed.
   * @param expectedRunId - When watching a saved start, the exact original run to stop.
   */
  interrupt(chatId: string, expectedRunId?: string): Promise<InterruptSessionResponse>;
  /**
   * Stop one background task of the chat, through the turn port to the run
   * that started it (`stopChatTask` in `services/runs`).
   *
   * @param chatId - A chat id that parsed.
   * @param taskId - The task.
   */
  stopChatTask(chatId: string, taskId: string): Promise<TaskStopOutcome>;
  /**
   * Stop every background task the chat holds, whichever reply started it,
   * and save the line that says so (DOR-3844).
   *
   * @param chatId - A chat id that parsed.
   * @param requestId - The request's id, so a retry saves one line.
   */
  stopBackgroundWork(chatId: string, requestId?: string): Promise<BackgroundStopAnswer>;
  /**
   * The messages waiting on the chat, head first.
   *
   * @param chatId - A chat id that parsed.
   */
  queue(chatId: string): QueuedMessage[];
}

/** Set by the running server; absent, every call says DorkOS is still starting. */
let control: TurnControl | undefined;

/**
 * Teach the turn controls where to act.
 *
 * @param next - The controls; `undefined` leaves the calls answering that DorkOS is starting.
 */
export function setTurnControl(next: TurnControl | undefined): void {
  control = next;
}

/** The controls, or the refusal for a server that has not wired them. */
function controlOf(): TurnControl {
  if (!control) {
    throw new CapabilityToolError({ code: 'TURNS_UNAVAILABLE', error: SAYS.turnsNotReady });
  }
  return control;
}

/** UUIDs, as `parseSessionId` (`lib/route-utils.ts`) accepts them for the hand routes. */
const UUID = z.string().uuid();

/** A chat id as the path carries it: checked by the handler, so a bad one keeps its sentence. */
const ChatIdSchema = z.string().describe('The chat, by its session id.');

/**
 * The chat id and the controls, once the id parses and the caller may read the
 * chat: the hand routes' id check, then the session read guard.
 *
 * @param raw - The id from the path.
 * @param context - Who calls.
 * @throws `CHAT_ID_INVALID` for an id that does not parse, the starting
 *   refusal before the controls are wired, and `SESSION_NOT_FOUND` for a chat
 *   this caller may not read.
 */
function readableChat(
  raw: string,
  context: CapabilityHandlerContext
): { id: string; turns: TurnControl } {
  const parsed = UUID.safeParse(raw);
  if (!parsed.success) {
    throw new CapabilityToolError({ code: 'CHAT_ID_INVALID', error: SAYS.invalidChatId });
  }
  const turns = controlOf();
  if (!turns.mayReadChat(context, parsed.data)) {
    throw new CapabilityToolError({ code: 'SESSION_NOT_FOUND', error: 'No chat with that id.' });
  }
  return { id: parsed.data, turns };
}

/** What a refused agent is pointed at instead: its own tool for stopping a chat. */
const AGENTS_USE = 'Agents stop another chat with chat_stop.';

/** What "Stop all background work" did; never a count (`BackgroundStopAnswer`). */
const BackgroundStopAnswerSchema = z
  .enum(['none', 'ended', 'may-remain', 'unsupported'])
  .describe('What became of the chat’s background work.');

/** Why the stops need no permission area: stopping only lowers power. */
const STOP_NOTE = 'stopping: only lowers power';

/** The turn controls on the capability mount. */
export const turnControlDomain: CapabilityDomain = {
  name: 'sessions',
  capabilities: [
    defineCapability({
      id: 'sessions.interrupt',
      title: 'Stop a chat',
      description:
        'Stop the chat’s running turn and take every message waiting on it off its queue. ' +
        'The messages come back in `cancelledQueued`, head first, so nothing typed is lost. ' +
        'With `expectedRunId`, stop only that extension start and leave the queue intact.',
      tier: 'act',
      area: null,
      areaNote: STOP_NOTE,
      network: 'lowers-power',
      input: z.object({
        id: ChatIdSchema,
        expectedRunId: z
          .string()
          .ulid()
          .optional()
          .describe('Stop only this original extension start.'),
      }),
      output: InterruptSessionResponseSchema,
      httpErrors: {
        409: {
          description:
            '`session_start_changed`: the selected original is no longer available to stop',
        },
      },
      surfaces: {
        http: {
          method: 'post',
          path: '/api/sessions/{sessionId}/interrupt',
          params: { sessionId: 'id' },
          audience: 'person',
          agentsUse: AGENTS_USE,
        },
      },
      invoke: async (_deps, input, context) => {
        const { id, turns } = readableChat(input.id, context);
        return turns.interrupt(id, input.expectedRunId);
      },
    }),
    defineCapability({
      id: 'sessions.stop_task',
      title: 'Stop a chat’s background task',
      description:
        'Stop one background task of the chat’s turn. The receipt says how the stop ended; ' +
        '`unconfirmed` and `failed` still mean the stop was asked of a real task. A task that ' +
        'already stopped is refused `task_not_running`.',
      tier: 'act',
      area: null,
      areaNote: STOP_NOTE,
      network: 'lowers-power',
      httpErrors: { 409: { description: '`task_not_running`: that task already stopped' } },
      input: z.object({ id: ChatIdSchema, taskId: z.string().min(1).describe('The task.') }),
      output: z.object({ receipt: InterruptReceiptSchema, taskId: z.string() }),
      surfaces: {
        http: {
          method: 'delete',
          path: '/api/sessions/{sessionId}/tasks/{taskId}',
          params: { sessionId: 'id' },
          audience: 'person',
          agentsUse: AGENTS_USE,
        },
      },
      invoke: async (_deps, input, context) => {
        const { id, turns } = readableChat(input.id, context);
        const outcome = await turns.stopChatTask(id, input.taskId);
        // Only `not-running` is refused: `unconfirmed` and `failed` receipts are
        // answers about a real task (spec `runtime-interrupt-receipts` §2).
        if (outcome.kind === 'stopped') return { receipt: outcome.receipt, taskId: input.taskId };
        if (outcome.kind === 'failed') {
          throw new CapabilityToolError({ code: 'TASK_STOP_FAILED', error: SAYS.taskStopFailed });
        }
        if (outcome.sessionKnown) {
          throw new CapabilityToolError({ code: 'TASK_NOT_RUNNING', error: SAYS.taskNotRunning });
        }
        throw new CapabilityToolError({
          code: 'SESSION_NOT_FOUND',
          error: 'No chat with that id.',
        });
      },
    }),
    defineCapability({
      id: 'sessions.queue',
      title: 'Read what waits on a chat',
      description:
        'The messages accepted for this chat that have not run yet, head first. The same ' +
        'list rides the chat’s snapshot on its event stream.',
      tier: 'observe',
      area: null,
      areaNote: 'reading',
      input: z.object({ id: ChatIdSchema }),
      output: SessionQueueResponseSchema,
      surfaces: {
        http: {
          method: 'get',
          path: '/api/sessions/{sessionId}/queue',
          params: { sessionId: 'id' },
          audience: 'person',
          agentsUse: AGENTS_USE,
        },
      },
      invoke: async (_deps, input, context) => {
        const { id, turns } = readableChat(input.id, context);
        return { queue: turns.queue(id) };
      },
    }),
    sendMessageCapability,
    ...queuedMessageCapabilities,
    runCommandIntentCapability,
    sendWidgetActionCapability,
    answerAskCapability,
  ],
};

/**
 * "Stop all background work" (DOR-3844): the chat family's person-only door
 * (`chat.stop_background_work`), served beside `chat.send` and `chat.read` in
 * the chat domain. It folds in the read guard as the turn controls do, and
 * asks this computer through {@link TurnControl.stopBackgroundWork}.
 */
export const stopBackgroundWorkCapability = defineCapability({
  id: 'chat.stop_background_work',
  title: 'Stop all of a chat’s background work',
  description:
    'Stop every background task the chat holds, whichever reply started it: background ' +
    'commands, helper agents and watchers. It stops what it can see was started by the ' +
    'chat. `none`: nothing was running. `ended`: everything it could see stopped. ' +
    '`may-remain`: some may still be running. `unsupported`: this chat’s runtime cannot ' +
    'say what it runs in the background. On Codex, work started in a reply that is still ' +
    'open is reached by that reply’s own Stop.',
  tier: 'act',
  area: null,
  areaNote: STOP_NOTE,
  network: 'lowers-power',
  input: z.object({
    id: ChatIdSchema,
    requestId: z
      .string()
      .uuid()
      .optional()
      .describe('A fresh id per press, so a retried request saves one line.'),
  }),
  output: z.object({ answer: BackgroundStopAnswerSchema }),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/sessions/{sessionId}/background-stops',
      params: { sessionId: 'id' },
      audience: 'person',
    },
  },
  invoke: async (_deps, input, context) => {
    const { id, turns } = readableChat(input.id, context);
    return { answer: await turns.stopBackgroundWork(id, input.requestId) };
  },
});
