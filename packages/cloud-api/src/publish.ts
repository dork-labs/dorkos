import { z } from 'zod';

import {
  CursorSchema,
  HttpsUrlSchema,
  IdSchema,
  ONE_TIME_CREDENTIAL_META,
  SecretValueSchema,
  TimestampSchema,
  tolerantEnum,
  UNRECOGNISED,
} from './primitives.js';
import { PUBLISH_PATH_MAX_CHARS } from './publish-files.js';

export * from './publish-files.js';

/**
 * DorkOS Publish: the hosted service that keeps a person's published pages and
 * serves each one at a link of its own.
 *
 * A caller is a program holding an **account key**, sent as
 * `Authorization: Bearer <key>`. Every call is under `/v1/publish`.
 *
 * **Keys.** A key that was sent and does not work answers `invalid_token`,
 * with the same status and the same bytes, whether it is wrong, ended, or the
 * key of a switched-off account. A request with no key answers
 * `unauthenticated`. Keys do not expire, so this API never answers
 * `expired_token`.
 *
 * **Abilities.** What a key may do is fixed when the key is made
 * ({@link PublishAbilitySchema}):
 *
 * - `pages:read`: list and get pages, download a version, read the open log
 *   and a widening request's state.
 * - `pages:publish`: publish a new page and update one.
 * - `pages:share`: anything that lets someone new open a page, or shows them
 *   new content: turning a way in on, adding a list entry, a new password,
 *   and an update, pin or unpin that changes what is shown while a way beyond
 *   the owner is in force.
 * - `pages:narrow`: turning a way in off, removing a list entry, taking a page
 *   down.
 *
 * A key's abilities are the whole rule, however it is reached: the same key
 * may do the same things through the API and through the MCP server
 * (`publish-mcp.ts`). Keys of the kinds allowed to share may hold all four
 * abilities, including a key a person makes for an agent; a key the service
 * makes for its own operators never holds `pages:share`.
 *
 * A call outside a key's abilities answers `403` `scope_required`, whose
 * `missingAbility` names the one ability it lacked and nothing about the page.
 * When that ability is `pages:share`, its title is
 * {@link PUBLISH_NEEDS_SHARE_MESSAGE}.
 *
 * **Publishing is by content address, in three steps.** The caller sends the
 * file list ({@link PublishUploadRequestSchema}) and is told which blobs the
 * service lacks; it uploads each missing blob, which the service hashes as it
 * writes and refuses on a mismatch; it commits with the digest of the whole
 * list it expects ({@link PublishCommitRequestSchema}). An upload lives an
 * hour; past that it answers `not_found`, the same bytes as an unknown upload.
 *
 * **Ways in.** The owner can always open their page. Three more ways may be on
 * ({@link PublishWaysInSchema}): the list of addresses and domains, a
 * password, and the link itself, which lets anyone with it in. A new page has
 * every way off. While `link` is on, the list is kept and ignored, and turning
 * `link` on clears the password.
 *
 * **Stale views are refused.** Every call that changes a page carries
 * `expect` ({@link PublishPageExpectSchema}), the page as the caller last saw
 * it. When the page has moved since, the call answers `412` `page_changed`
 * and changes nothing.
 *
 * **Widening from a key without share** goes through a person
 * ({@link PublishWideningRequestSchema}). The request is the exact call it
 * stands for, and only a person signed in to their hosted account, in a
 * browser, may approve it. A key without share can still get an update shown:
 * it pins the version now shown, commits the new version, then asks to pin the
 * new one through a widening request.
 *
 * **No answer echoes a secret.** No error answer carries a link, a link key, a
 * token or a password. A password appears only in the one answer that made it.
 * Every answer that carries a link or a password is sent with
 * `Cache-Control: no-store`.
 *
 * **Who learns a page's identity.** A caller with the same answers whether a
 * page is its own, another account's, or missing, and whether or not it holds
 * the ability: a refusal is the same bytes in each case, so a service may check
 * the ability before or after it looks the page up.
 *
 * This file names no host. A page's link is opaque and given by the service.
 */

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** A page's permanent identifier. */
export const PublishPageIdSchema = IdSchema.describe('A published page`s permanent identifier.');

/** One upload's identifier, from step one. */
export const PublishUploadIdSchema = IdSchema.describe('One upload`s identifier, from step one.');

/** One widening request's identifier. */
export const PublishWideningRequestIdSchema = IdSchema.describe(
  'One widening request`s identifier.'
);

/** The sha256 of some bytes, as sixty-four lowercase hex characters. */
export const Sha256Schema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, 'must be 64 lowercase hex characters')
  .describe('The sha256 of some bytes, as 64 lowercase hex characters.');

