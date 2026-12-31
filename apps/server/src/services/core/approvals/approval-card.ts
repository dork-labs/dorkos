/**
 * A stored approval row, as the card every surface draws.
 *
 * @module services/core/approvals/approval-card
 */
import { agentRaiseNote, isAgentRaiseCard } from './agent-raise/agent-raise-cards.js';
import type { approvals } from '@dorkos/db';
import {
  isExtensionCapabilityId,
  type CapabilitySource,
  type CapabilityTier,
} from '@dorkos/shared/capabilities';
import type { ProjectRef } from '@dorkos/shared/project-schemas';
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import type { PermissionAreaId } from '@dorkos/shared/permissions';
import {
  cannotAllowCard,
  incompletePackageLabel,
  requiresCompleteCard,
} from './approval-completeness.js';
import { isAlwaysOffered } from './always-offered.js';
import { withMarketplaceSummary, withServiceAction } from './approval-storable.js';
import { withAskLess, withMarkReason, type MarkOffersNow } from './model/stored-mark-reason.js';
import { extensionSourcePhrase } from './approval-summary.js';
import { approvalStepUpHash } from './model/approval-step-up-binding.js';
import { requestCodeForHash } from '@dorkos/shared/approval-text';

/** A stored approval row, as Drizzle infers it. */
export type ApprovalRow = typeof approvals.$inferSelect;

/** The decision route’s scope, read from the same row as its card. */
export interface ApprovalAnswerScope {
  /** The capability id or hand-registered tool name. */
  capabilityId: string;
  /** The agent's path, or `null` for an unidentified request. */
  agentPath: string | null;
  /** The recorded area, or `null` for an action with no area. */
  area: PermissionAreaId | null;
  /** Whether "Always allow" may be answered (see {@link isAlwaysOffered}). */
  alwaysOffered: boolean;
  /** Whether the agent asked past a Blocked permission. */
  blockedRequest: boolean;
  /** Whether granting it could raise what agents may do (DOR-3037). */
  raisesPermissions: boolean;
  /** Where the request stands right now. */
  state: 'pending' | 'granted' | 'denied';
  /** Whether it is spent, written off, or past its window. */
  closed: boolean;
  /** The recorded permission tier of the action. */
  tier: CapabilityTier;
}

/**
 * The recorded area, read defensively: a hand-edited row never breaks a card.
 *
 * @param area - The stored area, or `null`.
 */
export function recordedArea(area: string | null): PermissionAreaId | null {
  return area === null ? null : (area as PermissionAreaId);
}

/**
 * The lookups the approval service is built with that a card reads live, when
 * it is read rather than when it is stored. Each is omitted in tests and in
 * boots without the thing it reads; the card then leaves its field out.
 */
export interface ApprovalCardLookups {
  /**
   * Resolves a capability's title and tier for the card. Omitted in tests and in
   * boots without a registry, where an unknown id falls back to its own id and
   * the most cautious tier.
   */
  describeCapability?: CapabilityDescriptorLookup;
  /**
   * The project of the folder the asking session ran in, when it is already
   * known (spec `flow-multiproject` §6.2): `null` for no project, `undefined`
   * when not resolved yet (the card then leaves the field out). Synchronous,
   * because a card is built while an agent waits; `GET /api/approvals/pending`
   * resolves the service's `pendingFolders` first so its read is complete.
   */
  projectForFolder?: (cwd: string) => ProjectRef | null | undefined;
  /**
   * The name this DorkOS recorded for the agent computer a `dork:host:`
   * reference names (DOR-5711), or `undefined` when that record is gone or no
   * longer linked. Never a name the computer reports about itself.
   */
  computerNameOf?: (hostRef: string) => string | undefined;
  /**
   * Whether a yes to this card covers the rest of its turn right now
   * (`core/prompts/team-write-turn-yes.ts`). The card's words only; no gate reads it.
   */
  coversTurn?: (approvalId: string) => boolean;
  /**
   * The agent registered at a path now, so the card can wear its face. One registered
   * after the request never asked, so the card leaves it out.
   * A label could not say: an agent writes its own name, and may copy another's.
   */
  agentAtPath?: (agentPath: string) => { id: string; registeredAt: string } | undefined;
  /** What a card the turn's outside text raised may offer now; without it, cards offer nothing. */
  markOffersNow?: MarkOffersNow;
}

/**
 * Who a card is built for, by what its reason and a message's words may carry: `false`, the kinds of place alone;
 * `'live-event'`, the names too, on the one payload every window of the person's gets; `true`,
 * the person's own read, which also gets what the card may offer, since that read alone knows the
 * device it answers.
 */
type MarkReader = boolean | 'live-event';

/**
 * The actions whose card detail is a message's own words (`services/rooms/service/message-card.ts`),
 * what a room's canvas would show (`services/rooms/canvas/canvas-document-card.ts`), or what an
 * agent is told (`services/mesh/doors/agent-update-capability.ts`). Only the person reads them: an
 * agent need not be in the room, and a chat's stream has other readers.
 */
