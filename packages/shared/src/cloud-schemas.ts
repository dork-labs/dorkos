/**
 * Cloud-link wire contract — the shapes exchanged over the local `/api/cloud/*`
 * routes that link this DorkOS instance to a DorkOS account (accounts-and-auth
 * P2). The server owns the state machine; these are the read/response shapes the
 * client Settings panel renders. The instance token is never part of any shape
 * here — it is server-side only and never leaves the machine.
 *
 * @module shared/cloud-schemas
 */

/**
 * The link-flow state the client UI reads.
 *
 * - `idle` — not linked, no flow in progress (also the state a user-initiated
 *   unlink returns to).
 * - `pending` — a device flow is in progress; awaiting the user to enter the code.
 * - `linked` — this instance is linked to a DorkOS account.
 * - `expired` — the device code lapsed before it was entered.
 * - `denied` — the user rejected the link request.
 * - `unlinked` — the cloud revoked this instance's key (show a re-link action).
 */
export type CloudLinkState = 'idle' | 'pending' | 'linked' | 'expired' | 'denied' | 'unlinked';

/**
 * `GET /api/cloud/account-link` — the live link-flow state machine, polled while a
 * device flow transitions from `pending` to a terminal state. `accountLabel` and
 * `lastHeartbeatAt` are present only once a heartbeat has landed.
 */
export interface CloudLinkStatus {
  state: CloudLinkState;
  /** The linked account's label (email). Absent until the first heartbeat lands. */
  accountLabel?: string;
  /** ISO timestamp of the most recent successful heartbeat. Absent until one lands. */
  lastHeartbeatAt?: string;
  /**
   * How a relink ended when it did not replace the key. Present only while
   * `linked`: this instance stayed linked the whole time.
   */
  relinkOutcome?: 'denied' | 'expired' | 'failed';
  /**
   * The codes of the flow waiting for approval: present only while `pending`,
   * and only to the owner of this DorkOS. Every tab shows this one code.
   */
  pending?: StartLinkResult;
  /**
   * The code whose approval made this link: present only while `linked` by
   * it, never after a relink that did not replace the link.
   */
  approvedCode?: string;
  /**
   * The name a link started now with no name would send: present only while
   * `idle` or `expired`, and only to the owner. The app's form shows it, and a
   * start that leaves it alone sends no name (DOR-4991).
   */
  suggestedDeviceName?: string;
}

/**
 * `GET /api/cloud/status` — the settled linked/unlinked summary used for the
 * Settings panel's initial render.
 */
export interface CloudLinkSummary {
  linked: boolean;
  /** The linked account's label (email), or `null` until a heartbeat lands. */
  accountLabel: string | null;
  /** ISO timestamp of the most recent heartbeat, or `null` if none yet. */
  lastHeartbeatAt: string | null;
}

/**
 * `POST /api/cloud/link-flows` — the codes the human enters to approve the link.
 * `verificationUri` is the page to open; `userCode` is the short code to type.
 */
export interface StartLinkResult {
  /** Short (8-char) code the user enters on the verification page. */
  userCode: string;
  /** URL of the activation page (e.g. `https://dorkos.ai/activate`). */
  verificationUri: string;
  /**
   * The activation page with the code already filled in, so opening it needs
   * no typing. Absent when the service sent none; open `verificationUri` then.
   */
  verificationUriComplete?: string;
  /** ISO timestamp at which `userCode` expires. */
  expiresAt: string;
  /**
   * The name the account will call this computer once the code is approved.
   * Absent only from a server older than DOR-4991.
   */
  deviceName?: string;
}

// ---------------------------------------------------------------------------
// The plan-aware surfaces (DOR-2027).
//
// These shapes wrap the `/v1` contract rather than restating it: the payloads
// themselves are `@dork-labs/cloud-api` types, and all this layer adds is the
// one thing the contract cannot express — whether THIS instance has anything to
// show. Every response below is a discriminated union on `available`, so a
// surface renders an empty state instead of guessing from a missing field, and
// an install with no cloud account gets `available: false` on every route
// without a single request leaving the machine.
//
// Catalog blindness holds through here unchanged: no plan name, plan id or
// price is ever named by this module. Amounts stay the contract's micro-unit
// DECIMAL STRINGS all the way to the renderer, so nothing rounds them through a
// float on the way to a screen.
// ---------------------------------------------------------------------------

