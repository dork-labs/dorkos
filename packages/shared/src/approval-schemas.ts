/**
 * Zod schemas for the approval primitive — the shape of a pending approval as
 * the cockpit sees it, and the two events that announce one (spec
 * `agent-trust` §3.3).
 *
 * Nothing here carries token material: a pending approval is safe to broadcast
 * to every connected client, and the secret the requester holds never appears
 * in an event, a list response, or a log line.
 *
 * @module shared/approval-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';
import { CAPABILITY_TIERS } from './capabilities.js';
import { PERMISSION_AREA_IDS } from './permissions/permission-ids.js';
import { ProjectRefSchema } from './project-schemas.js';
import { nextCursorOutput } from './paging.js';
import { MarketplaceFileChangesSchema } from './approval-file-changes.js';
import { ApprovalAskLessSchema } from './approval-mark-offers.js';
import { ApprovalMarkReasonSchema } from './approval-mark-reason.js';
export * from './approval-file-changes.js';
export * from './approval-mark-offers.js';
export * from './approval-mark-reason.js';

extendZodWithOpenApiOnce();

/**
 * Longest summary an approval card will ever hold.
 *
 * A card has to be readable at a glance, and a requester supplies the sentence —
 * so the length is capped where it is stored rather than trusted at render time.
 * `ApprovalService.request` truncates to this, so a long summary shortens instead
 * of producing a row the cockpit cannot parse.
 */
export const APPROVAL_SUMMARY_MAX_LENGTH = 500;

/**
 * Longest consequence badge a card shows. It sits beside the title, so it is a
 * few words, and only DorkOS's own capabilities set one.
 */
export const APPROVAL_CONSEQUENCE_MAX_LENGTH = 40;

/**
 * Longest {@link PendingApprovalSchema.shape.detail} an approval will hold.
 *
 * Sized off the biggest thing a capability can legitimately put there. Today
 * that is `NOPE_MAX_CHARS` (2,000), and the headroom is deliberate: a detail
 * that arrived truncated would recreate the very defect the field exists to fix,
 * so the cap has to sit clear of the largest declared payload rather than at it.
 * Card builders that write their own detail (Marketplace, dev links, doc
 * routes) aim at this. A capability's `approvalDetailField` may run to
 * {@link APPROVAL_DETAIL_STORED_MAX_LENGTH} instead.
 */
export const APPROVAL_DETAIL_MAX_LENGTH = 4000;

/**
 * Longest detail an approval stores and a card parses (DOR-4266).
 *
 * Past {@link APPROVAL_DETAIL_MAX_LENGTH} because an agent's setup file is the
 * decision itself and a real hook runs past 4,000 characters: cutting it would
 * recreate the defect the field exists to fix. `ApprovalService.request`
 * truncates to this, so a capability whose detail field could exceed it must
 * lower its own bound first, with room for redaction markers.
 */
export const APPROVAL_DETAIL_STORED_MAX_LENGTH = 16_000;

/**
 * Longest a resolved subject label may be.
 *
 * Matched to the requester label's cap, because the two are the same kind of
 * thing: a name a registry holds, which an agent can usually edit. Capping it
 * stops a self-chosen name from crowding the card.
 */
export const APPROVAL_SUBJECT_LABEL_MAX_LENGTH = 60;

/**
 * Longest a subject's folder may be on the card. A folder is checked by its
 * end, so the server keeps the end of a longer one and marks the cut.
 */
export const APPROVAL_SUBJECT_PLACE_MAX_LENGTH = 160;

/**
 * The kinds of thing an approval can act ON.
 *
 * Deliberately a closed set, and deliberately only as long as the set of
 * registries a resolver is actually wired to (`apps/server/src/index.ts`). A
 * kind listed here with nothing behind it would be declared, validated, and
 * unreachable — it would type-check, pass a schema, and render a heading over
 * an id, which is the exact defect this field exists to fix.
 *
 * So adding one is two edits, not one: the name here AND its resolver at boot.
 * Rooms are wired (spec `agent-permissions`). So is another agent's request for
 * an app, which one agent can approve for another (spec `agent-grant-autonomy`):
 * its label names the agent that asked and the app. A connected app's action is
 * not a subject kind: it needs the app, the account, the action and its
 * arguments, which {@link ApprovalServiceActionSchema} carries instead. A published
 * page has no resolver: the page capabilities name it themselves
 * (`describeApprovalSubject`), by its title on DorkOS Publish. Neither has a
 * watch (`wake`): `wakes.cancel` names it itself, by the label it was saved with. Nor has a
 * chat a marked turn's message would land in (`chat`): `relay.notify_user` names the chat its
 * own check found, and the approval is bound to it (spec `fewer-asks` §8.2.1). Nor has an action
 * waiting in a connected app (`held_action`): `connectors.cancel_held_action` names the action, its
 * app and the agent that asked, from the hold itself.
 */
export const APPROVAL_SUBJECT_KINDS = [
  'agent',
  'task',
  'room',
  'agent_request',
  'page',
  'wake',
  'chat',
  'held_action',
] as const;

/** What kind of thing an approval acts on. */
export type ApprovalSubjectKind = (typeof APPROVAL_SUBJECT_KINDS)[number];