/**
 * The random name that gives a page an origin of its own: twenty-six lowercase base-32
 * characters. It is one label, never holding a dot, so a page's origin is
 * exactly one label deep under the content host and no link key can name
 * another page's origin or the host itself.
 */
export const PublishLinkKeySchema = z
  .string()
  .regex(/^[a-z2-7]{26}$/, 'must be 26 lowercase base32 characters')
  .describe(
    'The random name that gives a page its own origin: 26 lowercase base32 characters, one label, never a dot.'
  );

/** What a key may do. A closed list: a later ability is a new member. */
export const PublishAbilitySchema = z
  .enum(['pages:read', 'pages:publish', 'pages:share', 'pages:narrow'])
  .describe(
    'What a key may do: read pages, publish and update them, let someone new open one or see new content (share), or narrow who may open one and take it down (narrow).'
  );

/** What a key may do. */
export type PublishAbility = z.infer<typeof PublishAbilitySchema>;

/**
 * An ability read from the service. One this release does not know reads as
 * `unrecognised` and grants nothing: {@link hasPublishAbility} never counts it.
 */
export const PublishAbilityReadSchema = tolerantEnum(PublishAbilitySchema).describe(
  'What a key may do, read tolerantly. An ability this release does not know reads as unrecognised and grants nothing.'
);

/**
 * Whether a key's abilities, as read, include `ability`. An unrecognised one
 * never matches.
 *
 * @param abilities - The key's abilities, as {@link PublishKeySchema} read them.
 * @param ability - The ability a call needs.
 */
export function hasPublishAbility(
  abilities: readonly z.infer<typeof PublishAbilityReadSchema>[],
  ability: PublishAbility
): boolean {
  return (ability as string) !== UNRECOGNISED && abilities.includes(ability);
}

/**
 * The ways in to a page beyond its owner, who can always open it.
 *
 * `list` is read-only: it is true when the list holds at least one entry and
 * `link` is off. It is changed by adding and removing entries, never by
 * set-ways. While `link` is on, entries are kept and ignored.
 */
export const PublishWaysInSchema = z
  .object({
    list: z
      .boolean()
      .describe(
        'Read-only. True when the list holds at least one entry and `link` is off. Changed by adding and removing entries.'
      ),
    password: z.boolean().describe('True when anyone with the page`s password may open it.'),
    link: z
      .boolean()
      .describe(
        'True when anyone with the link may open it. Turning it on clears the password; the list is kept and ignored while it is on.'
      ),
  })
  .describe('The ways in to a page beyond its owner, who can always open it.');

/** The ways in to a page beyond its owner. */
export type PublishWaysIn = z.infer<typeof PublishWaysInSchema>;

/**
 * One entry on a page's list. An `address` lets in one mailbox. A `domain` is
 * written without `@` and matches exactly: each subdomain is its own entry.
 * A domain entry lets in anyone who can receive mail there, through groups,
 * aliases and forwards too.
 */
export const PublishListEntrySchema = z
  .object({
    kind: z.enum(['address', 'domain']).describe('A single mailbox, or every mailbox at a domain.'),
    value: z
      .string()
      .min(1)
      .max(254)
      .describe(
        'The address, or the domain written without `@`. A domain matches exactly; each subdomain is its own entry.'
      ),
  })
  .describe(
    'One entry on a page`s list. A domain lets in anyone who can receive mail there, through groups, aliases and forwards too.'
  );

/** One entry on a page's list. */
export type PublishListEntry = z.infer<typeof PublishListEntrySchema>;

/**
 * The page as the caller last saw it, sent with every call that changes it.
 * When any of it differs from the live page, the call answers `412`
 * `page_changed` and changes nothing.
 */
export const PublishPageExpectSchema = z
  .object({
    waysIn: PublishWaysInSchema,
    newestVersion: z.number().int().min(1).describe('The newest version the caller saw.'),
    pinnedVersion: z
      .number()
      .int()
      .min(1)
      .nullable()
      .describe('The pinned version the caller saw, or null when it saw none pinned.'),
    shownDigest: Sha256Schema.describe('The digest of the version the caller saw shown.'),
    passwordGeneration: z
      .number()
      .int()
      .nonnegative()
      .describe(
        'How many passwords the page has had, as the caller saw it. A counter; it reveals nothing about a password.'
      ),
  })
  .describe(
    'The page as the caller last saw it. A call whose expect differs from the live page answers 412 page_changed and changes nothing.'
  );

/** The page as the caller last saw it. */
export type PublishPageExpect = z.infer<typeof PublishPageExpectSchema>;

/**
 * The limits the service applies, stated in its answers. They are values the
 * service sends, never constants a caller may assume: a caller reads them from
 * the latest answer.
 */
