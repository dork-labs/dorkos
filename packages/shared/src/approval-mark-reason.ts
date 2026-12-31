/**
 * Why an approval card asks, when the turn's outside text is what made it ask (spec `fewer-asks`
 * §8.4): the shape saved beside the card and sent with it.
 *
 * It says only what DorkOS knows. A read is named only when every source of the hold is known;
 * anything DorkOS can't place is `unknown`, never a guess and never "nothing". It holds names,
 * never content: an app as the connection store calls it, a host, a repo or a server's configured
 * name that fits the trusted-source shapes. Never a path, an argument, a title, an address or a
 * connection id.
 *
 * Plain Zod, so {@link StoredApprovalMarkReasonSchema} can check a saved row anywhere.
 *
 * @module shared/approval-mark-reason
 */
import { z } from 'zod';
import { StoredMarkHoldSchema, type StoredMarkHold } from './approval-mark-offers.js';
import {
  TrustedHostPathSchema,
  TrustedHostSchema,
  TrustedMcpServerNameSchema,
} from './permissions/trusted-source-shape.js';

/** The most reads one card names; the rest are counted. */
export const APPROVAL_MARK_READS_MAX = 3;

/**
 * Why a change to team work asked, each by one fixed word. Every reader may see one: none holds an
 * issue, a person or a place.
 */
export const TEAM_WRITE_WHY = [
  'synced',
  'sync-unknown',
  'unplaced-chain',
  'stranger-chain',
  'unlisted-argument',
  'sources-not-saved',
] as const;

/** One of {@link TEAM_WRITE_WHY}. */
export type TeamWriteWhy = (typeof TEAM_WRITE_WHY)[number];

/**
 * One place the turn read outside text from: its kind, and its name when DorkOS can vouch for the
 * name. A reader who may not see names gets the kind alone.
 */
export const ApprovalMarkReadSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('app'),
    /** The app's name, from the connection store: one line, nothing hidden in it. */
    app: z
      .string()
      .min(1)
      .max(80)
      .refine((name) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name))
      .optional(),
  }),
  z.strictObject({
    kind: z.literal('code-host'),
    host: TrustedHostSchema.optional(),
    /** `owner/name` on that host. */
    repo: TrustedHostPathSchema.optional(),
  }),
  z.strictObject({ kind: z.literal('website'), host: TrustedHostSchema.optional() }),
  z.strictObject({
    kind: z.literal('mcp-server'),
    server: TrustedMcpServerNameSchema.optional(),
  }),
  z.strictObject({ kind: z.enum(['folder', 'room', 'chat', 'memory', 'dorkos-tool']) }),
]);

/** One place the turn read outside text from. */
export type ApprovalMarkRead = z.infer<typeof ApprovalMarkReadSchema>;

/** Why a card a turn's outside text caused asks. */
export const ApprovalMarkReasonSchema = z.discriminatedUnion('kind', [
  /** The turn's own reads explain the whole hold, and every one of them is known. */
  z.strictObject({
    kind: z.literal('reads'),
    reads: z.array(ApprovalMarkReadSchema).min(1).max(APPROVAL_MARK_READS_MAX),
    /** How many other places it read, past the ones listed. */
    more: z.number().int().min(0),
  }),
  /** Another of this agent's chats read outside text its settings let through. */
  z.strictObject({ kind: z.literal('other-chat') }),
  /** The turn is known to have been started by someone outside the team. */
  z.strictObject({ kind: z.literal('outside-start') }),
  /** A change to team work asked for one of the fixed reasons. */
  z.strictObject({ kind: z.literal('team-write'), why: z.enum(TEAM_WRITE_WHY) }),
  /** A rule asked for a reason this list doesn't hold: the card says only that it needs a yes. */
  z.strictObject({ kind: z.literal('other') }),
  /** DorkOS can't tell what the agent read. */
  z.strictObject({ kind: z.literal('unknown') }),
]);

/** Why a card a turn's outside text caused asks. */
export type ApprovalMarkReason = z.infer<typeof ApprovalMarkReasonSchema>;

/**
 * A reason as a card is raised with it: beside it, what its offers are worked out from when the
 * card is read (`approval-mark-offers.ts`). Only the row keeps `hold`; no reader is sent it.
 */
export type RaisedMarkReason = ApprovalMarkReason & { readonly hold?: StoredMarkHold };

/**
 * The reason as a row keeps it: versioned, so a later shape never reads as this one. Version 2 adds
 * what the card's offers are worked out from; a `hold` that no longer reads costs the offers alone.
 */
export const StoredApprovalMarkReasonSchema = z.discriminatedUnion('v', [
  z.strictObject({ v: z.literal(1), reason: ApprovalMarkReasonSchema }),
  z.strictObject({
    v: z.literal(2),
    reason: ApprovalMarkReasonSchema,
    hold: StoredMarkHoldSchema.optional().catch(undefined),
  }),
]);

/**
 * The line a package card's summary opens with when the request followed outside words. A card
 * that shows its {@link ApprovalMarkReason} leaves it out, so it says why once.
 */
export const OUTSIDE_WORDS_SUMMARY_NOTE = 'This request followed words from outside your team.\n';

/**
 * What a card's summary ends with, after a space, when its yes covers the rest of the turn. A card
 * that says so in its own line (`coversTurn`) leaves it out.
 */
export const WHOLE_TURN_YES_NOTE =
  "A yes also covers this agent's other issue and comment changes in this app, until this turn " +
  "ends or another message arrives. A change DorkOS can't confirm stays in the team still asks.";
