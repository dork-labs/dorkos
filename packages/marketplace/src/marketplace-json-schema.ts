/**
 * @dorkos/marketplace — Claude Code marketplace.json schema (strict superset).
 *
 * This schema is a strict superset of Claude Code's `marketplace.json` format:
 *
 * 1. **Outbound invariant** — any `marketplace.json` produced against this
 *    schema, using only the CC-standard fields, must pass `claude plugin
 *    validate`. DorkOS-specific extensions do NOT live inline here; they
 *    live in the sidecar `.claude-plugin/dorkos.json` (see
 *    `dorkos-sidecar-schema.ts`). This is load-bearing — Claude Code's
 *    validator enforces `additionalProperties: false` on plugin entries,
 *    and any inline DorkOS keys would break validation (see
 *    `research/20260407_cc_validator_empirical_verify.md`).
 *
 * 2. **Inbound invariant** — any `marketplace.json` that passes `claude
 *    plugin validate` must parse cleanly via `MarketplaceJsonSchema`. The
 *    top-level document and plugin entries use `.passthrough()` so unknown
 *    CC fields (future additions) are preserved rather than stripped.
 *
 * The schema supports five source forms as a discriminated union:
 * relative-path (bare string starting with `./`), and the four object forms
 * `github`, `url`, `git-subdir`, and `npm`.
 *
 * Browser-safe — imports `zod` only. No Node.js dependencies.
 *
 * @module @dorkos/marketplace/marketplace-json-schema
 */

import { z } from 'zod';

/**
 * Marketplace names that CC reserves for official or impersonation-prevention
 * reasons. Any `marketplace.json` using one of these names is rejected at
 * parse time via the `.refine()` check on `MarketplaceJsonSchema.name`.
 *
 * Source: Claude Code marketplace docs (fetched 2026-04-07).
 */
export const RESERVED_MARKETPLACE_NAMES: ReadonlySet<string> = new Set([
  'claude-code-marketplace',
  'claude-code-plugins',
  'claude-plugins-official',
  'anthropic-marketplace',
  'anthropic-plugins',
  'agent-skills',
  'knowledge-work-plugins',
  'life-sciences',
]);

/**
 * The name DorkOS seeds for its own community marketplace in `marketplaces.json`.
 *
 * Every aggregated package carries the configured source name it came from, so
 * this is how any surface tells a DorkOS-native package from one mirrored out of
 * another registry. The seed lives in the server's source manager; the browse UI
 * reads it to rank DorkOS packages first. A person who renames the source in
 * their own `marketplaces.json` loses that ranking, which is the correct
 * outcome: at that point it is their source, not ours.
 */
export const DORKOS_MARKETPLACE_SOURCE_NAME = 'dorkos-community';

/**
 * Transports an author-supplied git URL (`url` and `git-subdir` sources) may
 * use. Anything else — notably git's `ext::` and `file::` command helpers — is
 * rejected at parse time, because these URLs are handed to `git clone` /
 * `git ls-remote` at *preview* time, before any install consent. `z.string().url()`
 * is not enough: it accepts `ext::sh -c id`, `file:///etc`, and `fd::0/foo`.
 *
 * Accepts `https://`, `git://`, `ssh://`, and scp-style `git@host:path`.
 */
const SAFE_GIT_URL_RE = /^(https:\/\/|git:\/\/|ssh:\/\/|git@[\w.-]+:)/;

