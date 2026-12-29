/**
 * What starts a turn: the {@link TurnOrigin} union, its schema, and the word
 * it travels as on the agent-computer wire. Split out of `turn-port.ts`,
 * which re-exports all of it, so each file stays readable.
 *
 * @module shared/turn-origin
 */
import { z } from 'zod';
import { AgentComputerTurnOriginSchema } from './session-relay-agent-computer.js';

/**
 * What is starting this turn, as the thing that knows describes itself.
 *
 * One member per turn-starting surface in the server. None of them names a
 * permission mode: mapping a surface onto a power level is
 * `permissionSeedForOrigin`'s job, which stays in the server beside the write
 * it decides (`apps/server/src/services/session/origin/turn-origin.ts`, which
 * also re-exports this type from its old path).
 *
 * A member is a bare discriminant unless a field changes an answer somebody
 * reads. Ids nothing reads are not carried "for later".
 */
export type TurnOrigin =
  /**
   * A person is here, watching. `POST /api/sessions/:id/messages` is the only
   * caller: a message posted there came from somebody holding that session's
   * event stream open, so a stop they configured is a stop they can answer.
   */
  | { readonly kind: 'interactive' }
  /**
   * The owner sent this from their own DorkOS on the web, through the session
   * relay (`services/core/session-relay/`): a viewer holds the chat's stream
   * open through the relay, the way `interactive`'s person holds it open here.
   * The relay is the owner, never an outsider, so the words are the owner's
   * own typing.
   *
   * `newChat` says the message opens a chat started from the web: at most
   * `WEB_NEW_CHATS_MAX` (`turn-hand-over.ts`) of those run at once, and one past that waits
   * for a slot (admission, spec `turns-survive-restarts` §3.5, T6).
   */
  | { readonly kind: 'session-relay'; readonly newChat?: true }
  /**
   * A room turn — unattended, because a room triggers a turn into the dark.
   *
   * `externalAuthor` says whether the message that triggered it came from
   * somebody off this machine (a bridged Telegram or Slack chat). A bridged
   * chat is a projection of a relay binding into a room, and a binding carries
   * its own grant precisely because nobody picked a level for strangers
   * (DOR-604), so that is the one fact which changes a room's answer.
   */
  | { readonly kind: 'room'; readonly externalAuthor: boolean }
  /**
   * A scheduled task's run, whether the timer fired it or a person pressed
   * "Run now".
   *
   * Seeded with no mode: a run's power comes off
   * `pulse_schedules.permission_mode`, decided once at CREATE, and it reaches
   * the runtime through `ensureSession`/`sendMessage` rather than through this
   * row. Whether it should also reach the row is DOR-2100, which will add
   * whatever it needs to read here.
   */
  | { readonly kind: 'schedule' }
  /**
   * A chat binding created a session for an inbound message — Telegram, Slack,
   * a webhook. The binding carries the grant a person set on it, and an absent
   * grant there is NOT consent (DOR-604), so nothing about the operator's own
   * level may be seeded onto the row.
   */
  | { readonly kind: 'relay-binding' }
  /**
   * One agent addressed another directly over the relay (a publish to a mesh
   * endpoint stamped as one of our agents; agents' own send tool for this
   * retired with spec `spin-off-chats`, which routes them through chats). Nobody created a session for it and nobody is watching it;
   * like a binding, it carries its own grant and seeds no operator stop.
   */
  | { readonly kind: 'agent-dm' }
  /**
   * A message on the relay addressed to an agent, from a sender that is NOT one
   * of our agents: the A2A gateway (another company's agent), an external MCP
   * client, or a hand-built publish. It arrives on the same agent subject an
   * agent's own publish does, so the stamped sender is the only fact that
   * tells it apart, and it gets its own member so that a later change letting
   * our own agents' DMs follow a configured level can never carry it along
   * (spec `trusted-by-default-flip` §4).
   */
  | { readonly kind: 'outside-sender' }
  /**
   * A connector event woke an agent up (`services/connectors/events/`). Same
   * rule as a binding: the subscription a person approved is the grant, so the
   * row seeds no operator stop.
   */
  | { readonly kind: 'connector-event' }
  /**
   * An agent started this session through the `session_start` tool, or by
   * posting to `POST /api/sessions/:id/messages` with its identity. Nobody
   * chose a trust stop for it: the operator's stop is a promise about a person
   * who can answer, and the agent that asked for the session is not that
   * person. So the row seeds no operator stop. Its power is the mode the tool
   * grants: the calling chat's own live level or lower, checked against that
   * ceiling and always written to the row (spec `inherited-start-permission`).
   *
   * `launchedBy` names who chose where it runs (DOR-3644): the agent's Mesh id,
   * its home, or `unidentified`. The binding row keeps it.
   */
  | { readonly kind: 'agent-launch'; readonly launchedBy?: string }
  /**
   * An extension started work in a new chat (spec `flow-multiproject` §7.7):
   * a person's click on an outcome button (`api.startWork`), or the
   * extension's own rules deciding it (`ctx.sessions.start`). Either way the
   * chat is a new one in the person's own project, doing the person's work, so
   * it is born with the new-session defaults a person's chat gets: the seam
   * must not change the permission mode, in either direction.
   */
  | { readonly kind: 'extension-start' }
  /**
   * An extension's server half sent one of the person's agents a message
   * (`ctx.agent.send`, DOR-2683), opening the chat it keeps with that agent
   * on the first one. The words are app data, not a person's request, and
   * the extension is not the person the operator's stop was set for, so the
   * row seeds no operator stop — like a connector event waking an agent.
   * Sent into a chat that already exists, it changes nothing: that row was
   * bound first and keeps its power.
   */
  | { readonly kind: 'extension-message' }
  /**
   * Another chat sent this one a message (`chat_send`, a spin-off's report,
   * spec `spin-off-chats`), or opened an agent's DM chat to send the first.
   * A chat it OPENS is born at the operator's configured stop, the same as a
   * room turn by a local author, and every turn a message starts is held to
   * the sending chat's level by a ceiling the dispatcher reads at launch. So a
   * message runs at the stricter of the two, and never carries more power than
   * the chat that sent it. Seeding nothing here used to mean the runtime's
   * Default, which made that stricter of the two always Default: two Full
   * autonomy agents talking held each other to asking, and every reply after
   * the first kept it that way.
   */
  | { readonly kind: 'chat-message' }
  /**
   * A limited session's work carried over to a new session on another account
   * (spec `claude-account-fleet` D9), by a person or by the account advisor.
   * The new session's settings row is copied from the source session before
   * the send, and that copy is the power: this origin adds none.
   */
  | { readonly kind: 'account-handoff' }
  /**
   * A limited session's account reset and core resumed the SAME session by
   * itself (spec `claude-account-fleet` D9 "Wait, then resume by itself"). The
   * session is already bound, so its settings row decides its power: this
   * origin adds none.
   */
  | { readonly kind: 'account-resume' }
  /**
   * DorkOS starts a turn in a chat that is already bound, to hand it the
   * outcome of something it was waiting on (an approval's verdict, a finished
   * sign-in, a connector's answer, a hand-off that ended, work a restart cut
   * short). It never opens a chat. Nobody typed it, and the chat's own row is
   * its power, so it seeds nothing. A carry-on after an account's reset is
   * `account-resume`, not this.
   */
  | {
      readonly kind: 'resume';
      /**
       * Set when it says a message this chat sent, or its own report, was never
       * delivered: it waits in line as that did, and tells nobody if it is given up.
       */
      readonly about?: 'undelivered-message' | 'undelivered-report';
      /** The scheduled thing behind the turn that sent that message, so this turn counts as it too. */
      readonly scheduledOrigin?: 'run' | 'heartbeat';
    }
  /**
   * An agent's own heartbeat (spec `heartbeats` §7.2): a turn the beat runner
   * starts in the agent's beat chat for the day, when a beat found work.
   * Nobody started it by typing, and nobody is waiting on it, the same as a
   * room turn by a local author: trusted by default, at the operator's
   * configured stop. The origin seeds the chat's row once; whether a LATER turn
   * in that chat is a beat is the live registry's question
   * (`services/heartbeats/beat-turns.ts`), so a person typing in the beat chat
   * is an ordinary turn.
   */
  | { readonly kind: 'heartbeat' }
  /**
   * A watcher (a mini app) woke a chat that asked it to watch something,
   * through a registration the chat made by calling the watcher's tool. The
   * words are the app's, never a person's: every such turn carries the outside
   * mark and its words are fenced (spec `one-wake-and-watchers` §6). It never
   * opens a chat, it seeds nothing, and the chat's own row is its power.
   */
  | { readonly kind: 'watcher-wake' }
  /**
   * DorkOS tells the agent that owns a schedule that the schedule keeps being
   * refused a tool, in a new chat (DOR-4545). The words are DorkOS's own, fixed.
   * Nobody is watching it, like a beat, and every one starts under a named
   * ceiling. It is its own member, not `chat-message`, because no other agent
   * wrote to this one.
   */
  | { readonly kind: 'refused-schedule' }
  /**
   * Someone sent words to an agent directly, through `agent.send` (spec
   * `send-to-an-agent` §7.1). The space side fills every field at acceptance
   * from the server-set caller; the computer never decides them, and no caller
   * can set them. It seeds nothing: the turn's level is the ceiling the space
   * side computed (§7.3). The chat's stored launch origin keeps only the kind;
   * who opened the chat is read from its seat row (§6.4).
   */
  | {
      readonly kind: 'direct-send';
      /** Who sent it, by kind of caller. */
      readonly caller: DirectSendCaller;
      /** True for the person, and for a program its owner trusted; false otherwise. */
      readonly wordsTrusted: boolean;
      /** Set by the handler when the calling agent's turn carried the outside mark. */
      readonly marked: boolean;
    }
  /**
   * The in-process end-to-end harness, reachable only on a server started with
   * `DORKOS_TEST_RUNTIME`. It drives a runtime tool against a session it binds
   * itself.
   *
   * It is a named member rather than a borrowed one so no production surface's
   * power decision has to describe a test. Exactly one production file uses
   * it, and the server's `session/origin/__tests__/turn-origin-call-sites.test.ts`
   * is what keeps that true — a unit test that just needs a session bound
   * names the surface it is standing in for instead.
   */
  | { readonly kind: 'test-harness' };