const PEOPLE_ONLY_DETAIL: ReadonlySet<string> = new Set([
  'rooms.post',
  'rooms.post_message',
  'rooms.reply_in_thread',
  'rooms.open_canvas_document',
  'rooms.change_canvas_document',
  'mesh.update_agent',
]);

/** A row's detail as this reader may have it: people-only words for the person, else a flag. */
function detailFor(
  row: ApprovalRow,
  markReader: MarkReader
): Pick<PendingApproval, 'detail' | 'detailWithheld'> {
  if (row.detail === null) return {};
  return markReader === false && PEOPLE_ONLY_DETAIL.has(row.capabilityId)
    ? { detailWithheld: true }
    : { detail: row.detail };
}

/** What a card reads live, beside its stored row. */
export interface ApprovalCardContext {
  /** The room whose turn raised it, when there is one. */
  roomId?: string;
  /** Whether the card should suggest Always allow; asked only of a card that offers it. */
  suggestAlways?: (row: ApprovalRow) => { allowedThisWeek: number } | null;
  /** The service's live lookups; see {@link ApprovalCardLookups}. */
  lookups?: ApprovalCardLookups;
}

/**
 * A row's subject, both halves or neither: a label with no id behind it is the
 * shape this field exists to avoid, since the id is what makes the name checkable.
 *
 * @param row - The stored approval.
 */
function subjectOfRow(row: ApprovalRow): { subject?: PendingApproval['subject'] } {
  if (!row.subjectKind || !row.subjectLabel || !row.subjectId) return {};
  const { subjectKind: kind, subjectLabel: label, subjectId: id, subjectPlace } = row;
  return { subject: { kind, label, id, ...(subjectPlace ? { place: subjectPlace } : {}) } };
}

/**
 * Project a stored row into the app-facing shape. Never includes the hash.
 *
 * @param row - The stored approval.
 * @param markReader - What this reader may have of the card's reason; see {@link MarkReader}.
 * @param context - What the card reads live; see {@link ApprovalCardContext}.
 */
export function toPendingApproval(
  row: ApprovalRow,
  markReader: MarkReader,
  context: ApprovalCardContext = {}
): PendingApproval {
  const { roomId, suggestAlways, lookups = {} } = context;
  const { describeCapability, projectForFolder, computerNameOf, agentAtPath, markOffersNow } =
    lookups;
  const placed = row.requestedByPath ? agentAtPath?.(row.requestedByPath) : undefined;
  const requesterAgentId =
    placed && Date.parse(placed.registeredAt) <= Date.parse(row.createdAt) ? placed.id : undefined;
  // Read live from the capability, like the source: a badge that says what a
  // yes does, for the cards that name one (DOR-3359).
  const consequence = describeCapability?.(row.capabilityId)?.consequence;
  const alwaysOffered = isAlwaysOffered(row);
  const suggestion = alwaysOffered ? (suggestAlways?.(row) ?? null) : null;
  const project = projectForFolder
    ? row.requestingCwd
      ? projectForFolder(row.requestingCwd)
      : null
    : undefined;
  // Only an extension's tool names a source, and only while it runs: the card
  // then says which extension it is from. Read live, like the room above, and
  // shown only while it is the extension the stored summary named, so the
  // subtitle never contradicts the sentence under it (a rename or a reinstall
  // under the same id drops it).
  const live = isExtensionCapabilityId(row.capabilityId)
    ? describeCapability?.(row.capabilityId)?.source
    : undefined;
  // The agent computer the call came on, by the name this DorkOS recorded for
  // it, read now: a record that is gone or unlinked names nothing (DOR-5711).
  const requestedVia = row.requestedViaHostId
    ? computerNameOf?.(row.requestedViaHostId)
    : undefined;
  const source = live && row.summary.includes(extensionSourcePhrase(live.name)) ? live : undefined;
  return {
    approvalId: row.id,
    requestCode: requestCodeForHash(approvalStepUpHash(row)),
    capabilityId: row.capabilityId,
    capabilityTitle:
      row.capabilityId === 'harness.project_hooks'
        ? `${incompletePackageLabel(row.packageRequest)} wants to run code on this computer`
        : row.capabilityTitle,
    tier: row.tier,
    ...(consequence ? { consequence } : {}),
    summary: row.summary,
    ...(row.capabilityId === 'harness.project_hooks' ||
    (requiresCompleteCard(row.capabilityId) && cannotAllowCard(row))
      ? { packageLabel: incompletePackageLabel(row.packageRequest) }
      : {}),
    ...(cannotAllowCard(row) ? { cannotAllow: true as const } : {}),
    ...(row.requestText ? { requestText: row.requestText } : {}),
    ...detailFor(row, markReader),
    // An agent's raise card keeps a name an agent can set out of its box (DOR-4355 M4).
    ...(isAgentRaiseCard(row.capabilityId) && agentRaiseNote(row.id)
      ? { detailNote: agentRaiseNote(row.id) }
      : {}),
    ...(row.requestedBy ? { requestedBy: row.requestedBy } : {}),
    ...(requestedVia ? { requestedVia } : {}),
    ...subjectOfRow(row),
    ...(row.origin && !row.requestedBy ? { origin: row.origin } : {}),
    // Gated on the SUBJECT, not on itself: the card only swaps the summary out
    // for this when it has a subject block to swap it for, so a remainder
    // without one would be a clause nothing renders.
    ...(row.otherArguments && row.subjectLabel ? { otherArguments: row.otherArguments } : {}),
    ...withServiceAction(row.serviceAction),
    ...withMarkReason(row, markReader !== false),
    ...(markReader === true ? withAskLess(row, markOffersNow) : {}),
    ...(lookups.coversTurn?.(row.id) ? { coversTurn: true as const } : {}),
    ...withMarketplaceSummary(row.marketplaceSummary),
    // The raw path stays off the wire (see `requestedByPath`'s own comment); what
    // goes out is the one bit a surface needs, which is whether there is one.
    hasAgentPath: row.requestedByPath !== null,
    ...(requesterAgentId ? { requesterAgentId } : {}),
    area: recordedArea(row.area),
    alwaysOffered,
    ...(suggestion
      ? { suggestAlways: true as const, allowedThisWeek: suggestion.allowedThisWeek }
      : {}),
    ...(row.blockedRequest ? { blockedRequest: true as const } : {}),
    ...(row.blockedRequest && row.requestReason ? { requestReason: row.requestReason } : {}),
    ...(roomId ? { roomId } : {}),
    ...(project !== undefined ? { project } : {}),
    ...(source ? { source: { kind: source.kind, id: source.id, name: source.name } } : {}),
    requestedAt: row.createdAt,
    expiresAt: row.expiresAt,
  };
}