import type {
  Balance,
  CommunityMove,
  CommunityNameCheckResponse,
  Entitlements,
  HostedCommunity,
  Member,
  Nudge,
  OffersResponse,
  Org,
  Problem,
  Seat,
  UsageResponse,
} from '@dork-labs/cloud-api';

/**
 * `GET /api/cloud/plan` — what the plan card renders.
 *
 * `balance` is `null` when the service serves an entitlement but no credit
 * position; the card then renders the plan half alone.
 */
export type CloudPlanResponse =
  { available: false } | { available: true; entitlements: Entitlements; balance: Balance | null };

/**
 * `GET /api/cloud/usage` — what the credits gauge reads.
 *
 * `usage` is the last 30 days of inference, grouped as asked; its `from` and
 * `to` describe that window. Its `otherCharges`, when present, is the latest
 * settled billing period of each charge that is not inference, read over a
 * longer window because a period appears only in a window it started in. Each
 * of those rows carries its own `periodStart` and `periodEnd`.
 */
export type CloudUsageResponse = { available: false } | { available: true; usage: UsageResponse };

/**
 * `GET /api/cloud/nudge` — the already-reduced comparison, or nothing.
 *
 * The service does the subtraction. `available: false` is the ordinary answer
 * (the route sits behind a server flag), and the nudge simply does not render.
 */
export type CloudNudgeResponse = { available: false } | { available: true; nudge: Nudge };

/** `GET /api/cloud/orgs` — the organizations this account belongs to. */
export type CloudOrgsResponse = { available: false } | { available: true; orgs: Org[] };

/**
 * `GET /api/cloud/orgs/:orgId/members` — who could hold a person seat.
 *
 * The seat surface reads this so assigning a seat picks a real subject rather
 * than asking somebody to type an opaque identifier at it.
 */
export type CloudMembersResponse = { available: false } | { available: true; members: Member[] };

/** `GET /api/cloud/orgs/:orgId/seats` — one organization's seats. */
export type CloudSeatsResponse = { available: false } | { available: true; seats: Seat[] };

/**
 * The answer to a seat write.
 *
 * A refusal arrives as the contract's own problem envelope, passed through
 * verbatim. That is what lets the app explain that an action needs a plan
 * change using the service's words — `title`, `detail` and
 * `requiredPlanDisplayName` — and never a plan name of its own.
 */
export type CloudSeatActionResponse =
  { ok: true; seat?: Seat } | { ok: false; problem: Problem } | { ok: false; message: string };

/**
 * `GET /api/cloud/offers` — everything the service will sell this account right
 * now, exactly as it sent it.
 *
 * Render the offers in the order given and never re-sort them. Every name and
 * amount on them is the service's; `skuId` goes back unchanged to
 * `POST /api/cloud/billing/checkout`.
 */
export type CloudOffersResponse =
  { available: false } | { available: true; offers: OffersResponse };

/** Which page `POST /api/cloud/billing/:page` opens: the billing portal, checkout, or buying credits. */
export type CloudBillingPage = 'portal' | 'checkout' | 'topup';

/**
 * The answer to `POST /api/cloud/billing/:page`: the web address of a billing
 * session just started, to open in the person's own browser, or a refusal.
 *
 * Nothing is paid inside the app. A refusal is the service's own problem
 * envelope, or the local server's one plain sentence when the service could
 * not be asked (not linked, unreachable) or does not offer this page to the
 * account. It answers HTTP 200 either way, for the reason
 * `CloudSeatActionResponse` gives.
 */
export type CloudBillingSessionResponse =
  { ok: true; url: string } | { ok: false; problem: Problem } | { ok: false; message: string };

