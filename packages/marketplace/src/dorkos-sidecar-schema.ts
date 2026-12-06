/**
 * @dorkos/marketplace — Sidecar schema for DorkOS marketplace extensions.
 *
 * The sidecar lives at `.claude-plugin/dorkos.json` next to `marketplace.json`.
 * It is indexed by plugin name and holds DorkOS-specific metadata that cannot
 * live inline in `marketplace.json` because Claude Code enforces
 * `additionalProperties: false` on plugin entries (see
 * `research/20260407_cc_validator_empirical_verify.md`).
 *
 * The sidecar is always optional — if it doesn't exist, merged entries have
 * `dorkos: undefined`. See `merge-marketplace.ts` for the drift handling
 * rules (orphan plugins, missing sidecars).
 *
 * Browser-safe — imports `zod` only. No Node.js dependencies.
 *
 * @module @dorkos/marketplace/dorkos-sidecar-schema
 */

import { z } from 'zod';
import { MarketplaceCategorySchema } from './categories.js';

/**
 * Pricing metadata for a plugin. Always optional — plugins default to free
 * when the `pricing` field is absent. Added as a forward-compatibility hook
 * for future paid packages; the marketplace-05 spec lands this field but all
 * seed plugins are `{ model: 'free' }` at launch.
 */
export const PricingSchema = z.object({
  model: z.enum(['free', 'paid', 'freemium', 'byo-license']),
  priceUsd: z.number().nonnegative().optional(),
  billingPeriod: z.enum(['one-time', 'monthly', 'yearly']).optional(),
  trialDays: z.number().int().nonnegative().optional(),
});

/** The longest security-release summary a marketplace may write (DOR-3069). */
export const SECURITY_SUMMARY_MAX = 200;

/** A strict semver version, the shape `dorkosMinVersion` takes. */
const SEMVER_RE = /^\d+\.\d+\.\d+(-[\w.]+)?(\+[\w.]+)?$/;

/**
 * Semver 2.0.0 exactly (semver.org's own pattern): no leading zeros, no empty
 * or underscored pre-release parts. A security release must be a version the
 * update check can order, or comparing it would fail the whole check.
 */
const STRICT_SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

/**
 * One release the marketplace marks as a security fix (DOR-3069). DorkOS
 * tells a person whose installed copy is older than this version, and the
 * update it offers reaches it, more loudly than for an ordinary update. The
 * mark only changes how DorkOS tells the person: the update itself still
 * goes through the same approval as any other.
 */
export const SecurityReleaseSchema = z.object({
  /** The release that carries the fix. */
  version: z.string().max(64).regex(STRICT_SEMVER_RE),
  /**
   * One plain sentence on what the fix protects against. DorkOS shows it as
   * plain text, labelled as the marketplace's own words, never as markdown.
   */
  summary: z.string().min(1).max(SECURITY_SUMMARY_MAX).optional(),
});

/**
 * Per-plugin DorkOS extension metadata. All fields are optional so DorkOS
 * can treat plugins that lack a sidecar entry as default `plugin` type with
 * no extensions. The marketplace client and install pipeline both tolerate
 * a missing `dorkos` value on a merged entry.
 */
export const DorkosEntrySchema = z.object({
  /** DorkOS package type discriminator. Defaults to `plugin` when absent. */
  type: z.enum(['agent', 'plugin', 'skill-pack', 'adapter', 'shape']).optional(),
  /**
   * Adapter type identifier, mirroring the package manifest's `adapterType`
   * (see `AdapterManifestSchema` in `manifest-schema.ts`). Browse aggregation
   * reads only `marketplace.json` + this sidecar — it never clones the package
   * to parse its manifest — so an adapter package that wants to be
   * discoverable by its adapter type (notably connectors, the well-known
   * `CONNECTOR_ADAPTER_TYPE` value) must repeat it here. Meaningful only when
   * `type` is `adapter`; ignored otherwise.
   */
  adapterType: z.string().min(1).max(64).optional(),
  /**
   * Human-readable display name shown in browse and creation UIs. Absent → the
   * UI humanizes the kebab-case `name`, so an agent package never presents its
   * raw slug on a card.
   */
  displayName: z.string().max(128).optional(),
  /** Layer/content categories the plugin contributes to. */
  layers: z
    .array(
      z.enum([
        'skills',
        'tasks',
        'commands',
        'hooks',
        'extensions',
        'adapters',
        'mcp-servers',
        'lsp-servers',
        'agents',
      ])
    )
    .optional(),
  /**
   * Dependency declarations, each of the form
   * `<type>:<name>[@<version-range>]`. The five dependency types mirror the
   * DorkOS package types (the `shape:` prefix lets a Shape compose other
   * Shapes into shape sets — parity with `DependencyDeclarationSchema` in
   * `manifest-schema.ts`).
   */
  requires: z
    .array(
      z
        .string()
        .regex(/^(adapter|plugin|skill-pack|agent|shape):[a-z][a-z0-9-]*([@][\w.~^>=<!*-]+)?$/)
    )
    .optional(),
  /**
   * Controlled multi-membership categories (ADR-0236 sidecar field; not
   * CC-native — Claude Code's strict validator would reject a plural
   * `categories` key inline, so it rides the sidecar). Deduplicated,
   * max 4 to keep browse facets meaningful. The first element is the
   * package's primary category and SHOULD equal the CC-inline singular
   * `category` (validator enforces coherence).
   */
  categories: z
    .array(MarketplaceCategorySchema)
    .max(4)
    .refine((c) => new Set(c).size === c.length, 'categories must be unique')
    .optional(),
  /** Whether to feature the plugin in browse UI. */
  featured: z.boolean().optional(),
  /** Icon emoji or identifier surfaced in browse UI. */
  icon: z.string().max(64).optional(),
  /** Minimum DorkOS semver version the plugin requires. */
  dorkosMinVersion: z.string().regex(SEMVER_RE).optional(),
  /** Pricing metadata (free, paid, freemium, or bring-your-own-license). */
  pricing: PricingSchema.optional(),
  /**
   * Releases of this plugin that fix a security problem (DOR-3069), in any
   * order. Strict here, so a validator names a bad entry; DorkOS itself reads
   * a fetched sidecar with `parseDorkosSidecar(raw, { lenient: true })`,
   * which drops a bad entry rather than the whole sidecar.
   */
  securityReleases: z.array(SecurityReleaseSchema).max(100).optional(),
});

/**
 * The full sidecar document. Plugin entries are indexed by plugin name,
 * matching the `name` field in `marketplace.json`. `schemaVersion` is a
 * strict literal `1` so future breaking changes require an explicit bump.
 */
export const DorkosSidecarSchema = z.object({
  $schema: z.string().optional(),
  schemaVersion: z.literal(1),
  plugins: z.record(z.string(), DorkosEntrySchema),
});

/** Pricing metadata for a plugin. */
export type Pricing = z.infer<typeof PricingSchema>;

/** One release marked as a security fix. */
export type SecurityRelease = z.infer<typeof SecurityReleaseSchema>;

/** Per-plugin DorkOS extension metadata. */
export type DorkosEntry = z.infer<typeof DorkosEntrySchema>;

/** A parsed `dorkos.json` sidecar document. */
export type DorkosSidecar = z.infer<typeof DorkosSidecarSchema>;