/**
 * How the service learns a capability's human-facing title and permission tier.
 *
 * Deliberately NOT part of {@link ApprovalRequestInput}: if a requester could
 * state its own tier, an `act` operation could dress itself as `destructive` to
 * scare an operator, or a `destructive` one could soften itself to look routine.
 * The card's identity region is derived from the capability registry, which is
 * the single source of truth every other agent-facing surface is generated from,
 * so it cannot be spoofed by whoever is asking.
 *
 * Injected as a function rather than a registry import because the registry is
 * composed from the very domains that request approvals — a static import would
 * close a cycle, and the registry is composed later in boot than this service.
 *
 * Lives beside the card it describes; only the service names it.
 *
 * @param capabilityId - The capability id to describe.
 * @returns Its title and tier, or `undefined` when the registry has no such id.
 */
export type CapabilityDescriptorLookup = (capabilityId: string) =>
  | {
      title: string;
      tier: CapabilityTier;
      source?: CapabilitySource;
      /** What a yes does, for the badge in place of the tier's own label. */
      consequence?: string;
      /**
       * Whether a request's own `title` is honoured. Only server code that
       * builds titles from fixed templates sets it (the repo pins); for any
       * other capability a request's title is ignored, so no request an agent
       * can shape names its own card.
       */
      titledPerRequest?: true;
    }
  | undefined;

/**
 * What the grant route needs to answer one approval: the action, the agent that
 * asked, and what the gate recorded about it. Never includes token material.
 */
export interface ApprovalAnswerScope {
  /** The capability id or hand-registered tool name. */
  capabilityId: string;
  /** The agent's path, or `null` for an unidentified request. */
  agentPath: string | null;
  /** The recorded area, or `null` for an action with no area. */
  area: PermissionAreaId | null;
  /** Whether "Always allow" may be answered (see {@link isAlwaysOffered}). */
  alwaysOffered: boolean;
  /** Whether the agent asked past a Blocked permission. */
  blockedRequest: boolean;
  /** Whether granting it could raise what agents may do (DOR-3037). */
  raisesPermissions: boolean;
  /** Where the request stands right now. */
  state: 'pending' | 'granted' | 'denied';
  /** Whether it is spent, written off, or past its window. */
  closed: boolean;
  /** The recorded permission tier of the action. */
  tier: CapabilityTier;
  /**
   * Whether this card is a person's yes to one paid run (DOR-4204 PR 2): it is
   * answered only Allow once, by the owner in DorkOS, never from the network.
   */
  spend: boolean;
}

/** The grant route's scope, from the same stored row the card renders. */
export function toAnswerScope(row: ApprovalRow, expired: boolean): ApprovalAnswerScope {
  return {
    capabilityId: row.capabilityId,
    agentPath: row.requestedByPath,
    area: recordedArea(row.area),
    alwaysOffered: isAlwaysOffered(row),
    blockedRequest: row.blockedRequest,
    raisesPermissions: row.raisesPermissions,
    state: row.state,
    closed: row.consumedAt !== null || expired,
    tier: row.tier,
    spend: withServiceAction(row.serviceAction).serviceAction?.keptCardBecause === 'spend',
  };
}