export const PublishLimitsSchema = z
  .object({
    versionBytes: z.number().int().positive().describe('The most bytes one version may hold.'),
    versionFiles: z.number().int().positive().describe('The most files one version may hold.'),
    pages: z.number().int().positive().describe('The most pages the account may keep.'),
    totalBytes: z
      .number()
      .int()
      .positive()
      .describe('The most bytes all the account`s pages may hold together.'),
    openUploads: z
      .number()
      .int()
      .positive()
      .describe('The most uploads the account may have open at once.'),
    versionsKept: z
      .number()
      .int()
      .positive()
      .describe(
        'The most versions one page keeps. Past it, the oldest unpinned versions are removed.'
      ),
    listEntries: z.number().int().positive().describe('The most entries one page`s list may hold.'),
    listDomains: z
      .number()
      .int()
      .positive()
      .describe('The most of those entries that may be domains.'),
    callsPerMinute: z
      .number()
      .int()
      .positive()
      .describe('The most calls one key may make in a minute.'),
  })
  .describe(
    'The limits the service applies, stated in its answers. Read them from the latest answer; never assume them.'
  );

/** The limits the service applies, as it stated them. */
export type PublishLimits = z.infer<typeof PublishLimitsSchema>;

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

/**
 * Why a Publish request could not be read, sent as `reason` on
 * `malformed_request`. Read as an open string: a reason added later still
 * reads.
 *
 * - From the blob upload: `digest_mismatch` (the bytes' sha256 is not the one
 *   named), `size_mismatch`, `hash_not_in_upload`.
 * - From commit: `blobs_missing` (the upload lists files whose bytes were
 *   never sent; send them, then commit again).
 * - From set-ways: `one_way_per_call` (exactly one of `password` or `link`),
 *   `password_on` (asked to turn the password on while it is on; the
 *   new-password call makes a new one), `link_on` (asked to turn the password
 *   on while `link` is on), `link_not_available` (the service does not yet
 *   let a page be opened by link alone).
 * - From the new-password call: `password_off` (the password is off; turn it
 *   on with set-ways).
 * - From a list add: `entry_invalid`, `public_suffix`, `public_mail_provider`,
 *   `domain_refused` (a domain the service keeps for itself).
 */
export const PublishMalformedReasonSchema = z
  .enum([
    'digest_mismatch',
    'size_mismatch',
    'hash_not_in_upload',
    'blobs_missing',
    'one_way_per_call',
    'password_on',
    'link_on',
    'link_not_available',
    'password_off',
    'entry_invalid',
    'public_suffix',
    'public_mail_provider',
    'domain_refused',
  ])
  .describe(
    'Why a Publish request could not be read. Read as an open string: a later reason still reads.'
  );

/** Which limit a `publish_limit` refusal met, sent as `limit`. */
export const PublishLimitKindSchema = z
  .enum([
    'version_bytes',
    'version_files',
    'pages',
    'total_bytes',
    'open_uploads',
    'list_entries',
    'list_domains',
  ])
  .describe(
    'Which stated limit a publish_limit refusal met. Read as an open string: a later limit still reads.'
  );

/**
 * The fields a Publish refusal adds to the shared error envelope (`Problem`).
 * Each is optional and dropped when malformed. None ever carries a link, a
 * link key, a token or a password.
 *
 * | Code | Status | Adds |
 * | --- | --- | --- |
 * | `malformed_request` | 400 | `reason` ({@link PublishMalformedReasonSchema}) |
 * | `malformed_identifier` | 400 | |
 * | `unauthenticated` | 401 | (no key was sent) |
 * | `invalid_token` | 401 | (a key that does not work, whatever the cause) |
 * | `scope_required` | 403 | `missingAbility` (titled {@link PUBLISH_NEEDS_SHARE_MESSAGE} when it is `pages:share`) |
 * | `plan_required` | 403 | (a write, once the account's plan has lapsed) |
 * | `not_found` | 404 | (one body for missing and not yours) |
 * | `page_changed` | 412 | |
 * | `source_changed` | 409 | (the upload's files moved from what commit expected) |
 * | `approval_unavailable` | 409 | (identical for every page, before any lookup) |
 * | `not_publishable` | 422 | `reason`, `path` |
 * | `publish_limit` | 422 | `limit`, `max` |
 * | `rate_limited` | 429 | `retryAfterMs`, with `Retry-After` |
 * | `sharing_off` | 501 | (sharing is switched off; only calls that widen a page or change what a shared one shows, {@link PUBLISH_SHARING_OFF_CALLS}) |
 */
