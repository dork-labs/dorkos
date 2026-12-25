/**
 * The A2A methods, answered by DorkOS's direct send (spec `send-to-an-agent`
 * §11.1). One handler serves one request, over the port the host bound to that
 * request's caller:
 *
 * - `message/send` is `agent.send`. The message's `messageId` is the
 *   idempotency key, so a peer that sends one message twice starts one run.
 *   Its `contextId` is the conversation key; with none, the key is made from
 *   the `messageId`, so a retry of that message makes the same key and
 *   answers the first run. A blocking call waits up to 60 seconds and answers
 *   the task as it stands then.
 * - A `taskId` on a message is a follow-up: a new run in that task's
 *   conversation, answered as a new task.
 * - `tasks/get` is `runs.get`; `tasks/cancel` is `runs.halt`;
 *   `message/stream` and `tasks/resubscribe` are the run's own stream.
 *
 * There is no time limit on the work, and nothing is stored here: the task
 * is the run.
 *
 * @module a2a-gateway/send-request-handler
 */
import { createHash } from 'node:crypto';
import {
  Role,
  TaskState,
  type AgentCard,
  type Message,
  type StreamResponse,
  type Task,
  type TaskPushNotificationConfig,
} from '@a2a-js/sdk';
import {
  ExtendedAgentCardNotConfiguredError,
  PushNotificationNotSupportedError,
  RequestMalformedError,
  TaskNotFoundError,
  UnsupportedOperationError,
} from '@a2a-js/sdk/errors';
import type { A2ARequestHandler } from '@a2a-js/sdk/server';
import { AGENT_SEND_WAIT_MAX_SECONDS } from '@dorkos/shared/agent-send-schemas';
import type { RunStreamEvent } from '@dorkos/shared/agent-send-schemas';
import type { RunStatus } from '@dorkos/shared/run-schemas';
import { buildMessage, emptyToUndefined, messageWords, textPart } from './a2a-model.js';
import { generateFleetCard } from './agent-card-generator.js';
import { UNEXPECTED_ERROR } from './guarded-port.js';
import { agentIdOf, isFinalState, taskOf, taskStateOf, taskStatusOf } from './task-states.js';
import {
  A2aRefusal,
  NO_SUCH_AGENT,
  type A2aRun,
  type A2aSendPort,
  type CardGeneratorConfig,
} from './types.js';

/** What a key a caller sends must look like: `agent.send`'s key rule. */
const SEND_KEY = /^[A-Za-z0-9._:-]{1,128}$/u;

/** The statuses a run ends in; its stream says how with `run.ended`. */
const ENDS: ReadonlySet<RunStatus> = new Set(['ended', 'settled', 'cancelled', 'superseded']);

/** The one artifact a task's streamed reply is written to. */
const REPLY_ARTIFACT = 'reply';

/** Task not found, naming the id the caller asked for. */
const taskNotFound = (taskId: string) => new TaskNotFoundError(`Task not found: ${taskId}`);

/**
 * What a refusal from the port becomes on the wire: about the task `taskId`,
 * or about a send when none is given.
 */
function wireError(error: unknown, taskId?: string): unknown {
  // The port is guarded (`guarded-port.ts`); an error's own words never leave here either way.
  if (!(error instanceof A2aRefusal)) return new Error(UNEXPECTED_ERROR);
  // A task id that is not a run id (a task from before the upgrade was a
  // UUID) names no run, so it is not found rather than malformed.
  if (taskId !== undefined && error.kind !== 'refused') return taskNotFound(taskId);
  if (error.kind === 'not_found') return new RequestMalformedError(NO_SUCH_AGENT);
  if (error.kind === 'invalid_request') return new RequestMalformedError(error.message);
  return new Error(error.message);
}

/** The conversation key made for a message with no `contextId`: the same for a retry. */
function madeKey(messageId: string): string {
  return `a2a-${createHash('sha256').update(messageId).digest('hex').slice(0, 40)}`;
}

/** Where a message goes: the agent and the conversation key. */
interface SendTarget {
  readonly agentId: string;
  readonly conversationKey: string;
}

/** What a handler is built from: the port for this request, the cards' settings. */
export interface SendRequestHandlerInit {
  /** DorkOS's direct send, bound to this request's caller. */
  readonly port: A2aSendPort;
  /** The card settings. */
  readonly config: CardGeneratorConfig;
  /** The agent the URL bound, if any. */
  readonly boundAgentId?: string;
  /** Aborts when the client leaves, so a stream stops reading the run at once. */
  readonly signal: AbortSignal;
}

/**
 * The A2A request handler over the direct send. See the module doc.
 */
export class SendRequestHandler implements A2ARequestHandler {
  private readonly port: A2aSendPort;
  private readonly config: CardGeneratorConfig;
  private readonly boundAgentId: string | undefined;
  private readonly signal: AbortSignal;