/**
 * The thing an approval would act on, named.
 *
 * ## Why the id is here beside the label, and is not optional
 *
 * A label alone would be a worse card than a bare id, not a better one. Every
 * name this can carry comes from a registry an AGENT can write to — an agent's
 * `displayName` lives in its own `agent.json`, a schedule's name is whatever
 * created it — so an agent that wanted to disguise which agent it was deleting
 * could name itself after another one. The id is the part nothing can forge, so
 * the card shows both: the name to recognize, the id to check.
 *
 * The label is never taken from the caller's own arguments. It is read from the
 * registry that owns the id, using the id the caller supplied — so the worst a
 * caller can do is point at a different real thing, which the id then reveals.
 */
export const ApprovalSubjectSchema = z
  .object({
    /** Which registry the label came out of. */
    kind: z.enum(APPROVAL_SUBJECT_KINDS),
    /** The registry's own name for it. Never caller-supplied. */
    label: z.string().max(APPROVAL_SUBJECT_LABEL_MAX_LENGTH),
    /** The raw id the caller passed, shown so the name can be checked against it. */
    id: z.string().max(APPROVAL_SUBJECT_LABEL_MAX_LENGTH),
    /**
     * Where it lives, in short form (`~/agents/scribe`), when the card checks it
     * by its folder: shown under the name in place of the id (DOR-5626).
     */
    place: z.string().max(APPROVAL_SUBJECT_PLACE_MAX_LENGTH).optional(),
  })
  .openapi('ApprovalSubject');

/** The thing an approval would act on, named. */
export type ApprovalSubject = z.infer<typeof ApprovalSubjectSchema>;

/**
 * A subject's folder as a card shows it (DOR-5626): a folder in this
 * computer's home in short form (`~/agents/scribe`), anyone else's folder as it
 * is, and a long one cut from the front, since a folder is checked by its end.
 * For display only: the write compares the real folder, never this.
 *
 * @param folder - The absolute folder.
 * @param home - This computer's home folder, when known.
 */
export function approvalSubjectPlace(folder: string, home: string | undefined): string {
  const inHome =
    home !== undefined &&
    home.length > 1 &&
    (folder === home || folder.startsWith(`${home}/`) || folder.startsWith(`${home}\\`));
  const shown = inHome ? `~${folder.slice(home.length)}` : folder;
  return shown.length <= APPROVAL_SUBJECT_PLACE_MAX_LENGTH
    ? shown
    : `…${shown.slice(shown.length - APPROVAL_SUBJECT_PLACE_MAX_LENGTH + 1)}`;
}

/** Most argument lines an approval card shows for one connected-app action. */
export const APPROVAL_SERVICE_ACTION_MAX_DETAILS = 6;

/**
 * Longest one argument's rendered value may be on the card.
 *
 * Long enough to recognize an email subject or a message id, short enough that
 * one padded argument cannot push the others off a phone screen. The server
 * shortens to this, marking the cut with an ellipsis.
 */
export const APPROVAL_SERVICE_DETAIL_VALUE_MAX_LENGTH = 120;

/** Longest an argument's label may be on the card. */
export const APPROVAL_SERVICE_DETAIL_LABEL_MAX_LENGTH = 60;

/** Longest the app, account or action name may be on the card. */
export const APPROVAL_SERVICE_NAME_MAX_LENGTH = 120;

/** Longest one value may be in the card's "Show everything" list. */
export const APPROVAL_SERVICE_FULL_VALUE_MAX_LENGTH = 16_000;

/** Most lines the card's "Show everything" list may hold. */
export const APPROVAL_SERVICE_FULL_MAX_LINES = 2_000;

/** Most characters, labels and values together, the "Show everything" list may hold. */
export const APPROVAL_SERVICE_FULL_MAX_CHARACTERS = 20_000;

/** Deepest a nested argument is indented in the "Show everything" list. */
export const APPROVAL_SERVICE_FULL_MAX_DEPTH = 8;

/** Longest one recipient may be on the card: more than any real address or number. */
export const APPROVAL_SERVICE_RECIPIENT_MAX_LENGTH = 320;

/** Most recipients the card lists before it counts the rest. */
export const APPROVAL_SERVICE_MAX_RECIPIENTS = 2_000;

/**
 * One recipient of a send, on its own line (DOR-4592): who the argument is
 * ("To", "Cc") and the address as it would be sent, with every invisible or
 * line-breaking character shown as a visible `<U+…>` marker.
 */
export const ApprovalServiceRecipientSchema = z
  .object({
    /** The argument's name in words, e.g. "To" or "Bcc". */
    label: z.string().min(1).max(APPROVAL_SERVICE_DETAIL_LABEL_MAX_LENGTH),
    /** The address, swept for secrets, its hidden characters made visible. */
    address: z.string().min(1).max(APPROVAL_SERVICE_RECIPIENT_MAX_LENGTH),
  })
  .strict()
  .openapi('ApprovalServiceRecipient');

/** One recipient of a send. */
export type ApprovalServiceRecipient = z.infer<typeof ApprovalServiceRecipientSchema>;

/** Control (C0, C1) and format characters, plus the line and paragraph separators. */
const HIDDEN_APPROVAL_CHARACTERS = /[\p{Cc}\p{Cf}\u{2028}\u{2029}]/gu;

