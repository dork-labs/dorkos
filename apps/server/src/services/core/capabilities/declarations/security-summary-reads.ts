/**
 * The check that marks a marketplace read carrying a security fix's summary, for
 * `DORKOS_TOOL_READS` (`../dorkos-tool-reads.ts`). Split out of that file so it stays under the
 * line limit.
 *
 * @module services/core/capabilities/declarations/security-summary-reads
 */
import type { ReturnsOutsideText } from '../dorkos-tool-reads.js';

/**
 * Whether any entry under any of `keys` carries a security fix with a
 * marketplace's summary, its own or under `update` (DOR-3069): those are the
 * marketplace's words, whichever marketplace the package came from.
 */
export const anySecuritySummary =
  (...keys: string[]): ReturnsOutsideText =>
  (returned) =>
    keys.some((key) => {
      const entries = (returned as Record<string, unknown> | null)?.[key];
      return (
        Array.isArray(entries) &&
        entries.some((entry: { securityFixes?: unknown; update?: { securityFixes?: unknown } }) => {
          const fixes = entry?.securityFixes ?? entry?.update?.securityFixes;
          return Array.isArray(fixes) && fixes.some((fix) => typeof fix?.summary === 'string');
        })
      );
    });