/**
 * Where an account export stands, as the service answered.
 *
 * `downloadUrl` is null until the export is ready; asking again is how to get
 * it. Once present it is an https link the person opens in their own browser,
 * which may ask them to sign in first.
 */
export interface CloudAccountExport {
  requestedAt: string;
  readyAt: string | null;
  downloadUrl: string | null;
  /**
   * Whether this request asked the service to email the account when the
   * export is ready. Asked only when the answer had no link, so the app may
   * say an email will follow only when this is true.
   */
  emailRequested: boolean;
}

/** `POST /api/cloud/account/exports` — the export just asked for, or a refusal. */
export type CloudAccountExportResponse =
  | { ok: true; export: CloudAccountExport }
  | { ok: false; problem: Problem }
  | { ok: false; message: string };

/**
 * A request to delete the DorkOS account that the service accepted.
 *
 * Nothing is deleted yet: a confirmation link went to `confirmationSentTo`
 * (written as the service chose to show it), and the account goes only when
 * the person follows it. `confirmBy` is when that link stops working, or null
 * when the service sets no limit.
 */
export interface CloudAccountDeletion {
  requestedAt: string;
  confirmationSentTo: string;
  confirmBy: string | null;
}

/** `POST /api/cloud/account/deletion` — the request just accepted, or a refusal. */
export type CloudAccountDeletionResponse =
  | { ok: true; deletion: CloudAccountDeletion }
  | { ok: false; problem: Problem }
  | { ok: false; message: string };

/**
 * Why a seat write answers `200` even when it refused.
 *
 * `fetchJSON` throws on every non-2xx, which would turn a refusal into an
 * exception and leave the service's own words — the whole point of the envelope
 * — somewhere the surface cannot render them. The service's status rides inside
 * `problem.status` instead, so nothing is lost and the caller writes one path.
 */

/** How far a runtime's credits wiring has got. */
export type CloudCreditsRuntimeState = 'wired' | 'follow-up';

/**
 * `GET /api/cloud/credits` — a credential-free description of the credits path.
 *
 * It carries no token, no endpoint and no amount: only whether credits can be
 * chosen on this computer, which runtimes they reach, and the notices about
 * choices made for the person that the app owes them.
 */
export interface CloudCreditsStatus {
  /** Whether DorkOS credits can be chosen here: linked, and not switched off. */
  enabled: boolean;
  /** Whether `DORKOS_CLOUD_CREDITS` has switched credits off for this server. */
  killed: boolean;
  /** Whether this computer is linked to a DorkOS account. */
  linked: boolean;
  /** Whether a live inference token is held. Never the token itself. */
  ready: boolean;
  /** Per-runtime state, derived from what each runtime declares. */
  runtimes: Record<'claude-code' | 'opencode' | 'codex' | 'doe', CloudCreditsRuntimeState>;
  /**
   * Each runtime's recorded choice, and who made it. A runtime with no record
   * runs on its own sign-in by default.
   */
  defaults?: Partial<Record<string, CloudCreditsChoice>>;
  /** Notices the app owes the person, each shown until they act on it. */
  notices?: CloudCreditsNotice[];
  /**
   * Whether the DorkOS runtime can run on credits yet, for a first run that
   * waits on it (spec `one-minute-onboarding` §5.2). See
   * {@link CloudCreditsReadiness}.
   */
  readiness?: CloudCreditsReadiness;
}

/**
 * How far a link has got towards running the DorkOS runtime on credits:
 *
 * - `unlinked`: this computer is not linked to a DorkOS account.
 * - `linked`: linked, and not ready yet (still minting, list not read yet).
 * - `needs-card`: linked, and the account has no saved payment method.
 * - `ready`: a credits token serves a format the DorkOS runtime speaks, and the
 *   service names a model to start with in it.
 * - `refused`: the service said this account cannot use credits.
 */
export type CloudCreditsReadiness = 'unlinked' | 'linked' | 'needs-card' | 'ready' | 'refused';

