/**
 * The wire shapes of sending to an agent directly (spec `send-to-an-agent`
 * §4.2, §4.3, §9.1, §9.6, §15.2): `agent.send`'s input and answer, and the
 * run reads `runs.get` and `runs.halt`. The server, the command line and the
 * generated client read these.
 *
 * The send's input holds no chat, folder, level, runtime or model: a caller
 * names an agent and its words, and the server decides the rest (A2).
 *
 * @module shared/agent-send-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';
import { RunEndingSchema, RunStatusSchema, WaitReasonSchema } from './run-schemas.js';
import { DIRECT_SEND_CALLERS } from './turn-origin.js';
import { SESSION_RELAY_MAX_MESSAGE_LENGTH } from './session-relay.js';

extendZodWithOpenApiOnce();

/**
 * The longest words a send takes: the turn port's cap, less 2,000 characters
 * kept for the label and fence the server adds (§4.2), so a send at the cap
 * always fits.
 */
export const AGENT_SEND_WORDS_MAX = SESSION_RELAY_MAX_MESSAGE_LENGTH - 2_000;

/** The longest wait a send may ask for before it answers, in seconds (§4.2). */
export const AGENT_SEND_WAIT_MAX_SECONDS = 60;

/** A conversation key or an idempotency key: 1 to 128 of `A-Z a-z 0-9 . _ : -`. */
const SendKeySchema = z
  .string()
  .regex(
    /^[A-Za-z0-9._:-]{1,128}$/u,
    'Use 1 to 128 letters, digits, dots, underscores, colons or dashes.'
  );

/** `agent.send`'s input. Strict: an unknown field is refused. */
export const AgentSendInputSchema = z
  .strictObject({
    to: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .describe(
        'The agent: its id, its `dork:agent:` reference, or its address `dork:<space>/<handle>[/<name>]`.'
      ),
    words: z
      .string()
      .min(1)
      .max(AGENT_SEND_WORDS_MAX)
      .describe(`What to say, 1 to ${AGENT_SEND_WORDS_MAX.toLocaleString('en-US')} characters.`),
    conversationKey: SendKeySchema.optional().describe(
      'Keep a conversation: the same key sends to the same chat. Private to this caller. Leave it out for a new chat each time.'
    ),
    idempotencyKey: SendKeySchema.optional().describe(
      'Send the same key on a retry: a repeat of the same request answers the run the first made, and starts nothing new.'
    ),
    waitSeconds: z
      .number()
      .int()
      .min(0)
      .max(AGENT_SEND_WAIT_MAX_SECONDS)
      .optional()
      .describe(
        `How long to wait for the run to end before answering, 0 to ${AGENT_SEND_WAIT_MAX_SECONDS} seconds (default 0). The work itself has no limit.`
      ),
  })
  .openapi('AgentSendInput');

/** `agent.send`'s input. See {@link AgentSendInputSchema}. */
export type AgentSendInput = z.infer<typeof AgentSendInputSchema>;

/** A caller's own level, as asking and reach. */
const CallerLevelSchema = z.object({
  asks: z.enum(['always', 'when-risky', 'never']),
  reach: z.enum(['read', 'edit', 'workspace', 'everything']),
});

/** Who the server says sent it (§4.3). */
export const SendCallerSchema = z
  .object({
    kind: z.enum(DIRECT_SEND_CALLERS),
    name: z.string().describe('The name the audit trail and the chat use.'),
    level: CallerLevelSchema.nullable().describe(
      'The caller’s own level, which bounds the turn; null when the agent’s own level holds.'
    ),
  })
  .openapi('SendCaller');

// runs.get / runs.halt

/** The most characters of a reply a run read carries (§9.1); past it, `truncated: true`. */
export const RUN_REPLY_MAX_CHARS = 200_000;

/** The input of `runs.get` and `runs.halt`: one run, by its id or its `dork:turn:` reference. */
export const RunIdInputSchema = z
  .strictObject({
    // A run id is a ULID, spelled as `AGENT_ID_PATTERN` spells one.
    runId: z
      .string()
      .regex(
        /^(?:dork:turn:)?[0-9A-HJKMNP-TV-Z]{26}$/u,
        'Use a run id or its `dork:turn:` reference.'
      )
      .describe('The run: its id, or its `dork:turn:` reference.'),
  })
  .openapi('RunIdInput');

/** The input of `runs.get` and `runs.halt`. See {@link RunIdInputSchema}. */
export type RunIdInput = z.infer<typeof RunIdInputSchema>;

/** A run's reply, read from its chat when the run is read (§9.1). */
export const RunReplySchema = z
  .object({
    text: z
      .string()
      .nullable()
      .describe('The last message the agent wrote in the run; null when it wrote none.'),
    at: z.string().describe('When that message was written, else when the run ended. ISO 8601.'),
    moreInChat: z
      .boolean()
      .describe(
        'True when the agent wrote more than one message in the run. The chat has the rest.'
      ),
    outsideWords: z
      .boolean()
      .describe(
        'Whether the run’s chat ever held words from outside your team, so the reply may carry them.'
      ),
    truncated: z
      .literal(true)
      .optional()
      .describe(
        `Present when the message was longer than ${RUN_REPLY_MAX_CHARS.toLocaleString('en-US')} characters and was cut.`
      ),
  })
  .openapi('RunReply');