  /**
   * Answer one request over its caller's port.
   *
   * @param init - The port, the card settings, the bound agent and the request's end.
   */
  constructor(init: SendRequestHandlerInit) {
    this.port = init.port;
    this.config = init.config;
    this.boundAgentId = init.boundAgentId;
    this.signal = init.signal;
  }

  /** The fleet card, as this caller sees it. */
  async getAgentCard(): Promise<AgentCard> {
    return generateFleetCard([...this.port.agents()], this.config);
  }

  /** No extended card. */
  async getAuthenticatedExtendedAgentCard(): Promise<AgentCard> {
    throw new ExtendedAgentCardNotConfiguredError();
  }

  /** `agent.send`, then the task as it stands, or after up to 60 seconds when blocking. */
  async sendMessage(params: {
    message: Message | undefined;
    configuration?: unknown;
  }): Promise<Task> {
    const message = this.messageOf(params.message);
    const target = await this.targetOf(message);
    const wait = returnsAtOnce(params.configuration) ? 0 : AGENT_SEND_WAIT_MAX_SECONDS;
    const run = await this.sendAndRead(message, target, wait);
    return taskOf(run, [echo(message, run)]);
  }

  /** `agent.send`, then the run's stream as task events. */
  async *sendMessageStream(params: {
    message: Message | undefined;
  }): AsyncGenerator<StreamResponse, void, undefined> {
    const message = this.messageOf(params.message);
    const target = await this.targetOf(message);
    const run = await this.sendAndRead(message, target, 0);
    yield* this.follow(run, [echo(message, run)]);
  }

  /** `runs.get`. */
  async getTask(params: { id: string }): Promise<Task> {
    return taskOf(await this.readRun(params.id));
  }

  /** `runs.halt`, then the task as it stands. */
  async cancelTask(params: { id: string }): Promise<Task> {
    await this.readRun(params.id);
    try {
      await this.port.halt(params.id);
    } catch (error) {
      throw wireError(error, params.id);
    }
    return taskOf(await this.readRun(params.id));
  }

  /** The run's stream, from now. */
  async *resubscribe(params: { id: string }): AsyncGenerator<StreamResponse, void, undefined> {
    yield* this.follow(await this.readRun(params.id), []);
  }

  /** Tasks are runs; listing them is not offered here. */
  async listTasks(): Promise<never> {
    throw new UnsupportedOperationError('Listing tasks is not supported. Read a task by its id.');
  }

  /** Push notifications are not offered. */
  async createTaskPushNotificationConfig(): Promise<TaskPushNotificationConfig> {
    throw new PushNotificationNotSupportedError();
  }

  /** Push notifications are not offered. */
  async getTaskPushNotificationConfig(): Promise<TaskPushNotificationConfig> {
    throw new PushNotificationNotSupportedError();
  }

  /** Push notifications are not offered. */
  async listTaskPushNotificationConfigs(): Promise<never> {
    throw new PushNotificationNotSupportedError();
  }

  /** Push notifications are not offered. */
  async deleteTaskPushNotificationConfig(): Promise<void> {
    throw new PushNotificationNotSupportedError();
  }

  /** The message, with an id `agent.send` takes as its idempotency key. */
  private messageOf(message: Message | undefined): Message {
    if (!message) throw new RequestMalformedError('The request has no message.');
    if (!SEND_KEY.test(message.messageId)) {
      throw new RequestMalformedError(
        'messageId must be 1 to 128 letters, digits, dots, underscores, colons or dashes.'
      );
    }
    return message;
  }

  /** The run a task id names, for this caller, or task not found. */
  private async readRun(taskId: string): Promise<A2aRun> {
    let run: A2aRun;
    try {
      run = await this.port.read(taskId);
    } catch (error) {
      throw wireError(error, taskId);
    }
    // A per-agent endpoint answers only that agent's tasks.
    if (this.boundAgentId !== undefined && agentIdOf(run) !== this.boundAgentId) {
      throw taskNotFound(taskId);
    }
    return run;
  }

  /**
   * The agent and conversation a message goes to: a follow-up's task's, else
   * the agent the URL or `metadata.agentId` names and the message's
   * `contextId`, or a key made from its `messageId`.
   */
  private async targetOf(message: Message): Promise<SendTarget> {
    const contextId = emptyToUndefined(message.contextId);
    const taskId = emptyToUndefined(message.taskId);
    if (taskId !== undefined) {
      const run = await this.readRun(taskId);
      const agentId = agentIdOf(run);
      if (agentId === undefined || run.conversationKey === null) throw taskNotFound(taskId);
      if (contextId !== undefined && contextId !== run.conversationKey) {
        throw new RequestMalformedError('contextId does not match the task’s context.');
      }
      return { agentId, conversationKey: run.conversationKey };
    }
    const named = (message.metadata as Record<string, unknown> | undefined)?.agentId;
    const agentId = this.boundAgentId ?? (typeof named === 'string' ? named : undefined);
    if (!agentId) throw new RequestMalformedError('The message names no agent.');
    if (contextId !== undefined && !SEND_KEY.test(contextId)) {
      throw new RequestMalformedError(
        'contextId must be 1 to 128 letters, digits, dots, underscores, colons or dashes.'
      );
    }
    return { agentId, conversationKey: contextId ?? madeKey(message.messageId) };
  }