/**
 * Who made a credits choice: `default` when DorkOS filled a gap on a new link
 * (a runtime with no sign-in at all), `user` when a person chose.
 */
export type CloudCreditsChosenBy = 'default' | 'user';

/** One runtime's recorded choice, as `GET /api/cloud/credits` reports it. */
export interface CloudCreditsChoice {
  /** What new work on the runtime runs on by default. */
  runsOn: 'credits' | 'own-sign-in';
  /** Who chose it. */
  chosenBy: CloudCreditsChosenBy;
}

/**
 * A notice about credits the person is owed, each dismissible:
 *
 * - `filled`: a new link set these runtimes to credits because none had a
 *   sign-in at all. Offers Change and Undo all.
 * - `offer`: this computer was linked before credits were a choice, so nothing
 *   was switched; credits are offered once.
 * - `signed-in`: a runtime DorkOS set to credits now has a working sign-in of
 *   its own, so switching back is offered once.
 */
export type CloudCreditsNotice =
  | { kind: 'filled'; runtimes: string[] }
  | { kind: 'offer' }
  | { kind: 'signed-in'; runtime: string };

/** `PUT /api/cloud/credits/default` body: a person's choice for one runtime's default. */
export interface CloudCreditsDefaultRequest {
  /** The runtime whose default to change. */
  runtime: string;
  /** `true` runs new work on credits by default; `false` returns it to its own sign-in. */
  useCredits: boolean;
}

/** `POST /api/cloud/credits/notices/dismiss` body. */
export interface CloudCreditsNoticeDismissRequest {
  /** Which notice to settle. */
  kind: CloudCreditsNotice['kind'];
  /** For `signed-in`, the runtime the notice is about. */
  runtime?: string;
}

// ---------------------------------------------------------------------------
// Hosted communities (community-host-operator-api P5).
//
// The local server makes every hosted-community call with this instance's own
// credential and hands the browser the parsed value, never the service's raw
// body. Two one-time credentials exist in this family, and neither is in any
// shape below except the one that exists to open it: a move's upload token
// never leaves the local server (it streams the export itself), and an owner
// claim link reaches the browser only as the answer to the one action whose job
// is to open it (`CloudCommunityClaimLinkResponse`), never in a list, a poll or
// a start.
// ---------------------------------------------------------------------------

/**
 * A refusal from a hosted-community write.
 *
 * `problem` is the service's own envelope, rendered in its own words with its
 * `actionUrl` when it has one; `message` is the local server's plain sentence
 * for everything the service did not describe (unlinked, unreachable). Both
 * answer HTTP 200, for the reason `CloudSeatActionResponse` gives.
 *
 * `mayExist: true` says the write may have taken effect even though it was
 * refused: the account could not be reached, answered with a server error
 * (5xx), or a clean-up this server tried after it did not go through. A
 * caller that retries with an idempotency key keeps the same key then, so the
 * retry picks up what was made instead of making it twice. Absent, the
 * refusal came before anything was made (or after it was undone).
 */
export type CloudCommunityRefusal =
  | { ok: false; problem: Problem; mayExist?: true }
  | { ok: false; message: string; mayExist?: true };

/**
 * How the local server is getting a move's export to its Community server.
 *
 * The browser hands the file to the local server once; the local server then
 * sends it on with the upload token it alone holds. This is that second leg,
 * kept in the local server's memory only: after a restart it is gone, and the
 * move's own state (read from the service) is what is left.
 *
 * - `sending`: bytes are going out; `sentBytes` of `totalBytes`.
 * - `sent`: the Community server took the whole file.
 * - `failed`: it did not. `rejected` means the server refused the bytes and the
 *   same file can be sent again; `interrupted` means the connection broke and
 *   it can be sent again; `expired` means the upload window closed, so the move
 *   has to start over.
 */
export interface CloudCommunityMoveUpload {
  state: 'sending' | 'sent' | 'failed';
  sentBytes: number;
  totalBytes: number;
  failure: 'rejected' | 'interrupted' | 'expired' | null;
}

