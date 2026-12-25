/**
 * One action a person took on another computer from DorkOS on the web, as that
 * computer's relay reports it (Security's C6 ruling, C23b part 2b). Today's
 * Mac writes each as the owner's own audit row; a computer whose home is
 * another cannot name a person, so the record has no person, visibility or
 * participants field at all. The home stamps its own owner, and derives who
 * may read the row from a closed table of its own keyed by the action.
 *
 * No free text crosses: the action, the outcome, the reason and the line are
 * closed lists; ids are as they are when they are ids, else a digest; a
 * passkey's label is only ever a digest.
 *
 * @module shared/computer-records/relay-action
 */
import { z } from 'zod';
import { AuditOperationSchema, AuditOutcomeSchema } from '../audit-schemas.js';
import { ComputerTimeSchema, RecordIdSchema } from './base.js';

/** What a computer's relay may report a person did, in its own `relay.*` words. */
export const RELAY_ACTION_NAMES = [
  'relay.request',
  'relay.connection.closed',
  'relay.chats.list',
  'relay.session.stream',
  'relay.session.stream.closed',
  'relay.session.send',
  'relay.session.interrupt',
  'relay.interaction.challenge',
  'relay.interaction.approval',
  'relay.interaction.respond',
  'relay.passkey.removed-damaged',
] as const;

/**
 * Every line a relayed action's row may say, by key. The computer sends only
 * the key; the home writes the words from its own copy of this table.
 */
export const RELAY_ACTION_LINES = {
  request_invalid: 'Refused a request from the web that was not valid',
  too_many: 'Refused a request from the web: too many at once',
  request_failed: 'A request from DorkOS on the web failed',
  connection_closed: 'The connection to DorkOS on the web closed',
  chats_refused: "Refused to list an agent's chats from the web",
  chats_listed: "Listed an agent's chats from the web",
  stream_refused: 'Refused to open a chat from the web',
  stream_opened: 'Opened a chat from the web',
  stream_closed_by_viewer: 'Closed a chat on the web',
  stream_ended: "A chat's stream to the web ended",
  send_refused: 'Refused a message from the web',
  chat_started: 'Started a chat from the web',
  message_sent: 'Sent a message from the web',
  stop_refused: 'Refused to stop a chat from the web',
  stopped: 'Stopped a chat from the web',
  approval_refused: 'Refused an approval from the web',
  answer_refused: 'Refused an answer from the web',
  challenge_refused: 'Refused to start an approval from the web',
  challenge_started: 'Started an approval from the web',
  tool_approved: 'Approved a tool from the web',
  tool_denied: 'Denied a tool from the web',
  damaged_keys_removed: 'Removed a damaged passkeys file for approvals from the web',
  other: 'Did something from DorkOS on the web',
} as const;

/** One line's key. */
export type RelayActionLine = keyof typeof RELAY_ACTION_LINES;

/** Why a relayed action was refused: the relay's own reason codes, never words. */
export const RELAY_ACTION_REASONS = [
  'no-passkey',
  'not-pending',
  'at-computer',
  'too-many',
  'too-large',
  'deny-reason',
  'key-changed',
  'no-challenge',
  'expired',
  'mismatch',
  'unknown-credential',
  'client-data',
  'authenticator-data',
  'signature',
  'sign-count',
  'user-handle',
  'input-changed',
] as const;

/** A sha256 digest in hex, as the relay names an approval's input. */
const HexDigestSchema = z.string().regex(/^[0-9a-f]{64}$/u);

/** One relayed action, as another computer reports it: closed lists and ids only. */
export const RelayActionRecordSchema = z.strictObject({
  kind: z.literal('relay_action'),
  /** Always the computer itself: the home names the person, from its own trail. */
  actor: z.strictObject({ kind: z.literal('runtime'), runtime: z.literal('dorkos') }),
  at: ComputerTimeSchema,
  /** Never set: a relayed action is checked against no run. */
  runId: z.undefined().optional(),
  /** Never set: the chat it touched is `sessionRef`, a target, not a placement claim. */
  chatId: z.undefined().optional(),
  action: z.enum(RELAY_ACTION_NAMES),
  operation: AuditOperationSchema,
  outcome: AuditOutcomeSchema,
  /** Which line the home writes. */
  line: z.enum(Object.keys(RELAY_ACTION_LINES) as [RelayActionLine, ...RelayActionLine[]]),
  /** Why it was refused, when the relay names a reason. */
  reason: z.enum(RELAY_ACTION_REASONS).optional(),
  /** The chat on that computer it touched, by id or digest. */
  sessionRef: RecordIdSchema.optional(),
  /** The agent whose chats were listed, by id or digest. */
  agentRef: RecordIdSchema.optional(),
  /** An approval's decision. */
  decision: z.enum(['approve', 'deny']).optional(),
  /** The approved input's digest. */
  inputSha256: HexDigestSchema.optional(),
  /** The passkey that signed, as a digest of its label: never the label. */
  passkeyDigest: HexDigestSchema.optional(),
});