export const PublishProblemFieldsSchema = z
  .object({
    missingAbility: PublishAbilitySchema.optional()
      .catch(undefined)
      .describe('On scope_required: the one ability the key lacked.'),
    reason: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .catch(undefined)
      .describe(
        'On malformed_request or not_publishable: why, as an open string. Known values are listed in the contract.'
      ),
    path: z
      .string()
      .min(1)
      .max(PUBLISH_PATH_MAX_CHARS)
      .optional()
      .catch(undefined)
      .describe('On not_publishable: the caller`s own path for the first file refused.'),
    limit: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .catch(undefined)
      .describe('On publish_limit: which limit, as an open string. Known values are listed.'),
    max: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .catch(undefined)
      .describe('On publish_limit: the stated value of that limit.'),
  })
  .describe('The fields a Publish refusal adds to the shared error envelope.');

/**
 * The words a key without `pages:share` is told when it asks for a share
 * call: the `title` of the API's `403` `scope_required` whose
 * `missingAbility` is `pages:share`, and the `message` of the Publish MCP
 * server's `widening_needs_approval`. The service sends exactly these words,
 * the same for every page.
 *
 * Such a key can still turn a page's password off (that needs only
 * `pages:narrow`), but cannot make a new one: a new password is a secret that
 * can be passed on, so it needs share.
 */
export const PUBLISH_NEEDS_SHARE_MESSAGE =
  "This agent can't share pages. Give it a new agent key from your DorkOS account, or share the page there yourself." as const;

/**
 * The refusal a share call answers while sharing pages is switched off: `501`
 * `sharing_off`, titled "Sharing pages is off." It adds no field. Nothing
 * changed, and the same call works again once sharing is back on.
 */
export const PUBLISH_SHARING_OFF = {
  code: 'sharing_off',
  status: 501,
  title: 'Sharing pages is off.',
} as const;

/**
 * Which calls may answer {@link PUBLISH_SHARING_OFF}, and which never do. The
 * rule: **while sharing is switched off, every call that lets someone new
 * open a page, or shows the people who can open it something new, answers
 * it; every call that narrows never does.** A switch for stopping abuse must
 * also stop a harmless page being shared and then swapped for another.
 *
 * Refused while sharing is off (`true`):
 * - `setPassword`: `POST .../ways` with `password: true`.
 * - `setLink`: `POST .../ways` with `link: true`.
 * - `newPassword`: `POST .../password`.
 * - `listAdd`: `POST .../list`.
 * - `updateShared`: a commit (`POST .../uploads/{uploadId}/commit` to an
 *   existing page), `POST .../pin` or `POST .../unpin` that changes what is
 *   shown while the page has a way in: exactly when {@link publishNeedsShare}
 *   is true.
 *
 * Never `sharing_off` (`false`):
 * - `wideningRequest`: `POST .../widening-requests`. While widening requests
 *   have no approval path, the route answers `409` `approval_unavailable`
 *   whatever the switch says: one constant answer, before any lookup, that
 *   reads and stores nothing. Once approvals exist, `sharing_off` applies at
 *   approval time: approving a request whose call is one of the above, while
 *   sharing is off, answers `sharing_off` and changes nothing.
 * - `updateUnshared`: the same changes to a page with no way in.
 * - `unshare`: `POST .../ways` with a way turned off, and `POST .../list/remove`.
 * - `takeDown`: `DELETE .../pages/{pageId}`.
 *
 * Through the Publish MCP server, each tool is one of these calls and
 * returns the tool error `sharing_off` exactly when its call answers it: the
 * share tools always, and the commit tool (`publish_commit_upload`) on a page
 * with a way in on. The narrowing tools never do.
 */
export const PUBLISH_SHARING_OFF_CALLS = {
  setPassword: true,
  setLink: true,
  newPassword: true,
  listAdd: true,
  updateShared: true,
  wideningRequest: false,
  updateUnshared: false,
  unshare: false,
  takeDown: false,
} as const satisfies Record<string, boolean>;

// ---------------------------------------------------------------------------
// The key
// ---------------------------------------------------------------------------

/** `GET /v1/publish/key`: the key the request carried. Any working key may ask. */
export const PublishKeySchema = z
  .object({
    keyId: IdSchema.describe('The key`s identifier. Never its value.'),
    accountId: IdSchema.describe('The account the key belongs to.'),
    label: z.string().min(1).max(80).describe('The name the person gave the key.'),
    abilities: z.array(PublishAbilityReadSchema).describe('What the key may do.'),
  })
  .describe('The key a request carried: whose it is and what it may do.');

/** The key a request carried. */
export type PublishKey = z.infer<typeof PublishKeySchema>;

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

/** One version of a page. */
export const PublishVersionSchema = z
  .object({
    version: z.number().int().min(1),
    digest: Sha256Schema.describe(
      'The digest of the version`s file list (`publishListDigest`), the same as step three`s expectDigest.'
    ),
    files: z.number().int().nonnegative().describe('How many files it holds.'),
    bytes: z.number().int().nonnegative().describe('How many bytes it holds.'),
    publishedAt: TimestampSchema,
    publishedBy: z.string().min(1).max(80).describe('The label of the key that published it.'),
  })
  .describe('One version of a page.');