  /** Send the message and read its run back, as the task answers it. */
  private async sendAndRead(
    message: Message,
    target: SendTarget,
    waitSeconds: number
  ): Promise<A2aRun> {
    const words = messageWords(message);
    if (words.length === 0) throw new RequestMalformedError('The message has no text.');
    try {
      const sent = await this.port.send({
        to: target.agentId,
        words,
        idempotencyKey: message.messageId,
        conversationKey: target.conversationKey,
        ...(waitSeconds > 0 ? { waitSeconds } : {}),
      });
      return await this.port.read(sent.runId);
    } catch (error) {
      throw wireError(error);
    }
  }

  /** The task now, then each change the run's stream reports, until it ends. */
  private async *follow(
    run: A2aRun,
    history: readonly Message[]
  ): AsyncGenerator<StreamResponse, void, undefined> {
    const first = taskOf(run, history);
    yield { payload: { $case: 'task', value: first } };
    if (first.status && isFinalState(first.status.state)) return;
    const ids = { taskId: run.runId, contextId: run.conversationKey ?? '' };
    const translate = new StreamTranslator(ids, first.status?.state);
    try {
      for await (const frame of this.port.stream(run.runId, this.signal)) {
        const out = translate.next(frame);
        if (out) yield out;
        if (frame.type === 'run.ended') return;
      }
    } catch (error) {
      throw wireError(error, run.runId);
    }
  }
}

/**
 * Turns the run's frames into task events: a status update for each change of
 * state or wait, the reply's words as one appended artifact, and the run's
 * ending as the last status.
 */
class StreamTranslator {
  private status: RunStatus = 'queued';
  private held = false;
  private lastLine: string | undefined;
  private wroteText = false;

  constructor(
    private readonly ids: { readonly taskId: string; readonly contextId: string },
    private lastState: TaskState | undefined
  ) {}

  next(frame: RunStreamEvent): StreamResponse | undefined {
    switch (frame.type) {
      case 'run.status': {
        this.status = frame.payload.status;
        if (ENDS.has(this.status)) return undefined;
        return this.statusEvent({ status: this.status, waiting: frame.payload.waiting });
      }
      case 'run.held':
        this.held = true;
        return this.statusEvent({ status: this.status });
      case 'run.text':
        return this.textEvent(frame.payload.delta, frame.payload.snapshot === true);
      case 'run.ended': {
        const status = ENDS.has(this.status) ? this.status : 'ended';
        const { ending, reply } = frame.payload;
        return this.statusEvent({ status, ending, reply }, { always: true });
      }
    }
  }

  private statusEvent(
    run: Parameters<typeof taskStateOf>[0],
    options: { always?: boolean } = {}
  ): StreamResponse | undefined {
    const status = taskStatusOf({ ...run, held: this.held }, this.ids);
    const line = status.message ? wordsOf(status.message) : undefined;
    if (!options.always && status.state === this.lastState && line === this.lastLine) {
      return undefined;
    }
    this.lastState = status.state;
    this.lastLine = line;
    return {
      payload: {
        $case: 'statusUpdate',
        value: { ...this.ids, status, metadata: undefined },
      },
    };
  }

  private textEvent(delta: string, snapshot: boolean): StreamResponse | undefined {
    // An empty snapshot drops the words so far: the run went back in line, and starts over.
    if (delta === '' && !(snapshot && this.wroteText)) return undefined;
    const append = this.wroteText && !snapshot;
    this.wroteText = true;
    return {
      payload: {
        $case: 'artifactUpdate',
        value: {
          ...this.ids,
          artifact: {
            artifactId: REPLY_ARTIFACT,
            name: 'Reply',
            description: '',
            parts: [textPart(delta)],
            metadata: undefined,
            extensions: [],
          },
          append,
          lastChunk: false,
          metadata: undefined,
        },
      },
    };
  }
}

/** The text of a one-part message. */
function wordsOf(message: Message): string | undefined {
  const content = message.parts[0]?.content;
  return content?.$case === 'text' ? content.value : undefined;
}

/** The caller's message as the task's history holds it: in that task and context. */
function echo(message: Message, run: A2aRun): Message {
  return {
    ...buildMessage({ role: Role.ROLE_USER, text: '', messageId: message.messageId }),
    parts: message.parts,
    taskId: run.runId,
    contextId: run.conversationKey ?? '',
  };
}

/** Whether a send asked to be answered at once (v1.0 `returnImmediately`, v0.3 `blocking: false`). */
function returnsAtOnce(configuration: unknown): boolean {
  if (typeof configuration !== 'object' || configuration === null) return false;
  return (configuration as { returnImmediately?: unknown }).returnImmediately === true;
}
