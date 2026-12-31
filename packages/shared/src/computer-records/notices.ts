/**
 * The notice record kind (spec `computer-side-starts-alone` §5.5): a
 * notification, and its escalation, that computer code raises today.
 *
 * A notice names its kind from a closed list, and each kind has its own strict
 * payload of ids, numbers, times and flags, with one named exception (a new
 * device's label). It never carries an agent's or an account's name: the space
 * side renders every word from its own registry and stores, so a computer
 * cannot put words in a person's notification.
 *
 * @module shared/computer-records/notices
 */
import { z } from 'zod';
import { RelayAgentIdSchema } from '../session-relay.js';
import { ComputerTimeSchema, recordBase, RecordIdSchema, RecordPathSchema } from './base.js';

/** A time, ISO 8601. */
const IsoTimeSchema = z.iso.datetime();

/** One notification payload per kind computer code raises, and no other kind. */
const NoticeSchema = z.discriminatedUnion('notificationKind', [
  /** An agent's folder allow list is too long to show; its name is read space-side. */
  z.strictObject({
    notificationKind: z.literal('agent.folder_rules_too_long'),
    agentId: RelayAgentIdSchema,
    hash: RecordIdSchema,
  }),
  /** The shell check went down, or came back; the copy is fixed. */
  z.strictObject({
    notificationKind: z.literal('shell.check_down'),
    phase: z.enum(['down', 'back']),
    since: ComputerTimeSchema,
    full: z.boolean(),
  }),
  /**
   * A new browser used chat from the web, or, past the hourly cap, several
   * did. `label` is the one text field: the space prefers its own device
   * record, and otherwise caps and cleans it.
   */
  z
    .strictObject({
      notificationKind: z.literal('web.new_device'),
      deviceRef: RecordIdSchema.optional(),
      label: z.string().min(1).max(200).optional(),
      severalSince: IsoTimeSchema.optional(),
    })
    .refine(
      (p) =>
        p.severalSince === undefined
          ? p.deviceRef !== undefined && p.label !== undefined
          : p.deviceRef === undefined && p.label === undefined,
      { message: 'a device and its label, or severalSince' }
    ),
  /** An account hit a usage limit and the chat could not move on its own. */
  z.strictObject({
    notificationKind: z.literal('account.limited'),
    accountId: RecordIdSchema.nullable(),
    accountPath: RecordPathSchema.optional(),
    window: RecordIdSchema,
    resetsAt: IsoTimeSchema.nullable(),
    since: IsoTimeSchema,
  }),
  /** An account some chats waited on is back. */
  z.strictObject({
    notificationKind: z.literal('account.reset'),
    accountId: RecordIdSchema.nullable(),
    accountPath: RecordPathSchema.optional(),
    resetsAt: IsoTimeSchema.nullable(),
    resetConfirmedAt: IsoTimeSchema,
    pausedCount: z.number().int().nonnegative().max(100_000),
  }),
  /** A Claude account folder there holds a sign-in it did not before: never its email, path or label. */
  z.strictObject({
    notificationKind: z.literal('account.signin_review'),
    /** DorkOS's own id for the account on that computer, when it has one a record can carry. */
    accountId: RecordIdSchema.nullable(),
    change: z.enum(['new', 'changed']),
    /** For `changed`: whether it is in a different organization now. */
    orgChanged: z.boolean().optional(),
    /** A short hash of the folder and its sign-in, so one is said once. */
    fingerprint: z.string().regex(/^[0-9a-f]{16}$/u),
  }),
]);

/** The notification kinds computer code raises, and no other. */
export const COMPUTER_NOTICE_KINDS = NoticeSchema.options.map(
  (option) => option.shape.notificationKind.value
);

/** One notification the computer raises, with its escalation when `escalate` is set. */
export const NoticeRecordSchema = z.strictObject({
  ...recordBase('notice'),
  notice: NoticeSchema,
  escalate: z.boolean().optional(),
});