/** One version of a page. */
export type PublishVersion = z.infer<typeof PublishVersionSchema>;

/**
 * A page as its owner's keys see it. `link` is the page's address, opaque and
 * given by the service; the service stores it encrypted and never sends it in
 * an error.
 */
export const PublishPageSchema = z
  .object({
    id: PublishPageIdSchema,
    title: z.string().min(1).max(200),
    link: HttpsUrlSchema.describe('The page`s address, opaque. Open it as given; never build one.'),
    linkKey: PublishLinkKeySchema,
    waysIn: PublishWaysInSchema,
    list: z.array(PublishListEntrySchema).describe('The page`s list, kept while `link` is on.'),
    newestVersion: z.number().int().min(1),
    pinnedVersion: z
      .number()
      .int()
      .min(1)
      .nullable()
      .describe('The pinned version, or null when the newest is shown.'),
    shownVersion: z.number().int().min(1).describe('The version a person who opens it sees.'),
    shownDigest: Sha256Schema,
    passwordGeneration: z
      .number()
      .int()
      .nonnegative()
      .describe('How many passwords the page has had. A counter; it reveals nothing.'),
    createdAt: TimestampSchema,
    lastChangedAt: TimestampSchema,
    lastChangedBy: z.string().min(1).max(80).describe('The label of the key that changed it last.'),
    limits: PublishLimitsSchema,
  })
  .describe('A published page, as its owner`s keys see it.');

/** A published page. */
export type PublishPage = z.infer<typeof PublishPageSchema>;

/**
 * The `expect` a caller sends for a page it has just read.
 *
 * @param page - The page as last read.
 */
export function publishExpectOf(page: PublishPage): PublishPageExpect {
  return {
    waysIn: page.waysIn,
    newestVersion: page.newestVersion,
    pinnedVersion: page.pinnedVersion,
    shownDigest: page.shownDigest,
    passwordGeneration: page.passwordGeneration,
  };
}

/** `GET /v1/publish/pages`: one page of the account's pages. Needs `pages:read`. */
export const PublishPageListSchema = z
  .object({
    items: z.array(PublishPageSchema),
    nextCursor: CursorSchema.nullable(),
  })
  .describe('One page of the account`s published pages.');

/** `GET /v1/publish/pages/{pageId}`: a page with its versions. Needs `pages:read`. */
export const PublishPageDetailSchema = z
  .object({
    page: PublishPageSchema,
    versions: z.array(PublishVersionSchema).describe('The versions it keeps, newest first.'),
  })
  .describe('A published page with the versions it keeps.');

/**
 * `GET /v1/publish/pages/{pageId}/versions/{version}/files`: a version's file
 * list. Needs `pages:read`. The bytes come as one zip from
 * `…/versions/{version}/download`, sent as `application/zip` with
 * `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff` and
 * `Content-Security-Policy: sandbox`, so this API never serves a page's own
 * files under their own types and a browser never runs one.
 */
export const PublishVersionFilesSchema = z
  .object({
    version: z.number().int().min(1),
    files: z.array(
      z.object({
        path: z.string().min(1).max(PUBLISH_PATH_MAX_CHARS),
        sha256: Sha256Schema,
        bytes: z.number().int().nonnegative(),
        contentType: z.string().min(1),
      })
    ),
  })
  .describe('The files one version holds.');

// ---------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------

/** One file a caller would publish. */
export const PublishFileSchema = z
  .object({
    path: z
      .string()
      .min(1)
      .max(PUBLISH_PATH_MAX_CHARS)
      .describe('Page-relative, `/`-separated. `index.html` at the top is the entry.'),
    sha256: Sha256Schema,
    bytes: z.number().int().nonnegative(),
    contentType: z
      .string()
      .min(1)
      .describe('The type its extension is served as, from the served-types list.'),
  })
  .describe('One file a caller would publish.');

/** One file a caller would publish. */
export type PublishFile = z.infer<typeof PublishFileSchema>;

/**
 * The digest of a file list: the sha256 of its lines `<path> <sha256>\n`,
 * sorted by path in code-unit order. It cannot collide, because
 * {@link publishRefusal} refuses a path holding a control character (a
 * newline among them) or a repeated path, so each line splits at its last
 * space. The service compares digests to decide whether a change needs
 * `pages:share`, so this matters. Step three sends it as `expectDigest`, and a
 * version reports it as `digest`.
 *
 * @param files - The file list.
 * @param sha256 - A sha256 of a UTF-8 string, as lowercase hex.
 */
