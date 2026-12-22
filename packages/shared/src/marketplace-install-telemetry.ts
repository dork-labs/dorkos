/**
 * The wire format of one marketplace install telemetry event: what the DorkOS
 * server POSTs to `https://dorkos.ai/api/telemetry/install` after an install
 * or an update finishes (an update reports as an install; removing a package
 * sends nothing).
 *
 * One definition for both sides: the site's Edge route validates every request
 * against {@link InstallTelemetryEventSchema}, and the server's reporter test
 * parses the payload it really builds against the same schema, so a field the
 * route requires can never again go missing on the send side unnoticed
 * (DOR-4988). Pure Zod, so it runs on the Edge runtime.
 *
 * Adding a field here is the only way new data can land in the site's
 * `marketplace_install_events` table: keep it and the site's Drizzle table in
 * lockstep, and never add a header-derived or PII-shaped field
 * (`contributing/marketplace-telemetry.md` §7).
 *
 * @module marketplace-install-telemetry
 */

import { z } from 'zod';

import { DURATION_BUCKETS, bucketDuration } from './telemetry-buckets.js';

/**
 * The longest `packageName` or `marketplace` the route accepts. A sender
 * replaces a longer one with a placeholder rather than have the event refused.
 */
export const MAX_INSTALL_NAME_LEN = 64;

/**
 * What an install event's `errorCode` may be: an error class name, a letter
 * then up to 63 letters, digits or underscores. The sender sends
 * `UnknownError` for anything else, so an error message never leaves.
 */
export const INSTALL_ERROR_CODE_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

const MAX_VERSION_LEN = 32;

/**
 * Marks a `packageName` or `marketplace` sent as a hash rather than as written.
 *
 * Only names from the public marketplaces DorkOS ships with (matched by name
 * and address) are sent as written. A name from any other marketplace, or from
 * a package installed by direct link, can say what a person or company is
 * building, so the sender replaces it with this prefix and the first
 * {@link HASHED_INSTALL_NAME_HEX_LENGTH} hex characters of its SHA-256
 * (DOR-4993). The same name always gives the same hash, so repeat installs of
 * one package still count together. Fixed placeholders such as `<direct>` and
 * `<local>` say nothing about the package and are sent as they are.
 */
export const HASHED_INSTALL_NAME_PREFIX = 'h:';

/** How many hex characters of the SHA-256 a hashed name keeps (64 bits). */
export const HASHED_INSTALL_NAME_HEX_LENGTH = 16;

/**
 * The longest exact install duration, in milliseconds, the route accepts from
 * an install from before DOR-5655, which sent `durationMs` instead of a range.
 */
const MAX_LEGACY_INSTALL_DURATION_MS = 600_000;

/**
 * The kinds of source a package can be installed from:
 *
 * - The marketplace entry forms: a bare `./name` path inside the marketplace
 *   clone (`relative-path`), or the object forms `github`, `url`,
 *   `git-subdir` and `npm`. A direct `github:user/repo` or a github.com URL
 *   also reports `github`.
 * - `local`: a folder on the person's own computer. Only the kind is sent,
 *   never the path.
 * - `unknown`: the install failed before its source was known.
 */
export const INSTALL_TELEMETRY_SOURCE_TYPES = [
  'relative-path',
  'github',
  'url',
  'git-subdir',
  'npm',
  'local',
  'unknown',
] as const;

/** One of {@link INSTALL_TELEMETRY_SOURCE_TYPES}. */
export type InstallTelemetrySourceType = (typeof INSTALL_TELEMETRY_SOURCE_TYPES)[number];

/**
 * The package types an install event may carry: the same five as
 * `PackageTypeSchema` in `@dorkos/marketplace`, in the same order, then
 * `unknown` for an install that failed before its type was known (DOR-5052;
 * before that such an install reported `plugin`). The five are listed here
 * rather than imported because `@dorkos/marketplace` depends on this package
 * (through `@dorkos/extension-api`), so importing it back would make a cycle.
 * The server's reporter assigns a marketplace `PackageType` to this type, so a
 * new marketplace type fails to compile until it is added here. Before
 * DOR-4988 this list lacked `shape`, so every shape install was refused.
 */
export const INSTALL_TELEMETRY_PACKAGE_TYPES = [
  'agent',
  'plugin',
  'skill-pack',
  'adapter',
  'shape',
  'unknown',
] as const;

/** One of {@link INSTALL_TELEMETRY_PACKAGE_TYPES}. */
export type InstallTelemetryPackageType = (typeof INSTALL_TELEMETRY_PACKAGE_TYPES)[number];

/**
 * One install telemetry event as it travels on the wire. `installId` is the
 * anonymous per-machine id, never a user id. Strict: a field not listed here is
 * refused, not dropped quietly (DOR-5001), and the server's reporter parses its
 * payload against this schema before it sends.
 */
export const InstallTelemetryEventSchema = z.strictObject({
  packageName: z.string().min(1).max(MAX_INSTALL_NAME_LEN),
  marketplace: z.string().min(1).max(MAX_INSTALL_NAME_LEN),
  type: z.enum(INSTALL_TELEMETRY_PACKAGE_TYPES),
  outcome: z.enum(['success', 'failure', 'cancelled']),
  /** How long the install took, as a range from `DURATION_BUCKETS` (DOR-5655). */
  duration: z.enum(DURATION_BUCKETS),
  errorCode: z.string().regex(INSTALL_ERROR_CODE_PATTERN).max(64).optional(),
  installId: z.string().uuid().max(64),
  dorkosVersion: z.string().min(1).max(MAX_VERSION_LEN),
  sourceType: z.enum(INSTALL_TELEMETRY_SOURCE_TYPES),
});

/** A validated install telemetry event. */
export type InstallTelemetryEvent = z.infer<typeof InstallTelemetryEventSchema>;

/**
 * An install event as the site's ingest accepts it: the wire schema, or an
 * install from before DOR-5655 that sent the exact `durationMs` in place of
 * `duration`. Exactly one of the two. Parsing it always yields an
 * {@link InstallTelemetryEvent} holding the range only, so the exact number is
 * never stored.
 */
export const InstallTelemetryIngestSchema = z
  .strictObject({
    ...InstallTelemetryEventSchema.shape,
    duration: z.enum(DURATION_BUCKETS).optional(),
    durationMs: z.number().int().min(0).max(MAX_LEGACY_INSTALL_DURATION_MS).optional(),
  })
  .refine((event) => (event.duration === undefined) !== (event.durationMs === undefined), {
    message: 'send duration or durationMs, not both',
  })
  .transform(({ duration, durationMs, ...rest }): InstallTelemetryEvent => ({
    ...rest,
    duration: duration ?? bucketDuration(durationMs ?? 0),
  }));