/** Characters a git remote never needs: a query, a fragment, a backslash, or whitespace. */
const MALFORMED_GIT_URL_RE = /[?#\\\s]/;

/** The part of an `ssh://` or `git://` address before its path: `git@host:22`. */
const SSH_OR_GIT_AUTHORITY_RE = /^(?:ssh|git):\/\/([^/]*)/;

/**
 * True when the sign-in part of an `ssh://` or `git://` address holds an
 * encoded character or a bracket. A bracketed IPv6 host, `ssh://git@[::1]/x`,
 * is fine. Two linear steps, not one regex: the address comes from a stranger's
 * `marketplace.json` with no length cap, and a single pattern backtracks on it.
 */
function hasMalformedSignIn(url: string): boolean {
  const authority = SSH_OR_GIT_AUTHORITY_RE.exec(url)?.[1] ?? '';
  const signIn = authority.slice(0, Math.max(0, authority.lastIndexOf('@')));
  return /[%[\]]/.test(signIn);
}

/**
 * True when `url` is a git remote we are willing to hand to `git`. Rejects any
 * value beginning with `-` (git would read it as an option), any transport
 * outside {@link SAFE_GIT_URL_RE}, and any malformed address: one holding a
 * `?`, a `#`, a `\` or whitespace, or a `%` or bracket in the sign-in part of
 * an `ssh://` or `git://` address.
 *
 * Exported because the same question is asked outside this schema: the server
 * asks it of the marketplace source addresses an operator adds by hand, which
 * never pass through `marketplace.json` parsing but end up in front of `git`
 * all the same (DOR-1710). One predicate, so the two answers cannot drift.
 *
 * @param url - The candidate git remote.
 * @returns `true` when the URL is safe to hand to `git`.
 */
export function isSafeGitUrl(url: string): boolean {
  if (url.startsWith('-') || !SAFE_GIT_URL_RE.test(url)) return false;
  return !MALFORMED_GIT_URL_RE.test(url) && !hasMalformedSignIn(url);
}

/** Shared refinement message for the safe-git-URL check. */
const SAFE_GIT_URL_MESSAGE =
  'must be an https, git, or ssh URL (no ext::/file:: transports) without spaces, "?", "#" or "\\"';

/**
 * Relative-path source form: a bare string starting with `./`. Resolved
 * against the marketplace root (optionally joined with `metadata.pluginRoot`).
 * Must not contain `..` traversals.
 */
const RelativePathSourceSchema = z
  .string()
  .regex(/^\.\//, 'Relative paths must start with "./"')
  .refine((s) => !s.includes('..'), 'Relative paths must not contain ".."');

/**
 * GitHub source form: `{ source: 'github', repo: 'owner/name', ref?, sha? }`.
 * The canonical clone URL is built as `https://github.com/<repo>.git`.
 */
const GithubSourceSchema = z.object({
  source: z.literal('github'),
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/, 'Must be owner/repo format'),
  ref: z.string().optional(),
  sha: z
    .string()
    .regex(/^[0-9a-f]{40}$/, 'SHA must be 40 lowercase hex characters')
    .optional(),
});

/**
 * Generic URL source form: `{ source: 'url', url, ref?, sha? }`. Supports
 * any git-cloneable URL including GitLab, Bitbucket, Azure DevOps, and
 * self-hosted Gitea/GitLab.
 */
const UrlSourceSchema = z.object({
  source: z.literal('url'),
  // Confine the author-supplied clone URL to safe transports. `z.string().url()`
  // accepts `ext::sh -c id`, `file:///etc`, and `fd::` — all of which reach
  // `git clone` at preview time (before consent). Same guard as `git-subdir`.
  url: z.string().refine(isSafeGitUrl, `url source url ${SAFE_GIT_URL_MESSAGE}`),
  ref: z.string().optional(),
  sha: z
    .string()
    .regex(/^[0-9a-f]{40}$/, 'SHA must be 40 lowercase hex characters')
    .optional(),
});

/**
 * Git subdirectory source form:
 * `{ source: 'git-subdir', url, path, ref?, sha? }`. Used for monorepos —
 * the install pipeline performs a sparse clone of `url` and materializes
 * only the `path` subdirectory.
 */
const GitSubdirSourceSchema = z.object({
  source: z.literal('git-subdir'),
  // Confine the author-supplied remote URL to safe transports. A bare string
  // reaches `git clone`/`git ls-remote` at preview time (before install
  // consent), where git's `ext::`/`file::` helpers would run arbitrary
  // commands. Accept only https/git/ssh URLs and scp-style `git@host:path`;
  // reject anything starting with `-` (git would read it as an option).
  url: z.string().refine(isSafeGitUrl, `git-subdir url ${SAFE_GIT_URL_MESSAGE}`),
  // Mirror the relative-path resolver: no `..` escaping the sparse-clone root.
  path: z
    .string()
    .min(1)
    .refine((s) => !s.includes('..'), 'git-subdir path must not contain ".."'),
  ref: z.string().optional(),
  sha: z
    .string()
    .regex(/^[0-9a-f]{40}$/, 'SHA must be 40 lowercase hex characters')
    .optional(),
});

/**
 * npm source form: `{ source: 'npm', package, version?, registry? }`. Schema
 * validates shape only — the install pipeline in this spec leaves npm as a
 * structured deferred error (see spec marketplace-06-npm-sources).
 */
const NpmSourceSchema = z.object({
  source: z.literal('npm'),
  package: z.string().min(1),
  version: z.string().optional(),
  registry: z.string().url().optional(),
});

/**
 * Discriminated union of all five plugin source forms. The relative-path
 * form is a bare string; the other four are objects tagged with a `source`
 * literal discriminator.
 */
export const PluginSourceSchema = z.union([
  RelativePathSourceSchema,
  GithubSourceSchema,
  UrlSourceSchema,
  GitSubdirSourceSchema,
  NpmSourceSchema,
]);

/**
 * Author contact for a plugin entry. Object shape — CC accepts
 * `{ name: string, email?: string }`. Earlier DorkOS drafts modeled this
 * as a bare string; that was incompatible with CC's validator.
 */
export const AuthorSchema = z.object({
  name: z.string().min(1),
  email: z.string().email().optional(),
});

/**
 * Marketplace owner contact. Required at the top level of `marketplace.json`
 * per CC's validator. Same shape as `AuthorSchema`.
 */
export const OwnerSchema = z.object({
  name: z.string().min(1),
  email: z.string().email().optional(),
});

/**
 * Top-level marketplace metadata. All fields are optional. `pluginRoot`
 * enables the same-repo monorepo pattern: when set, bare relative-path
 * sources are resolved against `<marketplaceRoot>/<pluginRoot>/<source>`.
 */
export const MetadataSchema = z.object({
  description: z.string().optional(),
  version: z.string().optional(),
  pluginRoot: z.string().optional(),
});

/**
 * A single plugin entry in `marketplace.json`. Contains only CC-standard
 * fields — DorkOS-specific extensions live in the sidecar `dorkos.json`
 * keyed by plugin `name`. The entry uses `.passthrough()` for defensive
 * forward-compatibility with new CC fields, but the authoritative
 * "strict" check lives in `cc-validator.ts`.
 */
export const MarketplaceJsonEntrySchema = z
  .object({
    name: z
      .string()
      .min(1)
      .regex(/^[a-z0-9][a-z0-9-]*$/, 'Must be kebab-case'),
    source: PluginSourceSchema,
    description: z.string().optional(),
    version: z.string().optional(),
    author: AuthorSchema.optional(),
    homepage: z.string().url().optional(),
    repository: z.string().url().optional(),
    license: z.string().max(64).optional(),
    keywords: z.array(z.string()).max(50).optional(),
    category: z.string().max(64).optional(),
    tags: z.array(z.string().max(32)).max(20).optional(),
    strict: z.boolean().optional(),
    commands: z.unknown().optional(),
    agents: z.unknown().optional(),
    hooks: z.unknown().optional(),
    mcpServers: z.unknown().optional(),
    lspServers: z.unknown().optional(),
  })
  .passthrough();

/**
 * The full `marketplace.json` document. Rejects reserved marketplace names
 * via `.refine()`. The top level uses `.passthrough()` so unknown top-level
 * CC fields survive a parse/serialize round-trip.
 */
export const MarketplaceJsonSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .regex(/^[a-z0-9][a-z0-9-]*$/, 'Must be kebab-case')
      .refine(
        (name) => !RESERVED_MARKETPLACE_NAMES.has(name),
        'Reserved marketplace name — see CC reserved list'
      ),
    owner: OwnerSchema,
    metadata: MetadataSchema.optional(),
    plugins: z.array(MarketplaceJsonEntrySchema),
  })
  .passthrough();