/**
 * Text for a card with every control, direction or other invisible format
 * character shown as a visible `<U+…>` marker, so it reads as it is. Not cut:
 * a recipient ({@link inertRecipientText}) and a subject's folder (DOR-5626)
 * each cut to their own cap afterwards.
 *
 * @param text - Text from outside DorkOS, as it is.
 * @returns The same text with each such character replaced by its marker.
 */
export function revealHiddenApprovalText(text: string): string {
  return text.replace(
    HIDDEN_APPROVAL_CHARACTERS,
    (ch) => `<U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`
  );
}

/**
 * A recipient made inert for the card (DOR-4592): every hidden character shown
 * as a visible `<U+…>` marker, then cut with "…" to fit
 * {@link APPROVAL_SERVICE_RECIPIENT_MAX_LENGTH} in UTF-16 units, the way the
 * schema counts, never through the middle of a character. Run by the producer
 * and again where the card is stored, so no producer's word is taken for it.
 *
 * @param text - The address, already swept for secrets.
 * @returns The text to show, and whether the cap had to shorten it.
 */
export function inertRecipientText(text: string): { text: string; shortened: boolean } {
  const shown = revealHiddenApprovalText(text);
  if (shown.length <= APPROVAL_SERVICE_RECIPIENT_MAX_LENGTH) {
    return { text: shown, shortened: false };
  }
  let kept = '';
  for (const point of shown) {
    if (kept.length + point.length > APPROVAL_SERVICE_RECIPIENT_MAX_LENGTH - 1) break;
    kept += point;
  }
  return { text: `${kept}…`, shortened: true };
}

/**
 * One line of the complete argument list: a label, a value, and how far it is
 * indented under the line above. A list's items and an object's fields each
 * get a line of their own one level deeper, so nothing is summarized away and
 * nothing is JSON.
 */
export const ApprovalServiceActionLineSchema = z
  .object({
    /** The argument's name in words, or an item's number in its list. */
    label: z.string().min(1).max(APPROVAL_SERVICE_DETAIL_LABEL_MAX_LENGTH),
    /** The value in full, swept for secrets; for a list or object, how many it holds. */
    value: z.string().max(APPROVAL_SERVICE_FULL_VALUE_MAX_LENGTH),
    /** Indent level: 0 for an argument, 1 for its items or fields, and so on. */
    depth: z.number().int().min(0).max(APPROVAL_SERVICE_FULL_MAX_DEPTH),
  })
  .strict()
  .openapi('ApprovalServiceActionLine');

/** One line of the complete argument list. */
export type ApprovalServiceActionLine = z.infer<typeof ApprovalServiceActionLineSchema>;

/**
 * One argument of a connected-app action, as a person reads it: a plain label
 * and a plain value, never JSON. A value whose name reads as a secret arrives
 * as `(hidden)`.
 */
export const ApprovalServiceActionDetailSchema = z
  .object({
    /** The argument's name in words, e.g. "Message id". */
    label: z.string().min(1).max(APPROVAL_SERVICE_DETAIL_LABEL_MAX_LENGTH),
    /** The value in words: text shortened, a list counted, a secret hidden. */
    value: z.string().max(APPROVAL_SERVICE_DETAIL_VALUE_MAX_LENGTH),
  })
  .strict()
  .openapi('ApprovalServiceActionDetail');

/** One argument of a connected-app action, as a person reads it. */
export type ApprovalServiceActionDetail = z.infer<typeof ApprovalServiceActionDetailSchema>;

/**
 * The money a paid-run card shows (DOR-4204 PR 2, spec §4.2). Amounts are
 * micro-unit integer strings of {@link currency}, never floats; "left" is the
 * server's, so the client does no arithmetic on money.
 */
export const ApprovalSpendSchema = z
  .object({
    /** One run's price, or null when unknown. */
    priceMicro: z.string().regex(/^\d+$/).nullable(),
    /** Where the price came from: a person's estimate or the provider's report. */
    priceSource: z.enum(['person', 'reported']).nullable(),
    /** The monthly limit, or null for "Ask every time". */
    limitMicro: z.string().regex(/^\d+$/).nullable(),
    /** What is left this month, or null with no limit. */
    leftMicro: z.string().regex(/^\d+$/).nullable(),
    /** ISO 4217 code; `USD` only in 1.0. */
    currency: z.string().length(3),
  })
  .strict()
  .openapi('ApprovalSpend');

/** What a paid-run card shows about money. */
export type ApprovalSpend = z.infer<typeof ApprovalSpendSchema>;

/**
 * What a connected-app action would do, in words a person can decide on
 * (DOR-2504): which app, which account, which action, and its arguments.
 *
 * ## Nothing here is the agent's to choose
 *
 * The app, the account and the action are read by the server from the stored
 * connection and the stored action the call names by id, after the call has
 * passed every access check — never from anything the agent wrote. The worst
 * an agent can do is name a different connection or action it is allowed to
 * use, and then the card names that one. Only the argument VALUES are the
 * agent's, because they are what would be sent; they are shown as values,
 * shortened and swept for secrets, in their own list below the header.
 *
 * ## Nothing that would run is unreadable
 *
 * {@link details} is the glance: a few lines, each value shortened. Whenever
 * that leaves anything out, {@link everything} carries every argument whole,
 * so a person approving an irreversible action can read all of what it sends.
 */