/** A run's reply. See {@link RunReplySchema}. */
export type RunReply = z.infer<typeof RunReplySchema>;

/** `runs.get`'s answer (§9.1). */
export const RunReadSchema = z
  .object({
    run: z.string().describe('The run, as `dork:turn:<runId>`.'),
    runId: z.string(),
    chat: z.string().describe('The chat it runs in, as `dork:chat:<id>`. A link, never a target.'),
    agent: z
      .string()
      .nullable()
      .describe('The agent, as `dork:agent:<id>`; null when none is recorded.'),
    status: RunStatusSchema,
    waiting: WaitReasonSchema.optional().describe('While queued: why it waits.'),
    ending: RunEndingSchema.optional().describe('Once its turn ended: how, as observed.'),
    reply: RunReplySchema.optional().describe('Once its turn ended: the reply.'),
  })
  .openapi('RunRead');

/** `runs.get`'s answer. See {@link RunReadSchema}. */
export type RunRead = z.infer<typeof RunReadSchema>;

/** `runs.halt`'s answer (§9.6). */
export const RunHaltAnswerSchema = z
  .object({
    run: z.string().describe('The run, as `dork:turn:<runId>`.'),
    status: RunStatusSchema.describe('Its status after the call.'),
    stopped: z.boolean().describe('True when this call stopped it.'),
    note: z.string().optional().describe('Why it was not stopped, when that needs saying.'),
  })
  .openapi('RunHaltAnswer');

/** `runs.halt`'s answer. See {@link RunHaltAnswerSchema}. */
export type RunHaltAnswer = z.infer<typeof RunHaltAnswerSchema>;

/** `agent.send`'s answer at acceptance (§4.3), sent `202` with `Location: /api/runs/{runId}`. */
export const AgentSendAnswerSchema = z
  .object({
    run: z.string().describe('The run, as `dork:turn:<runId>`.'),
    runId: z.string(),
    chat: z
      .string()
      .describe('The chat it landed in, as `dork:chat:<id>`. A link, never a target.'),
    agent: z.string().describe('The agent, as `dork:agent:<id>`.'),
    status: RunStatusSchema,
    queuePosition: z
      .number()
      .int()
      .positive()
      .describe('1 means nothing in its chat is ahead of it.'),
    repeat: z
      .boolean()
      .describe('True when an earlier call with this idempotency key made the run.'),
    conversationKey: z.string().optional().describe('The conversation key the run was given.'),
    caller: SendCallerSchema,
    stream: z.string().describe('The run’s stream, where `run.ended` reports the outcome.'),
    reply: RunReplySchema.optional().describe(
      'Present only when `waitSeconds` was above 0 and the run ended in time.'
    ),
    note: z
      .string()
      .optional()
      .describe(
        'Present only when `waitSeconds` was above 0 and the run had not ended in time: ' +
          'the work goes on, and `runs.get` reads its reply later.'
      ),
  })
  .openapi('AgentSendAnswer');

/** `agent.send`'s answer. See {@link AgentSendAnswerSchema}. */
export type AgentSendAnswer = z.infer<typeof AgentSendAnswerSchema>;

/** One frame of a run's stream (§9.2): the `DorkOsEvent` envelope with one of four types. */
const runFrame = <T extends string, P extends z.ZodType>(type: T, payload: P, what: string) =>
  z
    .object({
      seq: z
        .number()
        .int()
        .positive()
        .nullable()
        .describe('Place in this run’s stream; `null` on a snapshot frame, which has no `id:`.'),
      at: z.string().describe('When the server emitted it, ISO 8601.'),
      type: z.literal(type),
      payload,
    })
    .describe(what);

/** What one frame of `GET /api/runs/{runId}/events` holds. */
export const RunStreamEventSchema = z
  .union([
    runFrame(
      'run.status',
      z.object({ status: RunStatusSchema, waiting: WaitReasonSchema.optional() }),
      'The run’s status, first and on every change of status or of why it waits.'
    ),
    runFrame(
      'run.text',
      z.object({ delta: z.string(), snapshot: z.literal(true).optional() }),
      'Words of the reply as they are written; `snapshot: true` holds the whole reply so far. Never sent to an agent.'
    ),
    runFrame('run.held', z.object({}), 'An action of the run waits for a person.'),
    runFrame(
      'run.ended',
      z.object({ ending: RunEndingSchema.optional(), reply: RunReplySchema.optional() }),
      'Last: how the run ended, and its reply. The stream then closes.'
    ),
  ])
  .openapi('RunStreamEvent');

/** One frame of a run's stream. See {@link RunStreamEventSchema}. */
export type RunStreamEvent = z.infer<typeof RunStreamEventSchema>;