/** The kinds of caller a direct send can come from (spec `send-to-an-agent` §6.2). */
export const DIRECT_SEND_CALLERS = ['person', 'program', 'agent', 'peer'] as const;

/** One kind of caller of a direct send. See {@link DIRECT_SEND_CALLERS}. */
export type DirectSendCaller = (typeof DIRECT_SEND_CALLERS)[number];

/** A member of {@link TurnOrigin} that carries nothing but its kind. */
const bareOrigin = <K extends string>(kind: K) => z.strictObject({ kind: z.literal(kind) });

/**
 * {@link TurnOrigin} as a schema, so an origin can cross the port as data.
 * Proven against the hand-written type in both directions below.
 */
export const TurnOriginSchema = z.discriminatedUnion('kind', [
  bareOrigin('interactive'),
  z.strictObject({ kind: z.literal('session-relay'), newChat: z.literal(true).optional() }),
  z.strictObject({ kind: z.literal('room'), externalAuthor: z.boolean() }),
  bareOrigin('schedule'),
  bareOrigin('relay-binding'),
  bareOrigin('agent-dm'),
  bareOrigin('outside-sender'),
  bareOrigin('connector-event'),
  z.strictObject({ kind: z.literal('agent-launch'), launchedBy: z.string().optional() }),
  bareOrigin('extension-start'),
  bareOrigin('extension-message'),
  bareOrigin('chat-message'),
  bareOrigin('account-handoff'),
  bareOrigin('account-resume'),
  z.strictObject({
    kind: z.literal('resume'),
    about: z.enum(['undelivered-message', 'undelivered-report']).optional(),
    scheduledOrigin: z.enum(['run', 'heartbeat']).optional(),
  }),
  bareOrigin('heartbeat'),
  bareOrigin('watcher-wake'),
  bareOrigin('refused-schedule'),
  z.strictObject({
    kind: z.literal('direct-send'),
    caller: z.enum(DIRECT_SEND_CALLERS),
    wordsTrusted: z.boolean(),
    marked: z.boolean(),
  }),
  bareOrigin('test-harness'),
]);