export const ApprovalServiceActionSchema = z
  .object({
    /** The app's service id, e.g. `gmail`, for its logo. */
    serviceId: z.string().min(1).max(APPROVAL_SERVICE_NAME_MAX_LENGTH),
    /** The app's name, e.g. "Gmail". */
    serviceName: z.string().min(1).max(APPROVAL_SERVICE_NAME_MAX_LENGTH),
    /** The account, as the Connections list names it, e.g. `work@acme.com`. */
    accountLabel: z.string().min(1).max(APPROVAL_SERVICE_NAME_MAX_LENGTH),
    /** The action in plain words, e.g. "Delete message". */
    actionName: z.string().min(1).max(APPROVAL_SERVICE_NAME_MAX_LENGTH),
    /**
     * Everyone a send goes to, one line each, in the order the call names them
     * (DOR-4592). Shown above {@link details} and never shortened, so an extra
     * address can't hide behind "and N more". Absent when nothing is a recipient.
     */
    recipients: z
      .array(ApprovalServiceRecipientSchema)
      .max(APPROVAL_SERVICE_MAX_RECIPIENTS)
      .optional(),
    /**
     * How many recipients past {@link APPROVAL_SERVICE_MAX_RECIPIENTS} the card
     * could not list. With this or {@link recipientsShortened}, the card can only
     * be declined: a person can't allow a send to someone they can't see.
     */
    recipientsCut: z.number().int().min(1).optional(),
    /** How many listed recipients were too long to show whole. */
    recipientsShortened: z.number().int().min(1).optional(),
    /** The arguments, most important first: the action's own fields, then any others. */
    details: z.array(ApprovalServiceActionDetailSchema).max(APPROVAL_SERVICE_ACTION_MAX_DETAILS),
    /** How many more arguments there are than the card lists. */
    moreDetails: z.number().int().min(1).optional(),
    /**
     * Every argument that would be sent, in full: each list item and each
     * nested field on its own indented line, secrets still hidden. The card
     * shows it behind "Show everything". Absent when {@link details} already
     * shows every argument whole, so there is nothing more to see.
     */
    everything: z
      .array(ApprovalServiceActionLineSchema)
      .max(APPROVAL_SERVICE_FULL_MAX_LINES)
      .optional(),
    /**
     * How many values were too long to fit in {@link everything}, when any
     * were. The card says so plainly rather than implying the list is whole.
     */
    everythingCut: z.number().int().min(1).optional(),
    /**
     * Why this asks when it would otherwise have waited out the 60-second
     * cancel window, so the extra card does not read as a bug. `network-open`:
     * network access is on over plain `http`, where a copied sign-in could be
     * anyone (DOR-3242). `outside-words`: this turn read words from outside the team (a connected
     * app's mail, a web page), so it asks before acting where it would otherwise have run
     * (DOR-3969). Absent when the card is the ordinary one.
     */
    keptCardBecause: z.enum(['network-open', 'spend', 'outside-words']).optional(),
    /**
     * Set when the action spends money and this card is the person's yes to
     * one paid run (DOR-4204 PR 2, `spend`): its price and what is left this
     * month. Only Allow once answers it, from the person in DorkOS.
     */
    spend: ApprovalSpendSchema.optional(),
  })
  .strict()
  .openapi('ApprovalServiceAction');

/** What a connected-app action would do, in words a person can decide on. */
export type ApprovalServiceAction = z.infer<typeof ApprovalServiceActionSchema>;

/**
 * A connected-app action's arguments as one line for the summary sentence the
 * audit, notifications and a card without its action read: every recipient
 * first (DOR-4592), then the glance, each value JSON-quoted.
 *
 * @param action - The described action, or the two fields of it this reads.
 */
export function serviceActionArgumentText(
  action: Pick<ApprovalServiceAction, 'recipients' | 'details'>
): string {
  return [
    ...(action.recipients ?? []).map(({ label, address }) => ({ label, value: address })),
    ...action.details,
  ]
    .map(({ label, value }) => `${label}: ${JSON.stringify(value)}`)
    .join(', ');
}

/**
 * The heading a card, row or note gives an approval: the connected-app action
 * ("Delete message in Gmail") when there is one, the action's title otherwise.
 *
 * @param approval - The approval, or the two fields of it this reads.
 */
export function approvalHeading(
  approval: Pick<PendingApproval, 'capabilityTitle' | 'serviceAction'>
): string {
  const action = approval.serviceAction;
  return action ? `${action.actionName} in ${action.serviceName}` : approval.capabilityTitle;
}

/**
 * Where a request arrived from, when DorkOS could not tell WHO sent it.
 *
 * The honest half of an unattributed request. In-session identity is structural
 * — it resolves only when the session's working directory is a registered
 * agent's home — so an ordinary session in an ordinary project folder produces
 * no identity at all. That is correct behavior, but "an unidentified caller"
 * describes it as if the request came from nowhere, when the surface it came
 * over is known exactly.
 */
export const APPROVAL_ORIGINS = ['session', 'external-mcp'] as const;

/** Which surface a request arrived over. */
export type ApprovalOrigin = (typeof APPROVAL_ORIGINS)[number];