/** A parsed plugin source (discriminated union of all five forms). */
export type PluginSource = z.infer<typeof PluginSourceSchema>;

/** Bare relative-path source form (a string starting with `./`). */
export type RelativePathSource = z.infer<typeof RelativePathSourceSchema>;

/** GitHub object source form. */
export type GithubSource = z.infer<typeof GithubSourceSchema>;

/** Generic URL object source form. */
export type UrlSource = z.infer<typeof UrlSourceSchema>;

/** Git subdirectory object source form. */
export type GitSubdirSource = z.infer<typeof GitSubdirSourceSchema>;

/** npm package object source form. */
export type NpmSource = z.infer<typeof NpmSourceSchema>;

/** Plugin author contact information. */
export type Author = z.infer<typeof AuthorSchema>;

/** Marketplace owner contact information. */
export type Owner = z.infer<typeof OwnerSchema>;

/** Top-level marketplace metadata. */
export type Metadata = z.infer<typeof MetadataSchema>;

/**
 * A parsed `marketplace.json` plugin entry.
 *
 * @see {@link MarketplaceJsonEntrySchema}
 */
export type MarketplaceJsonEntry = z.infer<typeof MarketplaceJsonEntrySchema>;

/**
 * A parsed `marketplace.json` document.
 *
 * @see {@link MarketplaceJsonSchema}
 */
export type MarketplaceJson = z.infer<typeof MarketplaceJsonSchema>;