export function publishListDigest(
  files: readonly Pick<PublishFile, 'path' | 'sha256'>[],
  sha256: (text: string) => string
): string {
  const lines = [...files]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((file) => `${file.path} ${file.sha256}\n`)
    .join('');
  return sha256(lines);
}

/**
 * `POST /v1/publish/uploads`, step one: the file list. Needs `pages:publish`.
 * With `pageId` it is an update to that page; without, a new page with
 * `title`. The answer names the blobs the service lacks.
 */
export const PublishUploadRequestSchema = z
  .object({
    pageId: PublishPageIdSchema.optional().describe('The page to update. Absent for a new page.'),
    title: z.string().min(1).max(200).optional().describe('A new page`s title.'),
    files: z.array(PublishFileSchema).min(1),
  })
  .describe('Step one: the files a caller would publish.');

/** Step one's answer. */
export const PublishUploadResponseSchema = z
  .object({
    uploadId: PublishUploadIdSchema,
    missing: z.array(Sha256Schema).describe('The blobs the service lacks. Upload each one.'),
    expiresAt: TimestampSchema.describe('When the upload ends: an hour after it began, at most.'),
    limits: PublishLimitsSchema,
  })
  .describe('Step one`s answer: the blobs to upload, and until when.');

/**
 * `PUT /v1/publish/uploads/{uploadId}/blobs/{sha256}`, step two: one blob's raw
 * bytes. Needs `pages:publish`. Answered `204`. The service hashes the bytes
 * as it writes them and refuses a mismatch (`malformed_request`
 * `digest_mismatch`), a byte count that is not the listed one
 * (`size_mismatch`), and a hash the upload does not list
 * (`hash_not_in_upload`).
 */
export const PUBLISH_BLOB_CONTENT_TYPE = 'application/octet-stream' as const;

/**
 * `POST /v1/publish/uploads/{uploadId}/commit`, step three. Needs `pages:publish`,
 * and also `pages:share` when the commit would change what is shown while a
 * way beyond the owner is in force (see {@link publishNeedsShare}). In that
 * same case, while sharing is switched off, it answers `501` `sharing_off`
 * ({@link PUBLISH_SHARING_OFF}); an update to a page with no way in still
 * works. `expectDigest` is {@link publishListDigest} of step one's list; when the
 * upload's files no longer match it, the commit answers `source_changed`. When
 * a listed file's bytes were never sent, it answers `malformed_request`
 * `blobs_missing`. An update carries `expect`.
 */
export const PublishCommitRequestSchema = z
  .object({
    expectDigest: Sha256Schema,
    expect: PublishPageExpectSchema.optional().describe('Required for an update.'),
  })
  .describe('Step three: commit the upload as a new page or a new version.');

/**
 * Step three's answer. Two notices come with it: `outsideOrigins`, every outside
 * origin the page's HTML refers to, which a person may want to know before
 * they share it; and `deletedVersions`, the oldest unpinned versions removed
 * to stay within `versionsKept`.
 */
export const PublishCommitResponseSchema = z
  .object({
    page: PublishPageSchema,
    version: PublishVersionSchema,
    outsideOrigins: z
      .array(z.string().min(1))
      .describe('Every outside origin the page`s HTML refers to. A notice, not a refusal.'),
    deletedVersions: z
      .array(z.number().int().min(1))
      .describe('The oldest unpinned versions removed to stay within the versions-kept limit.'),
  })
  .describe('Step three`s answer: the page, its new version, and two notices.');

// ---------------------------------------------------------------------------
// Ways in, the password, the list, pins
// ---------------------------------------------------------------------------

/**
 * `POST /v1/publish/pages/{pageId}/ways`: turn exactly one of `password` or
 * `link` on or off (`one_way_per_call` otherwise). Turning one on needs
 * `pages:share`; turning one off needs `pages:narrow`. Turning a way off that
 * is already off is not an error: it answers the current page.
 *
 * - **`password: true`** answers the new `password` once and starts a new
 *   generation. Refused while the password is on (`password_on`; the
 *   new-password call makes a new one) and while `link` is on (`link_on`).
 * - **`link: true` clears the password.** Anyone with the link can now open
 *   the page, so a password would let in nobody new; the answer carries
 *   `passwordCleared: true` when there was one. The list is kept and ignored.
 * - **`link: false`** leaves the list as it was and no password.
 *
 * While sharing is switched off, turning a way on (`password: true` or
 * `link: true`) answers `501` `sharing_off` ({@link PUBLISH_SHARING_OFF}).
 * Turning a way off never does.
 */
export const PublishSetWaysRequestSchema = z
  .object({
    password: z.boolean().optional(),
    link: z.boolean().optional(),
    expect: PublishPageExpectSchema,
  })
  .describe(
    'Turn exactly one way in on or off. On needs share, off needs narrow. Turning link on clears the password.'
  );