/**
 * Longest reason an agent may give when it asks past a Blocked permission. The
 * `request_permission` tool caps its own input at the same bound.
 */
export const APPROVAL_REQUEST_REASON_MAX_LENGTH = 500;

/**
 * Longest full disclosure a Marketplace card keeps behind its "See everything
 * it runs" link (DOR-3070). Far past {@link APPROVAL_DETAIL_MAX_LENGTH} on
 * purpose: the summary card exists so a long list is shown whole somewhere
 * rather than refused. A list past even this is still refused, never cut.
 */
export const APPROVAL_FULL_DETAIL_MAX_LENGTH = 200_000;

/**
 * Most rows that run code or reach out, New or Broader, one Marketplace card
 * may ask about in chat (DOR-3070, spec v1.1 call 13). Past it, DorkOS does
 * not ask in chat and points a person to Marketplace instead.
 */
export const MARKETPLACE_SUMMARY_CODE_ROW_CAP = 40;

/** What kind of power one row on a Marketplace summary card is about. */
export const MARKETPLACE_RISK_KINDS = [
  'extension',
  'hook',
  'skillCommand',
  'mcp',
  'lsp',
  'monitor',
  'executable',
  'schedule',
  'host',
  'secret',
  'skillTools',
  'dependency',
  'unreadable',
] as const;

/** What kind of power one summary row is about. */
export type MarketplaceRiskKind = (typeof MARKETPLACE_RISK_KINDS)[number];

/**
 * How one row compares with what is installed: `new` (always, on an install,
 * or when the installed copy cannot be vouched for), `broader` (the same item
 * with more power, or a change DorkOS cannot prove is narrower) or `removed`.
 */
export const MARKETPLACE_RISK_CHANGES = ['new', 'broader', 'removed'] as const;

/** How one summary row compares with what is installed. */
export type MarketplaceRiskChange = (typeof MARKETPLACE_RISK_CHANGES)[number];

/**
 * One row on a Marketplace summary card: a thing the package can do, in a
 * sentence the server wrote. The client renders `text`, `command`, `was` and
 * `items` as plain text and never composes a sentence of its own, so a
 * package cannot shape what the card says about it.
 */
export const MarketplaceRiskSchema = z
  .object({
    kind: z.enum(MARKETPLACE_RISK_KINDS),
    change: z.enum(MARKETPLACE_RISK_CHANGES),
    /** The row's sentence, with every value quoted and hidden characters shown. */
    text: z.string().max(4_000),
    /** The whole command it runs, escaped, never shortened. */
    command: z.string().max(APPROVAL_FULL_DETAIL_MAX_LENGTH).optional(),
    /** Broader only: what it was before, in words. */
    was: z.string().max(APPROVAL_FULL_DETAIL_MAX_LENGTH).optional(),
    /** Named values under the row: an extension's hosts, a skill's tools. */
    items: z.array(z.string().max(4_000)).optional(),
  })
  .openapi('MarketplaceRisk');

/** One row on a Marketplace summary card. */
export type MarketplaceRisk = z.infer<typeof MarketplaceRiskSchema>;

/** One package on a Marketplace summary card. */
export const MarketplacePackageSummarySchema = z
  .object({
    name: z.string().max(4_000),
    /** The package's type and where it is or will be installed, in words. */
    where: z.string().max(4_000),
    /** Update only: the version installed now. */
    fromVersion: z.string().max(4_000).optional(),
    toVersion: z.string().max(4_000),
    /** `adds` when any row is New or Broader; decided by the server. */
    power: z.enum(['adds', 'none']),
    /** New and Broader rows first, most powerful first; Removed rows last. */
    risks: z.array(MarketplaceRiskSchema),
    /** Update only: things it already runs that stay exactly the same. */
    unchangedCount: z.number().int().min(0),
    /**
     * Update only: npm libraries it already downloads, declared the same way
     * (DOR-2393). Counted apart from {@link unchangedCount}: a library is not
     * something the package runs on its own. Absent from older servers.
     */
    unchangedLibraryCount: z.number().int().min(0).optional(),
    /** Update only: one line said for the whole package, shown under its verdict. */
    note: z.string().max(4_000).optional(),
    /**
     * Update only: which files the new version adds, changes and removes,
     * shown after the rows (DOR-4852). Absent when the installed copy could
     * not be vouched for, and from older servers.
     */
    files: MarketplaceFileChangesSchema.optional(),
  })
  .openapi('MarketplacePackageSummary');

/** One package on a Marketplace summary card. */
export type MarketplacePackageSummary = z.infer<typeof MarketplacePackageSummarySchema>;

/**
 * What a Marketplace install or update card shows when its full list is too
 * long for {@link PendingApprovalSchema.shape.detail} (DOR-3070, DOR-3356):
 * every row that gives the package more power, sorted, with the full list one
 * link away. The approval stays bound to the full disclosure, never to this.
 */
export const MarketplaceApprovalSummarySchema = z
  .object({
    operation: z.enum(['install', 'update']),
    packages: z.array(MarketplacePackageSummarySchema).min(1),
    /** How long the full list is, so the link can say what it opens. */
    fullDetailLength: z.number().int().min(0),
  })
  .openapi('MarketplaceApprovalSummary');

