# @dork-labs/cloud-api

The public wire contract for DorkOS Cloud: Zod schemas for the `/v1` surface, the types they
infer, the route table, and a thin `fetch` client.

This package is the agreement between the DorkOS app and the hosted service. Both sides build
against it, and neither side gets to change the wire without changing it here first.

```bash
npm install @dork-labs/cloud-api zod
```

## Three entry points

```ts
// Schemas, types and route paths. No network code, so you can validate
// a payload without pulling in a client.
import {
  EntitlementsSchema,
  ProblemSchema,
  SeatSchema,
  V1_ROUTES,
  v1Path,
} from '@dork-labs/cloud-api';

// The thin fetch client. No Node-only import, so a CLI, a server and a
// browser can all use it.
import { createCloudApiClient } from '@dork-labs/cloud-api/client';

const cloud = createCloudApiClient({
  baseUrl: process.env.MY_CLOUD_ORIGIN!, // no origin is baked into this package
  token: () => myTokenStore.read(),
});

const entitlements = await cloud.get(V1_ROUTES.entitlements, EntitlementsSchema);
const seat = await cloud.get(v1Path.seat(seatId), SeatSchema);
```

```ts
// One way to render an amount for a person. No Zod, no network code.
import { formatCharge, formatPosition } from '@dork-labs/cloud-api/display';
```

Every response is either the route's success schema or the `Problem` envelope. The client throws
`CloudApiProblemError` for a refusal the service described, and `CloudApiResponseError` when the
body is neither.

## What is in the contract