/** A password, shown once in the answer that made it. */
const OneTimePasswordSchema = SecretValueSchema.meta({ [ONE_TIME_CREDENTIAL_META]: true }).describe(
  'The page`s new password, shown this once. It is never sent again.'
);

/** The set-ways answer. */
export const PublishSetWaysResponseSchema = z
  .object({
    page: PublishPageSchema,
    password: OneTimePasswordSchema.optional(),
    passwordCleared: z
      .literal(true)
      .optional()
      .describe('Present when turning link on cleared the password.'),
  })
  .describe('The page after the change, and the new password when one was made.');

/**
 * `POST /v1/publish/pages/{pageId}/password`: a new password. Needs
 * `pages:share`: it narrows, but it also hands over a secret that can be
 * passed on, so a key that may only narrow must not make one. Turning the
 * password off (set-ways `password: false`) needs only `pages:narrow`. Ends
 * only the sessions the old password opened; list and owner sessions stay.
 * While sharing is switched off it answers `501` `sharing_off`
 * ({@link PUBLISH_SHARING_OFF}).
 */
export const PublishNewPasswordRequestSchema = z
  .object({ expect: PublishPageExpectSchema })
  .describe('Ask for a new password. Ends only the sessions the old password opened.');

/** The new-password answer: the password, once. */
export const PublishNewPasswordResponseSchema = z
  .object({ page: PublishPageSchema, password: OneTimePasswordSchema })
  .describe('The page, and its new password, shown this once.');

/**
 * `POST /v1/publish/pages/{pageId}/list`: add one entry. Every add needs
 * `pages:share`. A full list answers `publish_limit` with `list_entries` or
 * `list_domains`. A public suffix, a public mail provider and a domain the
 * service keeps for itself are refused (`malformed_request` with
 * `public_suffix`, `public_mail_provider` or `domain_refused`). While sharing
 * is switched off it answers `501` `sharing_off` ({@link PUBLISH_SHARING_OFF}).
 */
export const PublishListAddRequestSchema = z
  .object({ add: PublishListEntrySchema, expect: PublishPageExpectSchema })
  .describe('Add one entry to a page`s list. Needs share.');

/**
 * The list-add answer. For a domain it carries `notice: 'anyone_at_domain'`:
 * anyone who can receive mail there can get in, through groups, aliases and
 * forwards too.
 */
export const PublishListAddResponseSchema = z
  .object({
    page: PublishPageSchema,
    notice: z
      .literal('anyone_at_domain')
      .optional()
      .describe('For a domain: anyone who can receive mail there can now get in.'),
  })
  .describe('The page after the add, with a notice for a domain.');

/**
 * `POST /v1/publish/pages/{pageId}/list/remove`: remove one entry. Every
 * remove needs `pages:narrow`, and ends the sessions that entry opened. Never
 * answered `sharing_off`: narrowing always works.
 */
export const PublishListRemoveRequestSchema = z
  .object({ remove: PublishListEntrySchema, expect: PublishPageExpectSchema })
  .describe('Remove one entry from a page`s list. Needs narrow; ends its sessions.');

/** The list-remove answer. */
export const PublishListRemoveResponseSchema = z
  .object({
    page: PublishPageSchema,
    stillLetInBy: PublishListEntrySchema.optional().describe(
      'When the removed address is still let in by a domain entry: that entry.'
    ),
  })
  .describe('The page after the remove.');

/**
 * `POST /v1/publish/pages/{pageId}/pin`: show one version. Needs
 * `pages:publish`, and `pages:share` too when it changes what is shown while a
 * way beyond the owner is in force ({@link publishNeedsShare}). In that same
 * case, while sharing is switched off, it answers `501` `sharing_off`
 * ({@link PUBLISH_SHARING_OFF}).
 */
export const PublishPinRequestSchema = z
  .object({ version: z.number().int().min(1), expect: PublishPageExpectSchema })
  .describe('Show one version.');

/**
 * `POST /v1/publish/pages/{pageId}/unpin`: show the newest version again. The
 * same rule as a pin, `sharing_off` included; never a narrowing.
 */
export const PublishUnpinRequestSchema = z
  .object({ expect: PublishPageExpectSchema })
  .describe('Show the newest version again.');

/** The pin and unpin answer. */
export const PublishPageResponseSchema = z
  .object({ page: PublishPageSchema })
  .describe('The page after the change.');

/**
 * `DELETE /v1/publish/pages/{pageId}` with this body: take the page down.
 * Needs `pages:narrow`. Answered `204`; after it the page's link answers
 * `410` and this API answers `not_found`. Never answered `sharing_off`:
 * taking a page down always works.
 */