/**
 * Compile-time proof that {@link TurnOriginSchema} and {@link TurnOrigin} name
 * the same members with the same fields, in both directions. Never evaluated.
 *
 * @internal
 */
type AssertTurnOrigin = [z.output<typeof TurnOriginSchema>] extends [TurnOrigin]
  ? [TurnOrigin] extends [z.input<typeof TurnOriginSchema>]
    ? true
    : never
  : never;
const _assertTurnOrigin: AssertTurnOrigin = true;
void _assertTurnOrigin;

/** Every {@link TurnOrigin} kind, read off the schema (20 today). */
export const TURN_ORIGIN_KINDS: readonly TurnOrigin['kind'][] = TurnOriginSchema.options.map(
  (option) => option.shape.kind.value
);

/** Where a turn came from, in the four words the agent-computer wire carries. */
export type WireOrigin = z.infer<typeof AgentComputerTurnOriginSchema>;

/**
 * The wire's coarse origin for a turn origin: `room` for a room turn, `task`
 * for a scheduled task's run, `beat` for a heartbeat, and `chat` for every
 * other surface, since each of those starts or continues a chat (spec §3.2).
 *
 * Exhaustive by construction: a new {@link TurnOrigin} member fails to compile
 * here until somebody decides which word it travels as.
 *
 * @param origin - What is starting the turn.
 * @returns The `turn.start` origin word.
 */
export function wireOriginOf(origin: TurnOrigin): WireOrigin {
  switch (origin.kind) {
    case 'room':
      return 'room';
    case 'schedule':
      return 'task';
    case 'heartbeat':
      return 'beat';
    case 'interactive':
    case 'session-relay':
    case 'relay-binding':
    case 'agent-dm':
    case 'outside-sender':
    case 'connector-event':
    case 'agent-launch':
    case 'extension-start':
    case 'extension-message':
    case 'chat-message':
    case 'account-handoff':
    case 'account-resume':
    case 'resume':
    case 'watcher-wake':
    case 'refused-schedule':
    case 'direct-send':
    case 'test-harness':
      return 'chat';
    default: {
      const unhandled: never = origin;
      throw new Error(`unhandled turn origin: ${JSON.stringify(unhandled)}`);
    }
  }
}