/** What a Marketplace summary card shows. */
export type MarketplaceApprovalSummary = z.infer<typeof MarketplaceApprovalSummarySchema>;

/** Response body of `GET /api/approvals/:id/full-detail`. */
export const ApprovalFullDetailResponseSchema = z
  .object({
    /** Everything the approval is about, written out whole, swept for secrets. */
    text: z.string().max(APPROVAL_FULL_DETAIL_MAX_LENGTH),
  })
  .openapi('ApprovalFullDetailResponse');

/** Response body of `GET /api/approvals/:id/full-detail`. */
export type ApprovalFullDetailResponse = z.infer<typeof ApprovalFullDetailResponseSchema>;

/**
 * An approval waiting on a person: what would run, why, and who asked. This is
 * exactly what the cockpit's approval card renders.
 */
export const PendingApprovalSchema = z
  .object({
    /** Server-derived display code; absent only on older servers. Never accepted as proof. */
    requestCode: z
      .string()
      .regex(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}(?:-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}){2}$/)
      .optional(),
    /** Per response: false only for the desk. Absent on session-neutral events. */
    answerNeedsStepUp: z.boolean().optional(),
    /** The server's label for the answering browser's stored device and route. */
    answeringFrom: z.string().optional(),
    /** ULID identifying the approval. Carries no secret. */
    approvalId: z.string(),
    /** Capability the request would invoke, e.g. `marketplace.uninstall`. */
    capabilityId: z.string(),
    /** The full request cannot be shown, so only a decline is permitted. */
    cannotAllow: z.literal(true).optional(),
    /** Whole swept package name for a decline-only heading, or a neutral fallback. */
    packageLabel: z.string().max(80).optional(),
    /** Human-facing capability title. */
    capabilityTitle: z.string(),
    /** Permission tier of the capability being requested. */
    tier: z.enum(CAPABILITY_TIERS),
    /**
     * What a yes does, in a few words ("Runs code on this Mac"), for the badge
     * in place of the tier's own label. Set by the capability, for cards whose
     * tier label would mislead (repo pins, DOR-3359); absent everywhere else.
     */
    consequence: z.string().max(APPROVAL_CONSEQUENCE_MAX_LENGTH).optional(),
    /** One plain sentence describing what would happen. */
    summary: z.string().max(APPROVAL_SUMMARY_MAX_LENGTH),
    /** Opaque label for who asked, when the request carried one. */
    requestedBy: z.string().optional(),
    /**
     * The agent computer the request came from, by the name this DorkOS
     * recorded for it, read when the card is read (DOR-5711). Absent for a
     * request made on this computer, or once that computer is unlinked.
     */
    requestedVia: z.string().max(64).optional(),
    /**
     * Whether DorkOS knows WHICH agent asked: the gate recorded the agent's path,
     * not just a display label.
     *
     * Not the same question as `requestedBy`: that is a display LABEL, and some
     * raise paths (a template or workspace card) set it with no agent behind it.
     * Required on purpose, so a client that forgot it can't read as `false`.
     */
    hasAgentPath: z.boolean(),
    /** Id of the agent now at the recorded path, for its face; never matched from a label. */
    requesterAgentId: z.string().optional(),
    /**
     * The permission area the requested action belongs to (spec
     * `agent-permissions` D2), or `null` for an action with no area, whose tier
     * alone made it ask. Recorded when the request was made.
     */
    area: z.enum(PERMISSION_AREA_IDS).nullable(),
    /**
     * Whether this card may offer "Always allow": the gate knows which agent
     * asked, the action has an area, and that area is not a floor area (Safety
     * limits, Permissions, Reach & secrets). Computed on the server with the same
     * three rules the grant route enforces, so a surface never re-derives it. The
     * route refuses `answer: 'always'` whenever this is false; hiding the button
     * is not the check.
     */
    alwaysOffered: z.boolean(),
    /**
     * Set when the card should suggest Always allow: it is offered, the person
     * answered Allow (once) for this same agent and action three times in the
     * last seven days, and never tapped "Not now" on the suggestion for them.
     * Computed on the server each time the card is read, so a "Not now" takes
     * it away everywhere.
     */
    suggestAlways: z.literal(true).optional(),
    /**
     * With `suggestAlways`: how many times the person answered Allow (once)
     * for this agent and action in the last seven days, so the card's line
     * ("You've allowed this 4 times this week") is the true count.
     */
    allowedThisWeek: z.number().int().min(0).optional(),
    /**
     * Set when the agent asked past a Blocked permission with
     * `request_permission` (spec `agent-permissions` D8), rather than an Ask
     * permission raising the card on its own.
     */
    blockedRequest: z.literal(true).optional(),
    /**
     * The reason the agent gave when it asked past a Blocked permission. The
     * agent's own words, capped and swept for secrets where they are stored, and
     * shown as a quote, never as DorkOS's own claim.
     */
    requestReason: z.string().max(APPROVAL_REQUEST_REASON_MAX_LENGTH).optional(),
    /**
     * The room whose turn raised this request, when the requesting session is a
     * room turn. The room shows the card in its own timeline, to the owner only.
     */
    roomId: z.string().optional(),
    /**
     * The running extension the requested tool comes from (DOR-2685), so the
     * card can say "from Mail" under the tool's title. Read from the live
     * registry when the card is read; absent for DorkOS's own actions and for
     * a tool whose extension has since stopped.
     */
    source: z.object({ kind: z.literal('extension'), id: z.string(), name: z.string() }).optional(),
    /**
     * Why it asks, when the turn's outside text is what made it ask (spec `fewer-asks` §8.4).
     * Absent on a card nothing outside caused. Names in it reach only a caller who may read the
     * person's notifications; everyone else gets the kinds alone.
     */
    markReason: ApprovalMarkReasonSchema.optional(),
    /**
     * With `markReason`: the lasting changes that would have kept this card from being raised
     * (spec `fewer-asks` §8.4), judged again each time the card is read. Only on the person's own
     * read of what waits: never on the live event, a chat's stream or an agent's read. Absent when
     * there are none. None of them answers the request.
     */
    askLess: ApprovalAskLessSchema.optional(),
    /** When the request was made. ISO 8601 UTC. */
    requestedAt: z.string(),
    /** When the request stops being honored. ISO 8601 UTC. */
    expiresAt: z.string(),
    /**
     * The one argument a person has to read IN FULL before answering, verbatim.
     *
     * Present only for a capability that declares `approvalDetailField` — the
     * boundaries write and the setup-file write, whose whole point is the text. Everything
     * else says what it needs to say in {@link summary}, and a card with no
     * detail renders exactly as it always has.
     *
     * Rendered as-is rather than as part of a sentence, so it carries no claim
     * about itself: it is the argument, shown, and the summary above says what
     * would be done with it. Like the summary it is swept for token-shaped runs
     * and capped ({@link APPROVAL_DETAIL_STORED_MAX_LENGTH}) where it is stored,
     * never at render time.
     */
    detail: z.string().max(APPROVAL_DETAIL_STORED_MAX_LENGTH).optional(),
    /**
     * Set in place of {@link detail} when this reader may not have it: the words
     * of a room message, which only the person's own read and live event carry.
     */
    detailWithheld: z.literal(true).optional(),
    /**
     * One plain line under {@link detail}, outside its box: on an agent's raise
     * card (DOR-4355 M4), the connection's name, which an agent can set, quoted
     * and cut short. The box holds only what changes.
     */
    detailNote: z.string().max(200).optional(),
    /**
     * A Marketplace install or update whose full list is too long for
     * {@link detail} (DOR-3070): the card renders this instead of the detail,
     * and the full list is served by `GET /api/approvals/:id/full-detail`.
     */
    marketplaceSummary: MarketplaceApprovalSummarySchema.optional(),
    /**
     * The thing this would act on, named — when the server could name it.
     *
     * Absent is the honest answer, not a bug: an action with no opaque id has
     * nothing to resolve, and an id whose registry no longer holds it cannot be
     * named without inventing something. Either way the id itself is still in
     * {@link summary}, so a card without a subject says exactly what it always
     * said. A surface renders this ABOVE the summary and never INSTEAD of it.
     */
    subject: ApprovalSubjectSchema.optional(),
    /**
     * Which surface the request arrived over, when no agent identity resolved.
     *
     * Only ever set alongside an ABSENT {@link requestedBy}: once DorkOS knows
     * who asked, saying where it came from is noise. It exists so an
     * unattributed card can say the true thing it knows instead of the vague
     * one it used to.
     */
    origin: z.enum(APPROVAL_ORIGINS).optional(),
    /**
     * The arguments OTHER than the subject, rendered — present only alongside a
     * {@link subject}, and only when there are any.
     *
     * ## Why this exists rather than the card re-reading `summary`
     *
     * `summary` is one self-contained sentence, because a notification and an
     * Activity row have no card around them to supply the missing half. A CARD
     * does: it already draws the title as its heading, the requester on its own
     * line, and — once one resolves — the subject in bold. Rendering the whole
     * sentence underneath then says the title twice and the name twice, which is
     * a wall of text in the one place a person is trying to make a decision.
     *
     * So the card renders this instead, and it carries exactly what the card is
     * not already showing. Absent means there is nothing left to say, and the
     * card shows nothing rather than repeating itself.
     *
     * Bounded and swept identically to `summary`: it is built by the same
     * renderer, from the same allowlist, with the same per-value caps.
     */
    otherArguments: z.string().max(APPROVAL_SUMMARY_MAX_LENGTH).optional(),
    /**
     * What a connected-app action would do: the app, the account, the action
     * and its arguments (DOR-2504). Present only on an approval for a
     * connected-app action, where it replaces the summary on a card; the
     * summary still says the same thing in one sentence for surfaces with no
     * card around them. Built by the server from stored records, never from the
     * agent's own words (see {@link ApprovalServiceActionSchema}).
     */
    serviceAction: ApprovalServiceActionSchema.optional(),
    /**
     * The project of the folder the asking session ran in, stamped by the
     * server (spec `flow-multiproject` §6.2): null when that folder is in no
     * repository or no session asked. ABSENT when the server has not resolved
     * it yet, or is older.
     */
    project: ProjectRefSchema.nullable().optional(),
  })
  .openapi('PendingApproval');