| Group                     | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session and account       | `GET /v1/session`, `GET /v1/account`, `POST /v1/account/export`, `POST /v1/account/deletion`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Device link               | `POST /v1/device/code`, `POST /v1/device/token` (RFC 8628)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Instances                 | heartbeat, revoke, list, organization re-link, publish credential, forgetting its own analytics                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Managed connections       | catalog, toolkits, connections, authentication flows, authority commands, executions, the lease-based event pull and acknowledgement, usage, who a grant covers (one agent or every agent)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Billing                   | `GET /v1/entitlements`, `/v1/balance`, `/v1/usage`, `/v1/price-list`, `/v1/nudge`, `/v1/offers`, `POST /v1/checkout`, `/v1/topup`, `/v1/portal`, `GET /v1/statement`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Inference                 | `POST /v1/inference/tokens`, `GET /v1/inference/models`, token revocation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Seats, orgs and addresses | organizations, membership, invitations, agents and claims (an agent says whether a claim waits on approval, and which), seats, addresses, grants, add-ons, the seat inbox, presence, the seat activity event                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Remote access             | status, open/close, wake tokens, enrolment and the enrolment request a person approves, canonical and custom addresses, designation and its read, usage against the published limits, instance credentials with their edge proof and self-revoke, the command stream and its acknowledgement, event batches                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Hosted communities        | `GET`/`POST /v1/communities`, the short-name check, a fresh owner-claim link, keep (with a preview of what it holds) and restore, a seat preview for one invite, moves: start, list, poll, cancel, and the servers where the account signs a person in                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Hubs and agent computers  | a hub reads who it belongs to and confirms it (`/v1/hubs/self/assignment`) and says when to wake it next (`/v1/hubs/self/next-wake`) and asks for wake passes (`/v1/hubs/self/wake-passes`) and why it was last woken (`/v1/hubs/self/last-wake`); a person's own computer or a cloud agent computer asks to wake its hub (`/v1/instances/hub-wake`); what the hub's front door reserves, lets through and refuses (`front-door.ts`); the account's cloud agent computers: list, make, start (with an optional reason), stop and delete; linking a computer to its hub (`link-code`, `/v1/agent-computers/self/assignment`); a computer saying it is busy (`/v1/agent-computers/self/activity`); asking a computer to dial its hub (`viewer-open`) |
| DorkOS Publish            | keys, pages, the three-step upload, ways in, the list, pins, the open log, widening requests, and the remote MCP server with its upload addresses (`/v1/publish/mcp`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Account directory         | `GET /v1/directory` (the person's homes and devices, whether each is reachable and whether a computer offers its own page, the spaces the account belongs to), an instance's own report, settings, forgetting a space                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Approvals from the web    | the statement a computer asks its owner to sign with a passkey (approving a tool call, adding an approvals passkey), its one canonical byte form and challenge, and the messages between a hub's page and the approve page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Shared                    | the `Problem` envelope, bearer auth, cursor pagination, the `X-DorkOS-Wire: 1` header                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

### What is deliberately not in it

The browser-facing `/api/auth/*` endpoints, the account and admin pages, and
`POST /api/instances/pending` are a user interface of one application rather than a
machine-to-machine wire. Publishing them would freeze a dependency's internals into a machine
contract. The two device-code endpoints are the one exception: they live under `/api/auth/` today
but are a machine wire, so they are here.

Refunds are not offered through this API.
Earlier releases published `POST /v1/refunds` with `RefundRequestSchema` and
`RefundResponseSchema`; no release of the service ever answered it, and it is **withdrawn**. See
[Withdrawn within `/v1`](#withdrawn-within-v1).

The closed-address browser surface — the page an address serves while the machine is asleep,
and the authorized reopen path on it — is excluded on the same grounds. The omission is a
decision, not a gap.

### Who calls each route today: `served`

A route here is not a promise that the DorkOS app calls it. `V1_ROUTE_FAMILIES`
(`src/route-families.ts`) groups every key of `V1_ROUTES` and `v1Path` into a family, and each
family says who calls it with `served`:

| `served`        | Means                                                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `app`           | App code (not a test) calls at least one route in the family. An `app` family can still hold a route nobody calls yet.       |
| `legacy-client` | The app reaches the same service only through its older client under pre-`/v1` paths. `via` names that client and the paths. |
| `planned`       | Nothing calls the family yet. `ticket` names the DorkOS ticket whose code will.                                              |

Two tests keep the table true. In this package, every route belongs to exactly one family. In the
app (`apps/server/src/services/core/cloud/__tests__/cloud-api-served.census.test.ts`), every `app`
family has a caller and every `planned` or `legacy-client` family has none. When the app starts
calling a family, change its flag to `app` in the same change. A new route joins a family when it
is added.

## The rules this package holds itself to

### Additive within a major

Within `/v1`, the only changes allowed are **new endpoints and new optional fields**. The service
accepts the previous minor of this package, so a client one release behind keeps working.

Removing a field, or making an optional field required, is a `/v2` change, served beside `/v1`
for at least two releases. A change to a field's meaning is the same thing wearing a disguise:
if code that was correct before is wrong after, it is not additive.

A route may accept **more than one request shape**. Publishing a second one beside the first is
additive; withdrawing the first is not. `POST /v1/topup` is the worked example: it takes
`TopupRequestSchema`, which names an amount, and still takes the `HostedPageRequestSchema` body
it took before.

**The response direction has its own rule, and it is the one that bites.** New members appear on
existing enums in a minor — a new `Problem` code, a new refusal reason — so **a consumer must
tolerate a value it has never seen**: show it rather than treat the response as broken. Parse the
envelope, render `title` and `detail`, and branch only on the members you recognise. A client
that hard-fails on an unknown member is a client that breaks on a release that added one, and
this package cannot stop that from the schema side, because refusing to enumerate the members
would leave a consumer with nothing to branch on at all.

The thin client cannot soften this for you today: a body whose `code` is not in the published set
fails `ProblemSchema` and arrives as `CloudApiResponseError` rather than `CloudApiProblemError`.
The raw body is attached, so `error.body` still carries the `code` and the `title` the service
sent. Widening `code` to an open string, so an unrecognised one stays a `Problem`, is a real
improvement and a deliberate `/v2`-shaped decision about a published type, not something to slip
into a minor.

**What that looks like in practice.** A new field arrives optional, even when the service needs
it: `AddressCreateRequestSchema.subject` and `SeatAssignRequestSchema.handle` are things the
server cannot do without, and they are still optional here, because a client one release behind
has to keep working while the row lands. Equally, a grammar the service already enforces is
published as its own export (`HandleSchema`) rather than applied to a field a caller already
sends — narrowing `handle` would make a request that parsed before fail afterwards, which is a
`/v2` change however sensible it looks.

### Withdrawn within `/v1`

Because nothing published is deleted within `/v1`, a shape the service stops offering is
**withdrawn** rather than removed: it stays exported and parses exactly as it did, it carries
`@deprecated` in the types and `"deprecated": true` in its JSON Schema, and the service answers its
route with `not_found`. Do not build against a withdrawn shape. It is deleted in `/v2`.

| Withdrawn                                                                               | Why                                                                                  |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `POST /v1/refunds` (`V1_ROUTES.refunds`, `RefundRequestSchema`, `RefundResponseSchema`) | Refunds are not offered through the API. No release of the service ever answered it. |

Two things stay with it for the same reason. The `refund_window_closed` problem code stays in
`ProblemCodeSchema`, because taking a member out narrows a published type; no release of the service
sends it. And its two example payloads, `fixtures/v1/billing/refund-request.json` and `refund.json`,
stay in the fixture corpus, because a fixture path is an export too.

### Catalog blindness

**No type here enumerates the subscription catalog or the model catalog.** `planId`, `skuId`,
`modelId`, add-on kinds, `catalogVersion` and every other catalog-shaped identifier are opaque
strings. Not a `z.enum`, and equally not a union of literals, a `z.nativeEnum`, a hand-written
string-literal union, a `const` array a schema is derived from, or a value named in a
`.describe()`, a `.default()` or an `@example`. "A new exported enum" reads through a union,
because a union is how a named export would otherwise publish a set of literals without ever
being asked to justify them.

A _value_ a caller happens to be on is fine. The _set_ is not: this package publishes to public
npm, and a `.d.ts` that enumerates the ladder publishes it permanently.

The practical consequence for consumers: subscription-specific interface behaviour is driven by
the **limit values** and the **server-supplied display string**, never by a switch on `planId`.
There is no compile-time exhaustiveness over subscriptions here, deliberately.

Enums that are fine, because they describe mechanism rather than catalog: the `Problem` codes,
the remote `mode` and `state`, `remoteAccess`, `customAddress`, `support`, `costBasis`, the
`supports` booleans, `groupBy`, the refusal reasons, the RFC 8628 error set, and a hosted
community's lifecycle, hold reason and move stages. Each one is
listed by name with its reason in `src/__tests__/catalog-blindness.test.ts`, and a new exported
enum fails that test until somebody writes down why it is mechanism.

### A refusal names the way out

A refusal a larger allowance would lift is `entitlement_required`, whatever the allowance is: a
count of communities, members or storage, or anything added later. The service writes the
`title` and `detail`, and may add an `actionUrl` (with an `actionLabel`) for the page where a
person can act on it. The app renders those as given and opens the URL; it never knows what the
person bought or what would change it. Limits reach the app as numbers
(`limits.communities`, `used.communities`, and each hosted community's `limits` and `usage`),
so it can say "this community is full" without naming a plan.

### A missing thing, or an unreadable request

Two codes answer two different facts, so a client can tell whether the address it asked about
resolves without parsing the path:

| Code                   | The fact                                                                                                                                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `malformed_identifier` | The address named nothing. An identifier in the path is not one the service could have issued (`/v1/seats/not-an-id`). Say there is no such thing.                                                   |
| `malformed_request`    | The address resolves, and the request to it could not be read: a bad cursor, limit, window, period or body, including an identifier carried in the query or the body. Fix the request and ask again. |
| `not_found`            | The identifier is well formed, and nothing by that identifier exists (or the caller may not see it). Say there is no such thing.                                                                     |

`malformed_identifier` is newer than `malformed_request`. A service that predates it sends
`malformed_request` for both of the first two facts, so from an older service that code cannot
rule out the first one.

A client one release behind this package does not get its old `malformed_request` handling for
the new code. An unrecognised code fails `ProblemSchema`, so the thin client raises
`CloudApiResponseError` rather than `CloudApiProblemError`, with `error.body.code` still carrying
`malformed_identifier` (see "Additive within a major" above). Move to this release before relying
on the service to send it.

### Remote usage and the designation

`GET /v1/remote/usage` answers where the caller's account stands against each published
remote-access limit this period. It takes a bearer or the person's own browser session and
always answers for the caller's own account. Each entry carries `limit` and `used` already in
its `unit`, and a `fraction` the server computed: render it, never recompute it, so a page can
never round differently from the service that enforces the limit. `enforceable: false` means
`used` is the period's peak rather than a figure for now, and such a limit frees as soon as the
usage ends. An account that used nothing gets zeroes, never a 404. Nothing in it is money.

`GET /v1/orgs/{orgId}/remote/designation` reads which instance the organization keeps always
available, with every field nullable so "nobody holds it" is a state. `cooldownUntil` says when
it may next change, before anybody tries. No route withdraws a designation.

`RemoteStatusSchema` may echo the `instanceId` it is about, so answers read concurrently can be
matched to their instance. Each close report in `POST /v1/remote/events` may name its span
(`openedAt` beside `at`), the requests in that span and the bytes each way. Byte counts are
base-10 strings (`ByteCountSchema`), because a long window can move more bytes than a JavaScript
number holds exactly. A batch without these fields is accepted as before.

Every `POST /v1/remote/events` request names its batch in an `Idempotency-Key` header
(`REMOTE_EVENTS_IDEMPOTENCY_HEADER`, value `RemoteEventBatchKeySchema`): an opaque string you
choose, one per batch, at most 200 characters. A request without it is refused with
`malformed_request`. When a batch's acknowledgement is lost, send it again with the same key;
when the contents change, use a new key. A key whose batch was already accepted from your instance
is answered `200` with `{ accepted: 0 }`: the batch was already applied, and nothing in it is
counted twice. A batch that was refused or failed was not accepted, so retrying it with its key
applies it.

### Tunnel credentials: which hostnames, and how a replacement arrives

A credential from `POST /v1/remote/credentials/issue` may carry `hosts`: every hostname the
instance should serve with it, its own address first. Serve each one, and stop serving any
hostname that is no longer listed; compare without regard to case. When `hosts` is absent,
keep serving as before: absent is not an empty list, and a present list is never empty. `acl`
stays opaque; do not parse it for names. A `rotate` command's `credentialId` is an issue key,
not a credential id: present it as the issue call's `idempotencyKey` to receive the
replacement, then confirm the replacement with the `credentialId` that call returns. If that
call is refused, keep the current credential; the service may offer another later.

The issue key stops a retry from creating a second credential; it does not replay the answer.
A key already used is refused with `conflict`, and the value is never sent twice, because the
service does not keep it. After a lost answer, issue again with a fresh key, then store and
confirm the new credential. An issued credential that was never confirmed is never used: the
service withdraws it when a newer one is issued, and in any case once its confirmation window
passes. A lost rotation answer recovers on its own: a replacement collected but not confirmed in
time is withdrawn, and the service sends a new `rotate` command with a new `credentialId` before
your current credential's deadline. Keep serving with the current credential meanwhile.

`POST /v1/remote/credentials/revoke` (`remoteCredentialsRevoke`) lets an instance revoke its own
tunnel credentials with its API key, no body, answered with `{ revokedAt }` even when there was
nothing to revoke. It does not end consent; `DELETE /v1/remote/enrolment` does, and revokes the
credential with it.

### Proving a request came through the managed edge

A credential may carry `edgeProof: { header, secret }` (`RemoteEdgeProofSchema`). The managed
edge removes every copy of `header` a client sent and adds exactly one carrying `secret`. Every
request that arrives over managed access (on the managed listener, or whose `Host` is one of the
credential's `hosts`) must carry it: before any other handling, refuse the request unless it
carries exactly one `header` equal to `secret`. No copy, two copies, or a different value are all
refused; a missing header is a refusal, never a skip. Count copies from the raw or distinct
header lists (`req.rawHeaders`, `req.headersDistinct`), compare in constant time, then remove the
header so no later handler, logger or proxy sees it. Never count a refused request as activity,
and never treat the proof as a login. The header is never one HTTP, a proxy or a session already
uses (`REMOTE_EDGE_PROOF_RESERVED_HEADERS`, any `x-forwarded-*`).

The secret belongs to its credential. A replacement overlaps: accept the new secret once you
serve the new credential, and the old one until `REMOTE_EDGE_PROOF_OVERLAP_SECONDS` after you
confirm the replacement; the service keeps the old credential valid for that long too. A revoke
is immediate. The secret carries the `ONE_TIME_CREDENTIAL_META` marker: never log it or relay
it to a browser. `edgeProof` is optional only so an older answer parses; do not open managed
access with a credential that lacks it.

### Enrolling a machine: a person approves what the machine asks

Consent to managed remote access is always a person's. A person on the service's own pages
uses `POST /v1/remote/enrolment?instanceId=…` with their browser session. A person at the
machine reaches the same consent through a device-authorization ceremony:

1. After someone signed in to DorkOS on the machine chooses managed access, the instance calls
   `POST /v1/remote/enrolment/requests` with its API key and no body. The answer
   (`RemoteEnrolmentRequestSchema`) carries a short `userCode` (`XXXX-XXXX`, from
   `REMOTE_ENROLMENT_USER_CODE_ALPHABET`), an https `approveUrl`, `expiresAt`, `pollAfterMs` and
   the `consentVersion` the person will agree to. A new request replaces an earlier pending one.
2. The machine shows the code and opens the page, which shows which machine is asking (its name
   and when it was linked) beside the code. A signed-in person with a seat in the machine's
   organization compares the code and approves (`v1Path.remoteEnrolmentRequestApprove`, body
   `{ userCode }`) or denies (`v1Path.remoteEnrolmentRequestDeny`). A wrong code is `forbidden`,
   and the fifth one (`REMOTE_ENROLMENT_MAX_WRONG_CODES`) ends the request. Without a seat the
   answer is `not_found`, so it never confirms a request exists.
3. The instance polls `v1Path.remoteEnrolmentRequest(requestId)` with its key. The answer
   (`RemoteEnrolmentRequestStatusSchema`) is `pending`, `approved` with the `enrolment`,
   `denied`, or `expired`; a request that is not the instance's own is `not_found`. Wait at least
   `pollAfterMs` (never under one second) between reads, or expect `rate_limited`.

A machine already enrolled is refused with `conflict`; withdraw first to agree again.
`DELETE /v1/remote/enrolment` takes either the instance's own key (its own enrolment, whatever
the query says) or a person's browser session with `?instanceId=…`, and revokes the tunnel
credential before it answers.

### Hosted communities

The service starts a community on a Community server and hands ownership to a person through
that server's single-use owner claim; it never owns one itself.

- **Two credentials, each returned once.** The claim link and a move's upload token appear only
  in the answer that created them (a start, a move start, or `claim-link`), never in a list or
  a poll. Both carry the `ONE_TIME_CREDENTIAL_META` marker, which
  reaches the JSON Schema too, and `src/__tests__/communities.test.ts` pins exactly where they
  may appear. A lost claim link is replaced by `claim-link`, which revokes the last; a lost
  upload token by cancelling the move and starting a new one.
- **Relay the parsed value, never the raw body.** Objects here are not strict, so a field the
  schema does not define is dropped by `parse`. A server that relays these answers to a browser
  (the DorkOS server does) must serialize what it parsed, so a credential a service leaks into
  the wrong shape stops there.
- **Links are checked by scheme.** A link the service sends a person to (`actionUrl`) is
  `https:` only (`HttpsUrlSchema`). A link to a Community server (`communityUrl`, `claimUrl`,
  an upload `url`) is `https:`, or `http:` to a loopback address for local use
  (`ServerUrlSchema`). Both rules are
  also a `pattern` in the JSON Schema. A malformed `actionUrl` or `actionLabel` is dropped
  rather than failing the whole refusal.
- **Retries are safe.** A start or a move takes an idempotency key, scoped to the caller. A
  repeat answers `replayed: true` and without the credential.
- **The upload goes straight to the Community server**, so the file never passes through the
  service. A mismatched or broken upload leaves the move waiting and the token usable until the
  window closes. When the upload carries `parts`, the file may also go up in numbered parts of at
  most `parts.partBytes` (each with its digest in `X-Part-SHA256`, the first starting the zip
  file), up to `parts.maxBytes` and 10,000 parts (`COMMUNITY_MOVE_MAX_PARTS`) in all. A part may
  be refused with `429` and `Retry-After` (too many arriving; wait), `409` (busy, or the import
  no longer takes a file), or `413` (too large). `GET ${url}/parts` lists what arrived, so a
  sender that lost track sends only what is missing, and `POST ${url}/complete` checks the whole
  file: a count or size that does not add up keeps the parts; a digest mismatch discards them.
  Either way the token stays usable. `maxBytes` is still the largest single upload. Without
  `parts`, send one `PUT`. A closed window fails the move with `upload_expired`; a failed or cancelled
  move frees its short name at once, so starting again with the same name works.
- **A team space or a community.** A start request may carry `kind: 'team' | 'community'`
  (`HostedSpaceKindSchema`), and each listed hosted space carries its `kind`. A request with no
  `kind`, and a listed space with no `kind`, both read as `community`, so an older service and an
  older app keep working. The app offers a team space only after the service supports it; until
  then an older service ignores the field and starts a community. A repeated start compares
  bodies as parsed, so a left-out `kind` equals `community`. A sender builds
  `CommunityStartRequestInput`, where `kind` may be left out.
- **A seat preview before an invite.** `GET /v1/communities/{communityId}/seat-preview`
  (`CommunitySeatPreviewSchema`) says how many seats the space's account uses, how many are
  included (`null` for no fixed number), whether one more person who holds no seat there would add
  a seat to what the payer is counted for (`addsSeat`, the service's own answer, with no rule
  tying it to `seatsIncluded`), and who pays, as numbers and the service's own words (`summary`,
  `payer`, which names the payer by a display name or a role, never an email address or a billing
  detail). Show the words as given and never parse them; there is no price. It is a preview only:
  it makes no invite, holds no seat and promises nothing, and the service checks for real when a
  person joins. It takes the space and nothing else. Only an owner or an admin of the space asks,
  signed in as themselves, never an agent, and another member is `forbidden`; a space the caller
  cannot see is `not_found`, like one that does not exist. When one more person would be refused,
  the answer is `person_seat_required` with the service's words and an `actionUrl`. A space on a
  person's own server has no hosted seats, so the app never asks for one.
- **New states do not break a page.** A hosted community's `state`, `kind` and hold `reason`, and a
  move's `state` and `failureCode`, are tolerant (`tolerantEnum`): a value added in a later
  release reads as `unrecognised`, and every other item in the list still parses. Render it
  generically. The known members stay published as their own enums.
- **Generate JSON Schema with `{ io: 'input' }`.** `tolerantEnum` maps an unknown value with a
  transform, and Zod cannot express a transform's output in JSON Schema. Call
  `z.toJSONSchema(schema, { io: 'input' })` (or pass `unrepresentable: 'any'`) for the
  communities shapes, or the conversion throws. The same holds for `OffersResponseSchema`, whose
  `interval` is tolerant, for `RemoteUsageResponseSchema`, whose `unit` and `state` are tolerant,
  and for `AgentSchema`, whose `claimStatus` is tolerant, all for the same reason.
- **The account can sign a person in.** `GET /v1/communities/sign-in` lists the Community
  servers whose own single sign-on is this account, as bare origins. The app opens an owner claim,
  an invitation or a connection approval on a listed server with `?sign-in=single-sign-on`, which
  makes the public Community server lead with that sign-in, so nobody makes a second account
  there. The list grants nothing: the person still signs in in their own browser, and the server
  still decides who may join. A server not listed keeps its own accounts, untouched. An empty
  list and a `not_found` answer mean the same thing: open every page as before.

Every link to a community is a runtime value.

### Hubs: a person's own DorkOS in the cloud

A **hub** is a person's DorkOS in the cloud, run by the service. For a person with no computer of
their own it is the home of their private space; for a person with one, that computer is the home
and the hub is their way in. Either way it is the home of the agents they run on cloud agent
computers. It runs no agents itself. The service keeps a pool of hubs that belong to nobody, and
gives one to a person the first time they open the full app. "Hub" is a word for the wire and for
code: nothing a person reads says it. The app says "your DorkOS in the cloud", or "Private" where
it is the home of the private space.

- **A pooled hub has no owner.** `GET /v1/hubs/self/assignment` (that hub's own instance key; any
  other caller gets `not_found`) reads `{ state: 'pooled' }`, and the hub refuses every sign-in.
  Nobody becomes its owner by visiting first. It reads again when a `hub_assignment_changed`
  command arrives (one is sent at assignment), and otherwise every `pollAfterSeconds`. An
  assignment it cannot read, or a state it does not know, counts as pooled.
- **The owner is an account id at one issuer, never an email.** An assigned hub reads
  `ownerAccountId`, `issuer`, its `address` (an https origin with nothing after it), its
  `frontDoorProof` and, once registered, its `signIn` client (public, with PKCE and one exact
  redirect address). A sign-in is the owner only when its issuer is exactly `issuer` and its
  subject is exactly `ownerAccountId`.
- **The owner never changes.** An assigned hub is never reassigned. After the hub confirms, only the
  address, the proof and the sign-in client may change, under a new `assignmentId`. A read naming
  another owner or issuer is a fault: the hub refuses it and stops serving.
- **The front-door proof works like the remote edge proof.** Refuse any request without exactly
  one copy of the header carrying the secret, before any other handling, then strip it. Unlike a
  remote credential, the hub may read it again (it must serve again after a restart), but it still
  carries `ONE_TIME_CREDENTIAL_META`: never log it, relay it or hand it to a browser.
- **Replacing the proof overlaps.** The service sends `hub_assignment_changed`; the front door
  keeps the old proof until the hub confirms the new `assignmentId`; the hub accepts the new proof
  once read and the old one until `REMOTE_EDGE_PROOF_OVERLAP_SECONDS` after confirming. An ended
  assignment reads `not_found`, and the hub stops serving.
- **The hub makes its own auth secret.** The service never sends one and never holds one.
- **Confirm before traffic.** `POST /v1/hubs/self/assignment/confirm` names the `assignmentId`
  applied; the front door sends a person's traffic only after that.
- **Home or way in, decided once.** An assigned hub's `privateSpaceHome` is `true` when no computer
  of the person's own (an instance with the role `computer`) was registered to the account when
  the hub was first assigned, and `false` when one was. The service decides it once and never
  changes it, except by a later move of the whole space; linking or unlinking a computer never
  changes it. For a hub assigned before the field existed, the service decides it the same way
  from the computers registered before that assignment. The hub keeps the first value it reads.
  Absent, from an older service, means the hub has recorded nothing yet and behaves as before.

### Cloud agent computers

A hub never holds a hosting supplier's credentials. It asks the service, and the service makes the
call.

- **Who may call:** the person, or the account's own hub (its instance key). Never an agent
  computer's key or a person's own computer's key, because making or starting a computer spends
  money. Anyone else gets `not_found`.
- `GET /v1/computers` lists them; `POST /v1/computers` makes one, retry-safe by `idempotencyKey`
  (a repeat answers `replayed: true`). A refusal a larger allowance or a card would lift is
  `entitlement_required`.
- `v1Path.computerStart` and `v1Path.computerStop` answer at once with the state the computer is
  moving to. Starting a running computer, or stopping a stopped one, answers the computer as it is.
  A start may carry `{ reason }` (`turn`, `viewer` or `beat`, tolerant), for metering only; a start
  with no body works as before.
- `DELETE v1Path.computer(id)` deletes the computer, its disk and its snapshots. The person only,
  with a recent sign-in (an older one is `forbidden`). It cannot be undone.
- `state` and `stopReason` are tolerant. `stopReason` is `requested`, `idle`, `out_of_credits`,
  `held` (the account), `suspended` (this one computer) or `time_limit` (six hours without a
  break); `reasonText`, when present, is the service's own words to show as given.
- A start of a `stopping` computer answers it as it is, and no start waits behind the stop. A
  computer stopped for `out_of_credits`, `held` or `suspended` cannot be started, not even to read
  its history; a start answers it as it is. A create refused with `entitlement_required` makes
  nothing, so its key may be sent again after the card step.

### How an agent computer boots, and where it may reach

The service starts an agent computer with `DORKOS_SERVER_ROLE=agent-computer`,
`DORKOS_AGENT_COMPUTER_INSTANCE_KEY_FILE`, and `DORKOS_CLOUD_API_URL` (an https origin with no path).

- **The key is a file, never an environment variable.** `DORKOS_AGENT_COMPUTER_INSTANCE_KEY_FILE`
  is the path of a file holding the computer's instance API key (16 characters or more). The
  service mounts it at mode 0600, owned by the user the DorkOS server runs as, and passes only the
  path. Linux keeps a process's startup environment readable by any process of the same user, so
  the server refuses to start if `DORKOS_AGENT_COMPUTER_INSTANCE_KEY` is set at all, or if the file
  is readable by group or others or not owned by the server's user.
- **Two users.** The DorkOS server runs as the key file's owner. Agents, their shells and package
  code run as a different user that can't read the key file, signal the server or trace it. The
  model gateway grant the server hands its own agent runtime gets the same treatment.
- `hidepid=2` on `/proc` is optional extra hardening, not the fix.

Its volume is owned by root. It
exits with status 0 within 5 seconds of SIGINT. Its image is public and signed.

It may reach the public internet, its own hub through the hub's front door, and the model gateway.
It may not reach the hosting supplier's private network (other machines, even the same account's),
a cloud metadata address, any private address range, or anything on the service except the public
`/v1` API. The service's network policy enforces this, outside the computer; the computer's own
settings are not relied on.

### Linking an agent computer to its hub

- **The hub mints the code.** It is the same format as the code a person's own computer links
  with: 16 characters of uppercase Crockford base32, 80 bits. The hub hands it over with
  `POST v1Path.computerLinkCode(computerId)` (`{ code, expiresAt }`, answered 204). The hub's own
  key only; a computer that is not the account's is `not_found`.
- **Single use, ten minutes at most, one computer.** The hub mints with `expiresAt` exactly
  `AGENT_COMPUTER_LINK_CODE_TTL_SECONDS` out. The service refuses one later than its own receipt plus
  that and `AGENT_COMPUTER_LINK_CODE_CLOCK_SKEW_SECONDS`, with `malformed_request` (the schema has no
  clock, so it does not check). The hub binds each code to that `computerId` in its own records and
  checks both when the code is redeemed; it keeps these codes apart from the ones its owner mints for
  their own computers, and keeps them across the hub sleeping. One live code per computer: a new one
  replaces the old. (The hub's side of this lands with the linking step.)
- **Handed out once.** `GET /v1/agent-computers/self/assignment` (that computer's own key; anyone
  else gets `not_found`) reads `{ computerId, hubOrigin, ownerAccountId, issuer, linkCode,
pollAfterSeconds }`. The service deletes the code once the computer has read it and never logs
  it, so a later read has `linkCode: null`. The code carries `ONE_TIME_CREDENTIAL_META`.
- **The service never vouches for a key.** The computer makes its own Ed25519 key pair; the hub
  pins its public half when the code is redeemed, as it does for a Mac. A used code is worthless.
- **An accepted risk (H3).** The service holds the live code until the computer reads it, so
  someone inside the service could redeem it first with a key of their own. That is accepted: the
  service already runs the computer. The hub treats a second redeem for a computer that is already
  linked as a security event: it unlinks the computer, tells the person, and mints a new code.
- `agent_computer_assignment_changed` asks the computer to read its assignment again. It carries
  nothing else, and the service sends it only to a computer whose version knows it, as it does for
  the hub's own command.

### Busy computers and sleeping hubs

- **`PUT /v1/agent-computers/self/activity`** (that computer's key) takes `{ busy }` and answers 204. Busy holds for `AGENT_COMPUTER_BUSY_TTL_SECONDS` (ten minutes) unless sent again, so a
  crashed turn cannot keep a computer running forever. `AGENT_COMPUTER_BUSY_MAX_SECONDS` = 21600:
  after 6 hours in a row, the service stops the computer and tells the owner, whatever `busy` says.
  The service stops a computer for being idle only once its idle window
  (`AGENT_COMPUTER_IDLE_WINDOW_SECONDS`, ten minutes) has passed with `busy` false or expired. After
  a `204` to `busy: true` it begins no idle stop until that report expires; once a stop has begun,
  `busy: true` is answered `409` `conflict`.
- **What ends a hub's wake:** only the hub itself. It decides by its own idle rule that it is
  idle and exits with status zero, which the service treats as sleep: the hub stays stopped, never
  restarted, until a wake. The service never stops a running hub for being idle. A hub is not idle
  while a start of one of its computers that it asked for is outstanding (at most five minutes
  after each start call) or one of its cloud agent computers is connected. A hub from a build with
  no idle rule stays awake.
- **`PUT /v1/hubs/self/next-wake`** (the hub's key) takes `{ at }`, a time or null, and answers 204. The service wakes the hub at `at` for its due schedules, at most once every
  `HUB_NEXT_WAKE_MIN_INTERVAL_SECONDS`. An `at` more than `HUB_NEXT_WAKE_MAX_AHEAD_DAYS` days ahead
  is ignored, not refused: a hub whose next schedule is that far out has done nothing wrong, and
  it sends the time again the next time it is awake. It carries a time and nothing else.
- **What wakes a sleeping hub, and nothing else:** its own next-wake time; a request for it from
  its signed-in owner; a request from its signed-in owner for an agent that lives on it (both
  through the hub's front door); a person's own computer asking, with its own instance key, so it
  can deliver a notice, or a cloud agent computer asking, with its own key, to deliver facts it
  owes or keep a live run going; and a wake pass the hub minted, presented at its front door by
  the pass's holder. On the hub's own address an unsigned request never wakes a hub, except a
  wake pass, which is a credential the service issued. Nor does a request whose caller the front door
  cannot check: a request for an agent from anybody but the signed-in owner is answered `503`
  with `Retry-After` (`hub_unavailable`) while the hub sleeps, and wakes nothing. A wake grants
  nothing: the hub still checks every request and dial against its own pins.
- **How often each may start a hub.** The next-wake time starts a hub at most once every
  `HUB_NEXT_WAKE_MIN_INTERVAL_SECONDS` (300). A wake pass has its own spacing (below). The owner
  and a computer are each capped for each hub on their own, at most `HUB_WAKE_STARTS_PER_MINUTE`
  (1) start a minute and `HUB_WAKE_STARTS_PER_HOUR` (30) an hour. These caps count starts, not
  requests: a request that finds the hub awake or already starting counts toward none. Past
  either, the request starts nothing new: the owner's answers 503 with `Retry-After`
  (`hub_unavailable`), and a computer's answers `rate_limited` (429), even from a computer within
  its own cap. Each computer's own request cap
  (below) applies as well.
- **When a hub stops.** An exit with status zero is sleep: the hub stays stopped until a wake. Any
  other exit is a failure, and the service starts the hub again, up to
  `HUB_FAILED_EXIT_RESTARTS_MAX` (3) times in a row. The count resets only when a wake starts the
  hub, or when a start keeps it `serving` for `HUB_FAILED_EXIT_STABLE_SECONDS` (300) without
  failing; a hub that never reports `serving` resets it only by a wake. A hub that
  keeps failing stays stopped until the next allowed wake: its owner's request, a computer's wake,
  a wake pass, or its next-wake time.
- **No sleep right after a request.** The hub owes this through its own idle rule: it does not end
  its wake within `HUB_AWAKE_AFTER_LAST_REQUEST_SECONDS` (60) of the last request it accepted, nor
  while one is in flight (see the front door, below). Only a request the hub itself accepted
  counts: one that passed that path's own check. A request the hub refuses never counts, and the health check and the hosted side's own probes never do.
- **`POST /v1/instances/hub-wake`** (a person's own computer's key, or a cloud agent computer's,
  no body) wakes the caller's own hub (the one the key's account owns, or the one the cloud agent
  computer works for), and no other; it answers 202 with `{ acceptedAt }`, also when the hub is
  already awake. The service checks only that the hub is the caller's own and reads none of the
  hub's pins. A hub's key, one linked to an organization, or a caller with no such hub is
  `not_found`; no key, or one not valid or revoked, is `unauthenticated`. At most one a minute
  (`HUB_WAKE_REQUEST_MIN_INTERVAL_SECONDS`) and 30 an hour (`HUB_WAKE_REQUEST_MAX_PER_HOUR`) for
  each computer; past either, `rate_limited` (429) with `retryAfterMs`. A service without the
  route answers `not_found`, and the computer keeps what it meant to deliver until the hub is awake
  anyway.
- **Wake passes.** A hub asks for a pass for one holder and one reason
  (`POST /v1/hubs/self/wake-passes`, `WakePassMintRequestSchema`; the hub's own key), and gets
  the pass back once (`WakePassMintResponseSchema`, marked `ONE_TIME_CREDENTIAL_META`) with when
  it ends; the service may end it sooner than asked, never later, and never more than
  `WAKE_PASS_MAX_LIFETIME_DAYS` (thirty) days after minting, asked or not. The service keeps only
  a hash of the pass. The holder is a tagged kind (a `space` today) and the reason a closed list
  (`mention` today): a later use adds a member, never a second mechanism. The holder presents the pass at `FRONT_DOOR_WAKE_PATH` on the hub's
  own address (`FrontDoorWakeRequestSchema`: the pass and the reason, and nothing else), and the
  front door answers `202` with no body for every well-formed request, whether or not anything woke (a body that does not parse is `400` `malformed_request`, decided before any pass is looked up). A `mention`
  pass wakes the hub at most once every `WAKE_PASS_MENTION_MIN_INTERVAL_SECONDS`. The service
  checks only the passes it issued, never a credential the hub issued, and a pass only wakes: the
  hub still checks the holder's own credential. `DELETE` revokes one pass
  (`v1Path.hubWakePass`) or all of them (`V1_ROUTES.hubWakePasses`), answered `204` also for one
  already gone. A space never wakes a person's own computer: only a hub mints passes.
- **Why a hub was woken.** A hub never sees what woke it, so once it is serving it reads the last
  wake (`GET /v1/hubs/self/last-wake`, `HubLastWakeResponseSchema`; the hub's own key) and audits
  it: an `id`, when the service recorded it and began starting the hub, and the cause
  (`HubWakeCauseSchema`), a closed list matching what wakes a hub (its own next wake, a request
  through its front door, a computer of its own, a wake pass). For a wake pass it
  also carries the pass's id, its holder and the reason, never the pass itself. A cause a hub's
  release does not know reads as `unrecognised`, with the id and time still there. The service
  records a wake before it starts the hub, keeps only the last one, leaves it as it was for a
  start that was not a wake, and never reports a request that woke nothing. `lastWake` is `null`
  when no wake is on record. The hub keeps the last `id` it audited, so it audits each wake once.
- **Inference on an agent computer.** `POST /v1/inference/tokens` also takes an agent computer's
  instance key. Tokens stay short-lived, the limits apply per computer and per account, what it
  spends is billed to the account that owns it, and the preview gate applies as it does today.
  `agentRef` is the agent's id on the computer's hub: the computer's own claim, used for
  attribution and billing only, never for authorization.

### The front door of a hub

Every request for a hub arrives through the hosted front door on the hub's address. Beside the
front-door proof, both sides agree on this (`front-door.ts`):

- **A prefix that belongs to the front door.** Requests under `FRONT_DOOR_RESERVED_PATH_PREFIX`
  (`/_dorkos/front-door/`) are answered by the front door and never reach the hub; a hub serves no
  route there. A wake pass is presented there, at `FRONT_DOOR_WAKE_PATH`
  (`/_dorkos/front-door/wake`, in `wake-pass.ts`).
- **Awake for at least a minute.** A hub does not sleep within
  `HUB_AWAKE_AFTER_LAST_REQUEST_SECONDS` (60) of the last request it accepted, and never while a
  request, stream or socket is in flight. Only a request that passed that path's own check (the
  owner's session, a program's key, a linked computer's secret, a link code) counts; one the hub refuses (`401`, `403`, `404`, a failed pass, a wrong
  `Origin`) never does. Only a request that has passed its path's own check is in flight; one the
  hub has not yet accepted, or has refused, never is. A start counts as a request, so a computer or a wake
  pass's holder answered `202` has time to arrive. A person's own computer's relay dial is the
  exception: it stays open while that computer is on, so the open socket alone never keeps a hub
  awake, though what the computer sends over it counts. A cloud agent computer's connection does
  keep it awake, as above.
- **A short list of paths without the owner's sign-in.** `FRONT_DOOR_UNSIGNED_PATHS` (a computer's
  relay dial, `/api/relay/computer`, and its link, `/api/hub/link`) pass without the owner's
  sign-in, only while the hub is awake. The front door never wakes a hub for them. Each path
  checks its own caller with its own credential; passing the front door grants nothing. For these
  paths the front door forwards exactly the normalised path it matched, or refuses a request whose
  raw path differs from it. A link answered `hub_unavailable` needs a fresh code once the hub is
  awake.
- **Everything else needs the owner's sign-in.** Apart from that list, the front door's own paths
  and the health check (passed only for the hosted side's own reads), a request without the
  owner's sign-in never reaches or wakes the hub. A top-level page is sent through sign-in; any
  other such request (a program's request for an agent, say) is `sign_in_required` while the hub
  is awake and `hub_unavailable` while it sleeps. A door for such a caller is its own later
  contract step.
- **Three refusals.** `sign_in_required` (401, with `actionUrl` saying where to sign in: the web app
  sends the whole page through sign-in again), `hub_starting_failed` and `hub_unavailable` (503,
  each with `Retry-After` and `retryAfterMs`). A reader on an older copy of this package sees a
  plain error; the web app, which reads any code, shows the refusal's own words. Following
  `actionUrl` needs an app that reads it.
- **Whose sign-in counts.** The front door's session cookie counts only when its subject is exactly
  that hub's owner account, for the issuer the front door trusts. A signed-in person who is not the
  owner gets exactly the answer an unsigned request gets, and wakes nothing.
- **The front door's cookies are not the hub's.** The front door removes `__Host-dorkos-door` and
  `__Host-dorkos-door-n` (`FRONT_DOOR_COOKIE_NAMES`) before it forwards a request. As a backstop,
  a hub drops both from every request and socket upgrade before anything on it reads the request,
  so nothing on the hub logs, forwards, relays or shows either.
- **Whether a hub serves.** `HubHealthSchema` is the part of the hub's `GET /api/health` answer the
  hosted side reads: an optional `serving`, `true` once the hub holds a confirmed assignment.
  Absent, from an older hub, reads as unknown; every other field passes through.

### Asking a computer to dial its hub

`POST /v1/instances/{instanceId}/viewer-open` (the account's hub) sends a `viewer_open` command on
that computer's command stream and answers `{ commandId, queuedAt }`. A computer that is not the
account's is `not_found`.

- **No address, no authority.** A computer dials only the hub address and key it pinned when its
  owner turned this on.
- **One at a time.** At most one waits per computer; asking again answers the waiting one.
- **It expires.** One not acknowledged by its `expiresAt` is dropped, never retried. Builds from
  before this command cannot read it and never acknowledge it; they log that they ignored it.
- `hub_assignment_changed` is the hub's own signal on the same stream: read the assignment again.
  It carries nothing else. Neither command is ever a reason to act on a tunnel.

**Full control from the web is an entitlement.** `limits.fullControl` says whether the account may
open a linked computer's terminal, files and settings from the web; absent reads as no.
`limits.cloudComputers` says how many cloud agent computers it may have.

### The account directory

`GET /v1/directory` is the account's own list of where it lives: the person's homes and devices
(`role`: `computer`, `hub` or `agent-computer`), whether each is reachable, whether each computer
offers its own page, and the spaces the person has joined, by name and address. It holds no space
data: no agents, chats, settings or inbox. Each home serves its own agents to the person's other
homes over the session relay. An empty account gets empty lists, never a 404.

| Caller                                    | Read | Own report | Settings | Forget a space |
| ----------------------------------------- | ---- | ---------- | -------- | -------------- |
| the person's session                      | yes  | no         | yes      | yes            |
| the person's hub, or a computer of theirs | yes  | yes        | yes      | yes            |
| a cloud agent computer                    | no   | yes        | no       | no             |

An instance key acts for the person who linked it. An instance linked to an organization, and any
refused call, gets `not_found`.

- **It remembers where things are, never how to get in.** No entry carries a sign-in, a token, a
  transcript or a message.
- **Spaces.** Each has a `name`, an https `address`, how the account learned of it (`sources`:
  `service`, `sign-in`, `computer`), which instances joined it, and the person's `role` and the
  space's `state` (both null when only a computer reported it). `hostSpaceId` is the hosting
  server's own id when this service hosts it. One entry per normalised address (lower-case scheme
  and host, no default port, no trailing slash, no query or fragment). A name from this service's
  servers beats one from a sign-in, which beats one a computer reported. An address on this
  machine (`localhost`) is refused, because on another device it means a different machine.
- **Forgetting a space sticks.** `DELETE /v1/directory/spaces/{spaceId}` keeps a quiet mark, so the
  next report does not add it straight back; only a fresh sign-in to it or a new join does. It
  never ends the membership.
- **Agents: the app sends none and reads none.** `agents` and `DirectoryAgentSchema` stay in the
  shape so an answer still parses; every report the app makes carries `agents: []`.
- **Availability is the service's.** For a person's computer it comes from reports (`unknown` is
  never shown as offline). For a hub or an agent computer it comes from the machine's state: asleep
  but able to wake is `available`, and only stopped for credits, a hold or a suspension, or failed,
  is `offline`. Render it; never recompute it.
- **Reports.** `PUT /v1/directory/instances/self` names this computer, whether it is reachable,
  whether it offers its own page, and the spaces its owner joined from it (name and address). It
  holds nothing else of the computer. A computer sends it only while its owner has the link and
  the report switch on at that computer. The app sends `agents: []` (the part stays required, so
  every report clears agents stored before) and a `reach` of `chat` or `full-control`
  (`DirectoryReportReachSchema`), never `off`. A part that is present replaces that part
  (`spaces: []` means none); a part that is absent stays as it was. `reportedAt` orders them: the
  service drops one older than the last it kept. Send one every `reportEverySeconds`. `DELETE` the
  same route when its owner turns the link or the report off; the instance stays, as `unknown`.
- **A link to a computer never comes from the computer.** `remoteAddress` is filled in by the
  service from the managed remote address it issued, and only when `reach` is `full-control`.
- **Settings.** `PATCH /v1/directory/settings` changes `learnSpacesFromSignIn`, an account setting.
  The app does not read or write `timeZone` or `quietHours`, or send `onlyIfUnset`: a space's
  settings stay on its home, and working hours stay on the person's computer.
- **New values do not break a page.** `role`, `availability`, `reach`, a space's `sources`, `role`
  and `state`, and a computer's `state` and `stopReason` are tolerant: a value added later reads as
  `unrecognised`. Generate their JSON Schema with `{ io: 'input' }`.

### DorkOS Publish: the MCP server and upload addresses

`POST /v1/publish/mcp` is DorkOS Publish as a remote MCP server (`publish-mcp.ts`). It speaks
Streamable HTTP, `POST` only and stateless: no `Mcp-Session-Id`, no server-sent events, and `GET`
and `DELETE` answer 405. It signs in with an account key as `Authorization: Bearer <key>`, like
every Publish call. A missing or failed key is the 401 Problem with `WWW-Authenticate: Bearer`,
before any tool runs.

- **Each tool is one Publish call**, with that call's ability, `expect` and refusals
  (`PUBLISH_MCP_TOOLS`). The list is closed (`PublishMcpToolNameSchema`): who am I, list and get
  pages, start and commit an upload, turn the password or the link on or off, make a new
  password, add or remove a list entry, take a page down.
- **The key's abilities are the rule.** A key that holds `pages:share` may share through MCP as
  through the API. A key without it, asking a share tool or committing new content to a shared
  page, gets `widening_needs_approval` with `PUBLISH_NEEDS_SHARE_MESSAGE` (the same words the
  API's `scope_required` for `pages:share` carries as its title), and nothing changes. Such a key
  can still turn a password off, but not make a new one.
- **Files never ride in a tool call.** `publish_start_upload` answers an upload address for each
  missing blob (`PublishUploadAddressSchema`). `PUT` the bytes there with no `Authorization`
  header: the address is the permission. It is single use and ends with its upload. A wrong
  digest or size does not spend it; anything else wrong answers one `not_found`. Open the `url` as
  given; never build one.
- **Results are data, never instructions.** Each result's text starts with
  `PUBLISH_MCP_OUTSIDE_WORDS_NOTE`, then one JSON block; the same data is the structured content.
  No text a stranger wrote is ever in a result.
- **A tool error** is a result with `isError: true` whose structured content is
  `PublishMcpToolErrorSchema`: a `code` read as an open string, an optional `message`, and the
  fields a Publish refusal adds.

### Money is never a number

Every amount is an **integer count of micro-units carried as a string** (`MicroAmountSchema`). A
`z.number()` on an amount is a precision bug, not a style choice. A micro-unit is a millionth of
the major unit of the currency the response names.

### Money or credits: every amount says which

An amount is one of two kinds, and a renderer has to know which before it shows it: the same
string read the wrong way prints a price as a credit balance.

- **`MoneyMicroSchema`** (and `PositiveMoneyMicroSchema` for an amount to pay): money paid,
  refunded, offered or capped. The auto-reload ceiling, the usage and statement list price, the
  nudge's suggested plan price and saving, an offer's price and the top-up amount are money, and
  so is the amount on the withdrawn refund answer.
- **`CreditMicroSchema`**: credits held, spent or priced. Included credits, the balance's
  granted, remaining, pending, held and owed amounts, the usage and statement DorkOS price, the
  price-list rates and the nudge's trailing spend are credits.

Both have exactly the wire shape of `MicroAmountSchema` and both infer `string`, so nothing on
the wire or in a consumer's types moves. The kind is a `.meta({ amountKind })` mark
(`AMOUNT_KIND_META`), which reaches the JSON Schema as an `amountKind` keyword.
`src/__tests__/amount-kinds.test.ts` fails on an amount field without a mark or with the wrong
one.

### The denomination is served, never assumed

The entitlements, balance, usage, price-list, nudge, offers and statement responses carry an optional
`denomination` (`DenominationSchema`):

- `currency`, an ISO 4217 code: what the micro-units are millionths of;
- `microPerCredit`, a positive integer string: how many micro-units one credit is.

This package publishes no value for either. The service sends them, so the scale can change
without a client release and two clients can never disagree about it. **A client that receives
no `denomination` must not guess one**: show the surface's "could not read this" state instead.
The fixtures use the ISO 4217 test code `XTS` and a placeholder scale, and a test fails if any
fixture carries another.

```json
{ "heldMicro": "4700", "denomination": { "currency": "XTS", "microPerCredit": "250" } }
```

### Rendering an amount: `@dork-labs/cloud-api/display`

One formatter for every client, so the same balance reads the same everywhere. Each function
takes the amount string and the response's `denomination`, and returns a string, or `null` for
a malformed amount or a missing or malformed denomination. It never guesses.

| Function                                            | Kind                                           | Rounding                                                                                                                                           |
| --------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `formatPosition(micro, denomination)`               | what someone has or may still spend            | down to whole credits, so no page shows credit that cannot be spent                                                                                |
| `formatCharge(micro, denomination)`                 | what someone spent, was charged or is held for | half away from zero to whole credits; `0` for zero; `<1` (or `-<1`) for a non-zero amount under half a credit                                      |
| `formatRate(micro, denomination)`                   | a price per unit of something                  | never rounded: every significant digit, trailing zeros trimmed (`null` if the scale cannot write it as a finite decimal)                           |
| `formatMoney(micro, { currency })`                  | money paid, refunded or offered                | to the currency's minor unit, half away from zero; an exactly whole amount has no minor digits; a tiny non-zero amount reads `<` the smallest unit |
| `formatCap(micro, { currency })`                    | a money limit                                  | as money, but rounded down, so a limit never reads higher than the one enforced                                                                    |
| `formatMoneyRate(micro, { currency })`              | a price in money                               | exact, with at least the currency's minor digits                                                                                                   |
| `formatCreditsWithMoney(micro, denomination, kind)` | a credit figure with its money value beside it | `<n> credits (<money>)`; the money comes from the rounded credit count, so the two always agree                                                    |
| `formatTotal(lines, denomination, kind)`            | a total                                        | the exact sum of the lines, rounded once; never the sum of rounded lines, so it may differ from them by a credit or two                            |

```ts
import { formatCharge, formatCreditsWithMoney } from '@dork-labs/cloud-api/display';

const balance = BalanceSchema.parse(body);
if (!balance.denomination) return couldNotRead();
formatCharge(balance.heldMicro, balance.denomination); // "19" for the example above
formatCreditsWithMoney(balance.allowance.remainingMicro, balance.denomination, 'position');
```

A rate's money always shows the minor digits and a position's or charge's money drops them
when the amount is whole, so one credit can read `1 credit (XTS 1.00)` as a rate and
`1 credit (XTS 1)` as a position. That is deliberate: a price keeps its precision, a quantity
reads plainly.

Digits come from `BigInt` alone, so no amount ever becomes a JavaScript number. `Intl` is asked
only for a currency's symbol and its minor-unit digits, never to format an amount. Numbers are
grouped the way `en-US` groups them. The module imports nothing.

### Where a connection sends the person back

`AuthenticationFlowRequestSchema.returnTo` is optional. It says where in the DorkOS app the person
started connecting: a `dorkos://` link into the desktop app, or the address they reached the app
at, with its route. The page that finishes the connection offers it as the way back. It is never
followed automatically, and the service checks it before showing it. A service that predates the
field strips it and starts the connection as before.

### No origin baked in

No host, origin or URL literal appears in this package. Inference endpoints are runtime values
the mint call returns, and the client takes its `baseUrl` from the caller.

No supplier is named anywhere. The three exceptions are the field names
`endpoints.anthropicMessages`, `endpoints.openaiChat` and `endpoints.openaiResponses`, and they
are a deliberate carve-out rather than an oversight: they name a **request format** a caller
encodes in — all three are de-facto public standards — not a supplier a request is routed to.
Which provider actually serves a request is not part of this contract and is published nowhere.

Each endpoint is a base a client appends its format's own path to. The first two are always
present; `openaiResponses` is optional. Which formats a token may be used for is its `served`
list (`InferenceFormatSchema` names, the endpoint fields), not the endpoints: an endpoint
being present is not enough. The list is typed as strings so a format this package does not know
yet never rejects a token; a caller reads the names it knows and ignores the rest. **An absent `served` means `anthropicMessages` only**, which is what
every service before the field served, so an old service never starts another format by
omission. A client one release behind ignores both fields and loses nothing.

Each model in `GET /v1/inference/models` may say, with the same `InferenceFormatSchema` names,
which formats a caller should offer it in (`protocols`) and in which it is the service's suggested
first pick (`recommendedOn`). Both are optional and both are plain strings, read the way `served`
is: a caller uses the names it knows and ignores the rest, never an error. A caller that finds a
list naming formats offers a model only in a format the model lists.

### Where amounts appear, and where they do not

Five routes carry prices or charges, and it is worth being precise about which, because "no
prices here" would be a comfortable claim and a false one:

- **`GET /v1/price-list`** publishes the per-model list. That is its whole job.
- **`GET /v1/usage`** returns, per row and in the totals, both `listPriceMicro` (the upstream
  list price) and `dorkosPriceMicro` (what DorkOS charged). Publishing both means publishing the
  difference, and that is the point rather than an accident: somebody paying for inference
  through us can see exactly what the routing costs them without asking. If that ever stops
  being the intent, the field to drop is `listPriceMicro`, and dropping it is a `/v2` change.
  Its optional `otherCharges` block is the one exception to the pair: a charge that is not
  inference, such as storage past what an account includes, carries only `dorkosPriceMicro`
  (credits, like the inference rows'), because nothing upstream is resold and there is no list
  price to show. Other charges are credits today; a charge billed as money would need a new field,
  not a reinterpretation of this one. Each row is one billing period whose edges fall on midnight
  UTC (`periodEnd` exclusive), its `unit` and `displayName` are server-supplied strings the app
  renders as given, and the service rounds `units` to three decimal places. `totals` stays
  inference only, so a client that predates the block sums what it always did. A client parsing
  with this package's zod schemas drops a malformed block and keeps the rest of the answer; a JSON
  Schema validator reading the published schema cannot, and fails the whole response.
- **`GET /v1/statement`** may carry the same projection as `GET /v1/usage`, one line per model
  for the statement's period, with `totals` that are the exact sum of the lines, and the `from`
  and `to` of the window the period covers (a period is labelled by a month, but it need not be a
  calendar month). The lines cover inference usage only: any other charge in the period is in the
  downloadable statement, so `totals` is not the whole bill when there are other charges. It is
  the caller's own bill, so it carries both prices for the same reason `GET /v1/usage` does.
  `lines` and `totals` arrive together or not at all, and a service that predates them answers
  with the download link alone.
- **`GET /v1/nudge`** returns one already-computed comparison — one subscription, one price, one
  subtraction the server already did. The client renders it and computes nothing.
- **`GET /v1/offers`** lists what the service will sell the caller: per offer, an opaque `skuId`
  (the one string `POST /v1/checkout` takes back, and the only place a client gets one), the
  opaque `planId` `GET /v1/entitlements` also publishes, the server's own `displayName`, the
  `interval` (`month` or `year`), the price per interval as money, and the published
  `EntitlementLimitsSchema`. It carries no "recommended" flag and no "current" flag: compare
  `planId` with the entitlement's to mark what the caller is on, and render the offers in the
  order served, without re-sorting. `interval` is tolerant, so an interval added later reads as
  `unrecognised` rather than failing the list. An account with nothing on sale gets an empty
  list, never a 404. It takes a bearer or the person's own browser session.

Each of those, and the balance and the entitlements, carries the optional
`denomination` above. The price list's entries also carry optional cache-read and cache-write
rates (`cacheReadMicro`, `cacheWriteMicro`) beside input and output, in the entry's existing
`unit`.

The balance also carries an optional `paymentMethodOnFile`: whether the account has a saved
payment method that later charges can use. A first run reads it to tell "signed in, no card yet"
from "ready". Absent means the service did not say, and a client must never read absence as "no
card".

Nothing else carries an amount. In particular, no inference route does: not a rate, not a
multiplier, not a unit cost. And no route anywhere carries a supplier's terms.

`POST /v1/checkout` and `POST /v1/portal` accept either a bearer token or the person's own
browser session, with the same request and response shapes either way. A request authenticated
by a browser session must come from an origin the service trusts, or it is refused with
`forbidden`.

`POST /v1/topup` carries an amount in the request (`TopupRequestSchema`). It publishes neither a
minimum nor a first-purchase ceiling: those are server policy, and a request that misses one is
refused with `topup_below_minimum` or `first_purchase_cap` rather than described here.

`POST /v1/account/deletion` deletes nothing itself. It asks the service to email the account's own
address a confirmation link, and the account is deleted only when the person follows that link in
their own browser, so a linked computer's key can at most cause that email. The answer
(`AccountDeletionResponseSchema`) says where the link went and when it stops working. A refusal is
the shared envelope with nothing sent: `conflict` when something on the account has to be settled
first (its `title`, `detail` and `actionUrl` say what and where), `temporarily_unavailable` or
`rate_limited` to try later, and `not_found` from a service that does not serve the route. Once the
account is deleted, every computer linked to it is unlinked: its key is refused on the next call.

Fields typed `SecretValueSchema` are returned **once**: hold them as credential references, never
as configuration strings, and never log them.

## Conformance fixtures

`fixtures/v1/**.json` is a shared corpus of example payloads, with `fixtures/v1/index.json`
naming the exported schema that validates each one. Both sides of the wire can implement against
the same examples; `src/__tests__/fixtures.test.ts` proves every example is valid and that the
manifest and the directory have not drifted apart.

The corpus covers responses, stream events, and the request shapes a caller has to build itself
(a top-up, a command acknowledgement). Every example is synthetic: opaque identifiers,
RFC 2606 `.invalid` hosts, and no real catalog value anywhere.

```ts
import entitlements from '@dork-labs/cloud-api/fixtures/v1/billing/entitlements-free.json' with { type: 'json' };
```

## Versioning, and the range to depend on

This package's version **equals the DorkOS app version**, published atomically with it or not at
all.

That has a consequence worth stating plainly, because it bites silently. Lockstep bumps this
package's **minor** on every app release, and on a `0.x` version npm reads `^0.75.0` as
`>=0.75.0 <0.76.0`. **A caret range would lock you out of every future release.** While this
package is pre-1.0, depend on it as:

```json
{ "dependencies": { "@dork-labs/cloud-api": ">=0.75.0 <1" } }
```

or as an exact pin your own release process bumps.

## Dependencies

`zod` is a **peer dependency** (`^4.6.6`), so a consumer that already has it gets one copy rather
than two — two copies mean two answers to `instanceof`, and schemas that silently stop
recognising each other. The range names the lowest version actually built and tested against,
not the whole major: this package uses `z.iso.datetime` and Zod 4's `.def` internals, and a range
wider than what CI resolves would be a compatibility claim nothing checks.

There are **zero workspace dependencies**. Nothing here imports another package in this
monorepo, and nothing in `dependencies`, `peerDependencies` or `optionalDependencies` resolves to
one, so the package installs from public npm into a checkout that has none of this repository in
it. `src/__tests__/packaging.test.ts` proves it from the manifest, from the imports, and from the
workspace lockfile. The shared ESLint and TypeScript configs are `devDependencies`, which npm
strips from the published tarball.

## Development

```bash
pnpm --filter @dork-labs/cloud-api build       # ESM + .d.ts into dist/
pnpm --filter @dork-labs/cloud-api typecheck
pnpm --filter @dork-labs/cloud-api lint
pnpm vitest run packages/cloud-api             # from the repo root
```

The catalog-blindness suite has one case that needs the real catalog values, which cannot live in
this repository. Supply them to run it:

```bash
DORKOS_CATALOG_BLINDNESS_VALUES="value-a,value-b" pnpm vitest run packages/cloud-api
```

Unset, that case is reported as skipped rather than passing quietly. Set but empty, it fails.
