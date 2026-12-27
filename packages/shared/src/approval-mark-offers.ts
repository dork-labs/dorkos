/**
 * The lasting changes a card may offer beside why it asks (spec `fewer-asks` §8.4): each one, had it
 * been made before, would have kept this card from being raised. The server works the list out each
 * time the card is read; the app only draws it. An offer answers nothing: it names what one of the
 * existing person-only saves would be sent.
 *
 * It goes only to a reader who may have the names in the card's reason, on their own read of what
 * waits, since only that read knows the device it answers.
 *
 * Plain Zod, like the reason beside it (`approval-mark-reason.ts`).
 *
 * @module shared/approval-mark-offers
 */
import { z } from 'zod';
import {
  McpEndpointFingerprintSchema,
  TrustedHostPathSchema,
  TrustedHostSchema,
  TrustedMcpServerNameSchema,
} from './permissions/trusted-source-shape.js';

/** A connected account's id, as a trusted source names it. */
const ConnectionIdSchema = z.string().regex(/^[\w:.-]{1,200}$/);

/** An app's id, lowercase, from the connection store. */
const ToolkitSchema = z.string().regex(/^[a-z0-9_.-]{1,80}$/);

/** A name shown to the person, from this computer's own records. */
const NameSchema = z.string().min(1).max(200);

/** One place inside an account a read was proven to come from. */
const PlaceSchema = z.strictObject({
  kind: z.enum(['team', 'repo', 'channel']),
  value: z.string().min(1).max(200),
});

/** One lasting change a card may offer. */
export const ApprovalMarkOfferSchema = z.discriminatedUnion('kind', [
  /** Trust the one place the turn read, as the exact entry the trusted-sources add takes. */
  z.strictObject({
    kind: z.literal('trust-place'),
    entry: z.strictObject({
      kind: z.literal('connection'),
      connectionId: ConnectionIdSchema,
      toolkit: ToolkitSchema,
      /** Absent only for an app the server lists as one whose whole account one click may trust. */
      scope: PlaceSchema.optional(),
    }),
    /** What the entry is, by this computer's own names: only for showing. */
    names: z.strictObject({
      /** The app, like "Linear". */
      app: NameSchema,
      /** The account, as the person knows it. */
      account: NameSchema,
      /** The team's name; a repo and a channel are shown by their value. */
      place: NameSchema.optional(),
    }),
  }),
  /**
   * Open the add form with this account filled in, for the person to pick a team or the whole
   * account. Never an entry: nothing here can be posted as it is.
   */
  z.strictObject({
    kind: z.literal('trust-pick'),
    connectionId: ConnectionIdSchema,
    toolkit: ToolkitSchema,
    /** The app, like "Linear". */
    app: NameSchema,
  }),
  /** Open the trusted sources in Settings. Names nothing: the card's reason says what was read. */
  z.strictObject({ kind: z.literal('trust-settings') }),
  /** Set this one agent's Outside text to Don't ask. */
  z.strictObject({
    kind: z.literal('outside-text-off'),
    agentId: z.string().min(1).max(200),
    /** The agent's name. */
    agentName: NameSchema,
  }),
]);

/** One lasting change a card may offer. */
export type ApprovalMarkOffer = z.infer<typeof ApprovalMarkOfferSchema>;

/** What a card offers so that the next one isn't raised. */
export const ApprovalAskLessSchema = z.strictObject({
  /** At most one trust offer and the agent's own setting. Empty with `onlyAtThisComputer`. */
  offers: z.array(ApprovalMarkOfferSchema).max(2),
  /** There are offers, and this reader's device can't make them: the app says where they can. */
  onlyAtThisComputer: z.literal(true).optional(),
  /**
   * The server asks the owner to confirm each save on its own "Confirm it's you" sheet. Absent, it
   * saves at once, so the app must ask first.
   */
  sheetConfirms: z.literal(true).optional(),
});

/** What a card offers so that the next one isn't raised. */
export type ApprovalAskLess = z.infer<typeof ApprovalAskLessSchema>;

/**
 * One place a turn read, as a card's row keeps it to judge its offers again: only what a trusted
 * entry is matched by. A folder keeps no path.
 */
const HeldSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('connector'),
    connectionId: ConnectionIdSchema,
    scope: PlaceSchema.optional(),
  }),
  z.strictObject({ kind: z.literal('web'), host: TrustedHostSchema, soleHost: z.literal(true) }),
  z.strictObject({
    kind: z.literal('shell-network'),
    host: TrustedHostSchema,
    soleHost: z.literal(true),
    repo: TrustedHostPathSchema.optional(),
    soleRepo: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal('mcp'),
    server: TrustedMcpServerNameSchema,
    endpoint: McpEndpointFingerprintSchema,
  }),
  z.strictObject({ kind: z.literal('file-place') }),
]);

/** One place a turn read, as a card's row keeps it. */
export type MarkHeldSource = z.infer<typeof HeldSourceSchema>;

/**
 * What a card's row keeps so its offers can be worked out each time it is read. Server-side only:
 * nothing here goes out except inside an {@link ApprovalMarkOffer}.
 */
export const StoredMarkHoldSchema = z.strictObject({
  /** Every place behind the hold, when trusting them could have prevented the card. */
  sources: z.array(HeldSourceSchema).min(1).max(256).optional(),
  /** The agent, when its own Outside text setting could have prevented the card. */
  switchAgentId: z.string().min(1).max(200).optional(),
});

/** What a card's row keeps so its offers can be worked out each time it is read. */
export type StoredMarkHold = z.infer<typeof StoredMarkHoldSchema>;