/** An approval waiting on a person. */
export type PendingApproval = z.infer<typeof PendingApprovalSchema>;

/** Every approval waiting on a person: the rows of `GET /api/approvals/pending`, read whole. */
export const PendingApprovalsResponseSchema = z
  .object({
    approvals: z.array(PendingApprovalSchema),
  })
  .openapi('PendingApprovalsResponse');

/** Every approval waiting on a person, as the app holds the whole list. */
export type PendingApprovalsResponse = z.infer<typeof PendingApprovalsResponseSchema>;

/** One page of `GET /api/approvals/pending`, oldest first (DOR-4982). */
export const PendingApprovalsPageSchema = PendingApprovalsResponseSchema.extend({
  nextCursor: nextCursorOutput,
}).openapi('PendingApprovalsPage');

/**
 * How a pending approval ended. `expired` is reported when a token is presented
 * after its window closed, so the cockpit can retire a stale card even though
 * nobody clicked anything.
 */
export const APPROVAL_OUTCOMES = ['granted', 'denied', 'expired', 'consumed'] as const;

/** How a pending approval ended. */
export type ApprovalOutcome = (typeof APPROVAL_OUTCOMES)[number];

/**
 * How an IN-SESSION capability approval hold ended (DOR-939).
 *
 * `granted`/`denied` are an operator decision the held call resumed on; `expired`/
 * `timeout` are the no-decision paths that degrade the held call back to today's
 * `approval_required` poll payload (`expired`: the token's own window closed;
 * `timeout`: the hold's own cap elapsed, or its abort signal fired first). It is
 * a superset of {@link APPROVAL_OUTCOMES}' relevant members, kept distinct
 * because a hold can end for reasons the token lifecycle has no word for.
 */