export const PublishTakeDownRequestSchema = z
  .object({ expect: PublishPageExpectSchema })
  .describe('Take a page down.');

/**
 * Whether a change to what is shown needs `pages:share` as well as
 * `pages:publish`: it does when a way beyond the owner is in force and the
 * shown digest changes. The service decides this against the live page at
 * commit; this helper lets a caller know ahead.
 *
 * @param waysIn - The page's ways in.
 * @param shownDigest - The digest shown now.
 * @param nextShownDigest - The digest the change would show.
 */
export function publishNeedsShare(
  waysIn: PublishWaysIn,
  shownDigest: string,
  nextShownDigest: string
): boolean {
  const open = waysIn.list || waysIn.password || waysIn.link;
  return open && shownDigest !== nextShownDigest;
}

// ---------------------------------------------------------------------------
// The open log
// ---------------------------------------------------------------------------

/**
 * `GET /v1/publish/pages/{pageId}/opens`: who opened the page, newest first.
 * Needs `pages:read`. `email` is present only for the owner and a list entry;
 * a password opener and a link opener are never named. `link` is an open by
 * anyone with the link, while that way in is on: anonymous, like `password`.
 * A `way` a later release adds reads as `unrecognised`.
 */
export const PublishOpenLogSchema = z
  .object({
    items: z.array(
      z.object({
        at: TimestampSchema,
        way: tolerantEnum(z.enum(['owner', 'list', 'password', 'link'])).describe(
          'How they got in. Only owner and list name who.'
        ),
        email: z.string().min(1).optional().describe('Only for the owner and a list entry.'),
      })
    ),
    nextCursor: CursorSchema.nullable(),
  })
  .describe('Who opened a page, newest first.');

// ---------------------------------------------------------------------------
// Widening requests
// ---------------------------------------------------------------------------

/**
 * The exact widening call a request stands for, including its `expect`. The
 * approval is bound to this body and to the page's state.
 */
export const PublishWideningCallSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('ways'), body: PublishSetWaysRequestSchema }),
    z.object({ kind: z.literal('list_add'), body: PublishListAddRequestSchema }),
    z.object({ kind: z.literal('pin'), body: PublishPinRequestSchema }),
    z.object({ kind: z.literal('unpin'), body: PublishUnpinRequestSchema }),
    z.object({ kind: z.literal('new_password'), body: PublishNewPasswordRequestSchema }),
  ])
  .describe('The exact widening call a request stands for, including its expect.');

/**
 * `POST /v1/publish/pages/{pageId}/widening-requests`: ask a person to approve
 * a widening this key may not make. Needs `pages:publish`.
 *
 * - Only a person signed in to the hosted account, in a browser with a cookie
 *   session, may answer it: never a bearer token, an OAuth token or an
 *   account key, and never the requester.
 * - The approval page shows the page's title, who may open it before and
 *   after, and the version and digest that would be shown.
 * - A request that makes a password shows it only to the person approving, on
 *   the approval page. Its state never carries one.
 * - Single use; it ends within an hour.
 * - A service with no sign-in answers `409` `approval_unavailable`, the same
 *   for every page id, before it looks the page up.
 * - Making a request never answers `sharing_off`. While widening requests
 *   have no approval path, this route answers `approval_unavailable` above,
 *   whatever the switch says. Once approvals exist, `sharing_off`
 *   ({@link PUBLISH_SHARING_OFF}) applies at approval time: approving a
 *   request whose call would answer it itself (`ways` turning a way on,
 *   `list_add`, `new_password`, or a `pin` or `unpin` that changes what a
 *   shared page shows), while sharing is off, answers it and changes nothing.
 */
export const PublishWideningRequestSchema = z
  .object({ call: PublishWideningCallSchema })
  .describe('Ask a person to approve one widening call.');

/** The widening request's answer, `202`. */
export const PublishWideningRequestResponseSchema = z
  .object({
    requestId: PublishWideningRequestIdSchema,
    approvalUrl: HttpsUrlSchema.describe(
      'Where a person approves it. Opaque: open it as given, never build one.'
    ),
    expiresAt: TimestampSchema.describe('When it ends: an hour after it was made, at most.'),
  })
  .describe('A widening request: where a person approves it, and until when.');

/**
 * `GET /v1/publish/widening-requests/{requestId}`: a request's state. Needs
 * `pages:read`. Never carries a password.
 */
export const PublishWideningStateSchema = z
  .object({
    requestId: PublishWideningRequestIdSchema,
    state: tolerantEnum(z.enum(['pending', 'approved', 'declined', 'expired', 'page_changed'])),
    decidedAt: TimestampSchema.optional(),
  })
  .describe('A widening request`s state. Never carries a password.');
