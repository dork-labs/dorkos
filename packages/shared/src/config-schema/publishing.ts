/**
 * The `publishing` section of the user config: the copy maker's own limits
 * for a published page (spec `publish-and-share` §5.7, DOR-5405).
 *
 * DorkOS Publish states its own limits in every answer (the contract's
 * `PublishLimits`). The copy maker keeps its own, lower or equal, so a copy
 * too big is refused before anything is sent. A value here can never go
 * above {@link PUBLISHING_LIMIT_MAX}: the schema rejects it, and
 * {@link clampPublishingLimits} holds a read value to it.
 *
 * Split out of `config-schema.ts`, which composes `UserConfigSchema`. Plain
 * Zod, no OpenAPI, and no import of the contract's registered schemas.
 *
 * @module shared/config-schema/publishing
 */
import { z } from 'zod';

/** The copy maker's limits for one version of a page. */
export interface PublishingLimits {
  /** The most bytes one version may hold, all files together. */
  versionBytes: number;
  /** The most files one version may hold. */
  versionFiles: number;
}

/**
 * The highest the copy maker's limits may be set: the version limits the
 * contract's test service states (`TEST_PUBLISH_LIMITS` in
 * `packages/cloud-api/src/__tests__/support/publish-test-store.ts`; a test
 * holds the two equal). The service states its real limits in every answer
 * and refuses past them; these keep a hand-edited config from promising more
 * than it will take. They are a ceiling, not the service's word: the publish
 * capabilities (PS5) also hold a copy to the `limits` of the latest answer
 * (spec `publish-and-share` §5.7).
 */
export const PUBLISHING_LIMIT_MAX: Readonly<PublishingLimits> = Object.freeze({
  versionBytes: 1_000_000,
  versionFiles: 100,
});

/**
 * The copy maker's limits on a new install: the highest allowed.
 *
 * @alias PUBLISHING_LIMIT_MAX
 */
export const PUBLISHING_LIMIT_DEFAULTS: Readonly<PublishingLimits> = PUBLISHING_LIMIT_MAX;

/**
 * The `publishing` config section. `limits` are settings only a person may
 * change (`CONFIG_WRITE_POLICY`), within {@link PUBLISHING_LIMIT_MAX}.
 */
export const PublishingConfigSchema = z
  .object({
    limits: z
      .object({
        versionBytes: z
          .number()
          .int()
          .min(1)
          .max(PUBLISHING_LIMIT_MAX.versionBytes)
          .default(PUBLISHING_LIMIT_DEFAULTS.versionBytes),
        versionFiles: z
          .number()
          .int()
          .min(1)
          .max(PUBLISHING_LIMIT_MAX.versionFiles)
          .default(PUBLISHING_LIMIT_DEFAULTS.versionFiles),
      })
      .default(() => ({ ...PUBLISHING_LIMIT_DEFAULTS })),
  })
  .default(() => ({ limits: { ...PUBLISHING_LIMIT_DEFAULTS } }));

/** The `publishing` config section, parsed. */
export type PublishingConfig = z.infer<typeof PublishingConfigSchema>;

/**
 * One limit read from anywhere. A number is rounded down and held between 1
 * and its maximum, so a hand-written `0`, `-5` or `0.5` reads as 1, never as
 * the maximum; anything not a number reads as the default.
 *
 * @param value - The stored value, unchecked.
 * @param fallback - The default for this limit.
 * @param max - The highest this limit may be.
 */
function clampLimit(value: unknown, fallback: number, max: number): number {
  if (typeof value !== 'number') return fallback;
  if (Number.isNaN(value)) return 1;
  return Math.min(Math.max(Math.floor(value), 1), max);
}

/**
 * The copy maker's limits from a stored `publishing.limits` value, each held
 * to {@link PUBLISHING_LIMIT_MAX}. Read the limits through this, never raw: a
 * value over the maximum is clamped, one under 1 or not whole is rounded down
 * to at least 1, and a missing one or one not a number reads as its default.
 *
 * @param raw - The stored `publishing.limits` value, unchecked.
 */
export function clampPublishingLimits(raw: unknown): PublishingLimits {
  const limits = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    versionBytes: clampLimit(
      limits.versionBytes,
      PUBLISHING_LIMIT_DEFAULTS.versionBytes,
      PUBLISHING_LIMIT_MAX.versionBytes
    ),
    versionFiles: clampLimit(
      limits.versionFiles,
      PUBLISHING_LIMIT_DEFAULTS.versionFiles,
      PUBLISHING_LIMIT_MAX.versionFiles
    ),
  };
}