/** One move, as the service reports it, plus how its upload is going here. */
export type CloudCommunityMove = CommunityMove & {
  /** The local upload leg, or `null` when this server is not sending anything for it. */
  upload: CloudCommunityMoveUpload | null;
};

/**
 * How many hosted communities this account may keep, when the service says.
 *
 * Numbers only, straight from the entitlement's optional `communities` group:
 * either may be `null` when the service did not say, and the app then says
 * nothing about it.
 */
export interface CloudCommunityAllowance {
  maxCommunities: number | null;
  usedCommunities: number | null;
}

/**
 * `GET /api/cloud/communities` — this account's hosted communities and moves.
 *
 * `available: false` when this instance is not linked or the service does not
 * serve the family, with no request leaving the machine in the first case.
 */
export type CloudHostedCommunitiesResponse =
  | { available: false }
  | {
      available: true;
      communities: HostedCommunity[];
      moves: CloudCommunityMove[];
      allowance: CloudCommunityAllowance | null;
    };

/**
 * `GET /api/cloud/communities/sign-in-hosts` — the space servers where the linked
 * DorkOS account signs a person in, as bare origins (`new URL(link).origin`).
 *
 * `available: false` when this instance is not linked, or the service does not
 * offer this sign-in yet; the app then opens every space page exactly as before
 * and says nothing about the account there.
 */
export type CloudCommunitySignInResponse =
  { available: false } | { available: true; origins: string[] };

/** `GET /api/cloud/communities/name-check` — is this web address free right now? Advisory. */
export type CloudCommunityNameCheckResponse =
  { available: false } | { available: true; check: CommunityNameCheckResponse };

/**
 * `POST /api/cloud/communities` — the started community.
 *
 * `claimReady` says the local server holds this community's first owner-claim
 * link, so opening it (`claim-link`) will not have to ask for a fresh one. The
 * link itself is not here.
 */
export type CloudCommunityStartResponse =
  { ok: true; community: HostedCommunity; claimReady: boolean } | CloudCommunityRefusal;

/**
 * `POST /api/cloud/communities/:communityId/claim-link` — the owner-claim link.
 *
 * The one browser-facing shape that carries a one-time credential, because its
 * whole job is to be opened in the person's own browser. Sent `no-store`; the
 * caller opens it at once and keeps no copy.
 */
export type CloudCommunityClaimLinkResponse =
  { ok: true; claimUrl: string; expiresAt: string } | CloudCommunityRefusal;

/** `POST /api/cloud/communities/:communityId/keep` — the kept community and those it held. */
export type CloudCommunityKeepResponse =
  { ok: true; community: HostedCommunity; heldCommunityIds: string[] } | CloudCommunityRefusal;

/** `POST /api/cloud/communities/:communityId/restorations` — the reopened community. */
export type CloudCommunityRestoreResponse =
  { ok: true; community: HostedCommunity } | CloudCommunityRefusal;

/** A move write (start, cancel, send again) — the move as it now stands. */
export type CloudCommunityMoveResponse =
  { ok: true; move: CloudCommunityMove } | CloudCommunityRefusal;

/**
 * `GET /api/cloud/communities/moves/room?bytes=` — whether an export of that
 * size fits on this computer, asked before it is sent. Advisory: sending the
 * file checks again, and nothing is held back for it in between.
 */
export type CloudCommunityMoveRoomResponse = { ok: true } | CloudCommunityRefusal;

/** `GET /api/cloud/communities/moves/:moveId` — one move, read from the service every time. */
export type CloudCommunityMovePollResponse =
  { available: false } | { available: true; move: CloudCommunityMove };

/** What a move needs besides the export file itself. */
export interface CloudCommunityMoveStartInput {
  /** A key the app chooses, so a retried start never makes a second move. */
  idempotencyKey: string;
  /** The new community's name, 1 to 80 characters. */
  name: string;
  /** The new community's web address, when the person chose one. */
  shortName?: string;
}
