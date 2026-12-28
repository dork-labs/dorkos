import type { OriginPermissionSeed, TurnOrigin } from '../turn-origin.js';

/**
 * Every origin, with the power it starts a session at.
 *
 * The second element is the whole claim: `'configured-stop'` means the
 * operator's own trust stop is resolved against the runtime being bound,
 * `'configured-stop-on-insert'` means the same but only for a row this write
 * MINTS, and `'none'` means the column is left NULL and the runtime decides.
 */
export const ORIGIN_SEEDS: ReadonlyArray<readonly [TurnOrigin, OriginPermissionSeed]> = [
  // A person is holding the stream open, so a stop they set is one they can
  // answer — including on a row their own pre-launch settings change created.
  [{ kind: 'interactive' }, 'configured-stop'],
  // The owner on the web, with the chat's stream open through the session
  // relay: the chat runs at its own level, the same as at this computer.
  [{ kind: 'session-relay' }, 'configured-stop'],
  // Nobody is watching a room turn, which is the reason it follows the
  // operator's level rather than the reason it may not (DOR-1917). On a NEW
  // row only: an existing one is a conversation somebody already configured,
  // and ADR 260908-170643 promises it is untouched.
  [{ kind: 'room', externalAuthor: false }, 'configured-stop-on-insert'],
  // Except from off this machine: that message belongs to the binding it was
  // bridged from, and a binding's absent grant is not consent (DOR-604).
  [{ kind: 'room', externalAuthor: true }, 'none'],
  // A run's power is already decided, on the schedule row (DOR-2100 is the
  // separate question of whether it should reach this row too).
  [{ kind: 'schedule' }, 'none'],
  // These three each carry a grant somebody set on the thing that triggered
  // them, and the operator's own level is not a second one (DOR-604).
  [{ kind: 'relay-binding' }, 'none'],
  [{ kind: 'agent-dm' }, 'none'],
  // A sender from outside on an agent subject (the A2A gateway): never
  // anything, whatever a later change does to our own agents' DMs.
  [{ kind: 'outside-sender' }, 'none'],
  [{ kind: 'connector-event' }, 'none'],
  // An agent started it through `session_start`: the agent is not the person
  // the operator's stop was set for, so power comes only from the tool's own
  // clamped mode.
  [{ kind: 'agent-launch' }, 'none'],
  // Another chat sent this one a message (spec `spin-off-chats`): a chat it
  // opens starts at the operator's stop, and the sender's level is the
  // ceiling applied at launch, so the turn runs at the stricter of the two.
  // Seeding nothing made that always Default, so two Full autonomy agents
  // held each other to asking.
  [{ kind: 'chat-message' }, 'configured-stop-on-insert'],
  // An extension started work in a brand-new chat in the person's project:
  // the new-session default a person's own chat gets, on the row it inserts.
  [{ kind: 'extension-start' }, 'configured-stop-on-insert'],
  // An extension sent an agent a message: app data, not a person's request,
  // so the chat it opens seeds no operator stop.
  [{ kind: 'extension-message' }, 'none'],
  // A limited session's work carried over to another account: the settings
  // row copied from the source session is its power, and the origin adds none.
  [{ kind: 'account-handoff' }, 'none'],
  // A limited session resumed by itself after its account's reset: already
  // bound, so its own row is its power.
  [{ kind: 'account-resume' }, 'none'],
  [{ kind: 'resume' }, 'none'],
  // An agent's own heartbeat, in a chat minted for its day (spec `heartbeats`
  // §7.2): the operator's stop on a chat nobody started, like a local room turn.
  [{ kind: 'heartbeat' }, 'configured-stop-on-insert'],
  // A watcher's wake never opens a chat and never raises its level
  // (spec `one-wake-and-watchers` §6.1).
  [{ kind: 'watcher-wake' }, 'none'],
  // DorkOS telling an agent its schedule keeps being refused, in a new chat (DOR-4545).
  [{ kind: 'refused-schedule' }, 'configured-stop-on-insert'],
  // A direct send runs at the ceiling the space side computed for its caller
  // (spec `send-to-an-agent` §7.3); the origin seeds nothing.
  [{ kind: 'direct-send', caller: 'person', wordsTrusted: true, marked: false }, 'none'],
  [{ kind: 'direct-send', caller: 'program', wordsTrusted: false, marked: false }, 'none'],
  // Not a surface anybody ships to.
  [{ kind: 'test-harness' }, 'none'],
];