export const CAPABILITY_APPROVAL_OUTCOMES = ['granted', 'denied', 'expired', 'timeout'] as const;

/** How an in-session capability approval hold ended. */
export const CapabilityApprovalOutcomeSchema = z.enum(CAPABILITY_APPROVAL_OUTCOMES);

/** How an in-session capability approval hold ended. */
export type CapabilityApprovalOutcome = (typeof CAPABILITY_APPROVAL_OUTCOMES)[number];

/**
 * The two ways to say yes on a request card (spec `agent-permissions` D7).
 *
 * - `once` — allow this one call.
 * - `always` — allow this call AND set this action to Allowed for this agent
 *   from now on, through the same permission service Settings uses.
 */
export const APPROVAL_ANSWERS = ['once', 'always'] as const;

/** One of {@link APPROVAL_ANSWERS}. */
export type ApprovalAnswer = (typeof APPROVAL_ANSWERS)[number];

/**
 * Request body of `POST /api/approvals/:id/decision`: a yes or a no.
 *
 * - `once` allows this one call. `always` also sets this action to Allowed for
 *   the agent that asked; refused with 409 `always_not_offered` when DorkOS does
 *   not know which agent asked, the action has no area, or its area is never
 *   Allowed. The card's `alwaysOffered` says so in advance.
 * - `deny` refuses it, with an optional `reason` the requester sees.
 */
export const ApprovalDecisionBodySchema = z
  .discriminatedUnion('answer', [
    z.object({ answer: z.enum(APPROVAL_ANSWERS) }).strict(),
    z.object({ answer: z.literal('deny'), reason: z.string().max(1024).optional() }).strict(),
  ])
  .openapi('ApprovalDecisionBody');

/** Request body of `POST /api/approvals/:id/decision`. */
export type ApprovalDecisionBody = z.infer<typeof ApprovalDecisionBodySchema>;

/** Response body of `POST /api/approvals/:id/decision`. */
export const ApprovalDecisionResponseSchema = z
  .object({
    ok: z.literal(true),
    /** ULID of the approval that was decided. */
    approvalId: z.string(),
    /** The decision that was recorded. */
    outcome: z.enum(['granted', 'denied', 'incomplete']),
    /** On a yes: whether it was for this one call or from now on. */
    answer: z.enum(APPROVAL_ANSWERS).optional(),
  })
  .openapi('ApprovalDecisionResponse');

/** Response body of `POST /api/approvals/:id/decision`. */
export type ApprovalDecisionResponse = z.infer<typeof ApprovalDecisionResponseSchema>;

/** One declined hook row, retained for individual person-requested reviews. */
export const DeclinedHookApprovalSchema = z.object({
  approval: PendingApprovalSchema,
  declineKind: z.enum(['incomplete', 'refused']),
  canAskAgain: z.boolean(),
  reviewPending: z.boolean(),
  askedAgain: z.boolean(),
});
export type DeclinedHookApproval = z.infer<typeof DeclinedHookApprovalSchema>;
export const DeclinedHookApprovalsResponseSchema = z.object({
  approvals: z.array(DeclinedHookApprovalSchema),
});
export type DeclinedHookApprovalsResponse = z.infer<typeof DeclinedHookApprovalsResponseSchema>;
/** One page of `GET /api/approvals/declined-hooks`, newest decision first (DOR-4982). */
export const DeclinedHookApprovalsPageSchema = DeclinedHookApprovalsResponseSchema.extend({
  nextCursor: nextCursorOutput,
});

/** The same requester label on cards, chats and confirmation sheets. */
export function approvalRequesterLabel(requestedBy: string): string {
  return requestedBy.split('/').filter(Boolean).pop() ?? requestedBy;
}
