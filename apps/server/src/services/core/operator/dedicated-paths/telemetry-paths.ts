/**
 * The `telemetry.*` settings no general config door writes: `PATCH /api/config`,
 * `config_patch` and `dorkos config set` all refuse them, for every caller, the
 * operator included. Each has its own door, or the server alone records it.
 * `CONFIG_WRITE_POLICY` marks each operator-only as a second line.
 *
 * @module services/core/operator/dedicated-paths/telemetry-paths
 */
import type { ConfigWriteRefusal } from '../config-write.js';

/** The refusal code a general config write answers a `telemetry.channelNotice` patch with. */
export const SERVER_RECORDED_SETTING_CODE = 'SERVER_RECORDED_SETTING';

/** The sentence that refusal carries. */
const SERVER_RECORDED_SETTING_MESSAGE =
  'DorkOS records this itself when it shows the sharing notice. DorkOS changed nothing.';

/** The refusal code a general config write answers a `telemetry.destinations` patch with. */
export const USE_TELEMETRY_DESTINATIONS_API_CODE = 'USE_TELEMETRY_DESTINATIONS_API';

/** The sentence that refusal carries. */
const USE_TELEMETRY_DESTINATIONS_API_MESSAGE =
  'Change where usage data goes in Settings, under Privacy. DorkOS changed nothing.';

/** The refusal code a general config write answers an account-link yes with. */
export const USE_ACCOUNT_LINK_SETTING_CODE = 'USE_ACCOUNT_LINK_SETTING';

/** The sentence that refusal carries. */
const USE_ACCOUNT_LINK_SETTING_MESSAGE =
  'Turn on linking usage data in Settings › Privacy & data. DorkOS changed nothing.';

/** The member of `telemetry` that holds the account-link choice. */
const ACCOUNT_LINK_KEY = 'linkAnalyticsToAccount';

/** A plain object, or `undefined`. */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Every value a config patch writes at `telemetry.<key>` or below it, nested
 * or dotted. Empty when the patch never names it.
 *
 * @param patch - The raw patch a caller supplied.
 * @param key - The member of `telemetry`.
 */
function telemetryKeyValues(patch: unknown, key: string): unknown[] {
  const record = asRecord(patch);
  if (!record) return [];
  const dotted = `telemetry.${key}`;
  const values: unknown[] = [];
  for (const name of Object.keys(record)) {
    // A deeper dotted path writes inside the leaf, which is never a plain `false`.
    if (name === dotted) values.push(record[name]);
    else if (name.startsWith(`${dotted}.`)) values.push({ [name]: record[name] });
  }
  const telemetry = asRecord(record.telemetry);
  if (telemetry && Object.hasOwn(telemetry, key)) values.push(telemetry[key]);
  return values;
}

/** One refusal of a dedicated telemetry setting. */
function refusal(code: string, message: string, path: string): ConfigWriteRefusal {
  return { status: 400, code, error: message, message, paths: [path] };
}

/**
 * Refuse the `telemetry.*` settings only their own doors may write.
 *
 * @param requested - The raw patch a caller supplied.
 */
export function refuseTelemetryConfigPaths(requested: unknown): ConfigWriteRefusal | undefined {
  // The record that the per-build telemetry notice or card was shown (ADR
  // 261122-133041, DOR-4999) is written by the server alone, when it shows one
  // to a person. A record nobody was shown would stand in for an answer nobody gave.
  if (telemetryKeyValues(requested, 'channelNotice').length > 0) {
    return refusal(
      SERVER_RECORDED_SETTING_CODE,
      SERVER_RECORDED_SETTING_MESSAGE,
      'telemetry.channelNotice'
    );
  }

  // Where usage data goes and the keys for it (DOR-5000) are written only by
  // the destination doors on `/api/telemetry-destinations`, behind the
  // front-door bar and "Confirm it's you", which keep secrets out of config.
  if (telemetryKeyValues(requested, 'destinations').length > 0) {
    return refusal(
      USE_TELEMETRY_DESTINATIONS_API_CODE,
      USE_TELEMETRY_DESTINATIONS_API_MESSAGE,
      'telemetry.destinations'
    );
  }

  // The account link (DOR-5723). A "no" (`false`) stays open here: it only
  // turns sharing down, and the first-run cards write it. Anything else would
  // turn a stored no back on, so only the owner's door on
  // `/api/telemetry-account-link` writes it, behind the front-door bar and
  // "Confirm it's you".
  if (telemetryKeyValues(requested, ACCOUNT_LINK_KEY).some((value) => value !== false)) {
    return refusal(
      USE_ACCOUNT_LINK_SETTING_CODE,
      USE_ACCOUNT_LINK_SETTING_MESSAGE,
      `telemetry.${ACCOUNT_LINK_KEY}`
    );
  }
}
