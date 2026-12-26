/**
 * Marketplace telemetry reporter — hands install events to the telemetry
 * dispatcher (`services/telemetry/sink`), which sends them to dorkos.ai or
 * wherever the operator pointed telemetry.
 *
 * Registered once at server startup for the Tier 1 install channel
 * (`config.telemetry.install`, anonymous, opt-in, default false; ADR
 * 260713-143958). Uses the existing `registerTelemetryReporter` hook from
 * services/marketplace/telemetry/telemetry-hook.ts.
 *
 * Privacy contract: see https://dorkos.ai/marketplace/privacy
 *
 * @module services/marketplace/telemetry/telemetry-reporter
 */

import { createHash } from 'node:crypto';
import {
  HASHED_INSTALL_NAME_HEX_LENGTH,
  HASHED_INSTALL_NAME_PREFIX,
  MAX_INSTALL_NAME_LEN,
  type InstallTelemetryEvent,
  type InstallTelemetryPackageType,
} from '@dorkos/shared/marketplace-install-telemetry';
import { bucketDuration } from '@dorkos/shared/telemetry-snapshot';
import { checkTelemetryPayload, formatTelemetryDrop } from '@dorkos/shared/telemetry-registry';
import {
  getOrCreateTelemetryId,
  sendUnderTelemetryId,
} from '../../../lib/identity/telemetry-id.js';
import type { DeliverTelemetry } from '../../telemetry/sink/telemetry-kinds.js';
import {
  DIRECT_SOURCE_LABEL,
  LOCAL_PACKAGE_LABEL,
  UNRESOLVED_PACKAGE_LABEL,
} from './install-event.js';
import {
  registerTelemetryReporter,
  type InstallEvent,
  type TelemetryReporter,
} from './telemetry-hook.js';

/** Sent in place of a package or marketplace name longer than the site accepts. */
const TOO_LONG_NAME_LABEL = '<too-long>';

/** `name` when the site accepts its length, else {@link TOO_LONG_NAME_LABEL}. */
function fitName(name: string): string {
  return name.length > 0 && name.length <= MAX_INSTALL_NAME_LEN ? name : TOO_LONG_NAME_LABEL;
}

/** Fixed placeholders: they say nothing about the package, so they are sent as they are. */
const PLACEHOLDER_NAMES: ReadonlySet<string> = new Set([
  DIRECT_SOURCE_LABEL,
  LOCAL_PACKAGE_LABEL,
  UNRESOLVED_PACKAGE_LABEL,
]);

/**
 * A stable one-way hash of a package or marketplace name: `h:` and the first
 * 16 hex characters of its SHA-256.
 *
 * Unsalted on purpose. The hash exists so the name cannot be read off a row,
 * while repeat installs of one package still count together across computers.
 * A salt kept on this computer would split those counts per machine, and a
 * salt in this public code would add nothing. What it cannot do is hide a name
 * someone already guesses: hashing the guess confirms it. That is the honest
 * limit, and the public telemetry and marketplace privacy pages say so.
 *
 * @param name - The name as the install knew it.
 */
function hashInstallName(name: string): string {
  const digest = createHash('sha256').update(name, 'utf8').digest('hex');
  return HASHED_INSTALL_NAME_PREFIX + digest.slice(0, HASHED_INSTALL_NAME_HEX_LENGTH);
}

/**
 * The name to send: as written when it came from a public marketplace DorkOS
 * ships with or is a fixed placeholder, hashed otherwise (DOR-4993).
 */
function wireName(name: string, fromPublicMarketplace: boolean): string {
  if (fromPublicMarketplace || PLACEHOLDER_NAMES.has(name)) return fitName(name);
  return hashInstallName(name);
}

/**
 * The wire-format payload sent to the dorkos.ai telemetry endpoint.
 *
 * Mirrors {@link InstallEvent} (which is already PII-free by construction)
 * and adds two server-supplied fields: a stable per-machine `installId` and
 * the running `dorkosVersion`. The site route validates it against
 * `InstallTelemetryEventSchema` from `@dorkos/shared/marketplace-install-telemetry`,
 * and the reporter's test parses this payload against that same schema.
 */
export interface TelemetryPayload {
  packageName: string;
  marketplace: string;
  /**
   * The site's list, not the marketplace's: {@link buildPayload} assigns the
   * marketplace `PackageType` here, so a package type the site would refuse
   * fails to compile.
   */
  type: InstallTelemetryPackageType;
  outcome: InstallEvent['outcome'];
  /** How long the install took, as a range (DOR-5655). */
  duration: InstallTelemetryEvent['duration'];
  errorCode?: string;
  installId: string;
  dorkosVersion: string;
  sourceType: InstallEvent['sourceType'];
}

/** Read live consent; a reader that throws counts as no. */
function readLiveConsent(isConsentLive: () => boolean): boolean {
  try {
    return isConsentLive();
  } catch {
    return false;
  }
}

/** Options for {@link registerDorkosCommunityTelemetry}. */
export interface DorkosCommunityTelemetryOptions {
  /**
   * The final send decision for the install channel at boot. Must already fold
   * in `config.telemetry.install`, the env kill switch (via
   * `resolveTier1ChannelConsent`), and the Tier 1 notice-before-first-send gate
   * (`hasTier1SendGate`) at the call site.
   */
  consent: boolean;
  /**
   * Live consent, read right before each send: the `telemetry.install` setting
   * through the env kill switch, as it is NOW. `consent` is only the boot-time
   * snapshot, so without this turning the channel off mid-run would keep it
   * sending until the next restart (DOR-4406). A reader that throws counts as
   * no. Required, so no caller can leave it out.
   */
  isConsentLive: () => boolean;
  /** The resolved dorkHome path, where the usage-data id (`lib/identity/telemetry-id`) lives. */
  dorkHome: string;
  /** The current DorkOS version string. */
  dorkosVersion: string;
  /** When true, print the failing field paths of a payload the registry refuses. */
  debug: boolean;
  /**
   * Where events go: the telemetry dispatcher (`deliverTelemetry`), which the
   * startup step passes in, or a double in tests.
   */
  deliver: DeliverTelemetry;
}

/**
 * Register the install telemetry reporter for the lifetime of the server.
 *
 * No-op when `consent` is false; each event re-checks `isConsentLive` right
 * before it is sent. Reads or makes the usage-data id stored in dorkHome
 * — this is per-machine, not per-user, and never sent with PII.
 *
 * In debug mode (`DORKOS_TELEMETRY_DEBUG`), the dispatcher prints each install
 * event instead of sending it. A payload that fails the telemetry registry's
 * check is not sent; debug mode prints its failing field paths.
 *
 * @param options - Consent, identity, and debug inputs.
 */
export function registerDorkosCommunityTelemetry(options: DorkosCommunityTelemetryOptions): void {
  const { consent, isConsentLive, dorkHome, dorkosVersion, debug } = options;
  const { deliver } = options;
  if (!consent) return;

  const reporter: TelemetryReporter = async (event) => {
    const installId = await getOrCreateTelemetryId(dorkHome);
    const payload = buildPayload(event, installId, dorkosVersion);
    // The registry check (DOR-5001): a payload the site would refuse is
    // dropped and counted here instead, never sent.
    const printDrop = (paths: string[]): void => {
      process.stderr.write(
        `[Telemetry] DORKOS_TELEMETRY_DEBUG: ${formatTelemetryDrop('package_installed', paths)}\n`
      );
    };
    const checked = checkTelemetryPayload(
      'package_installed',
      payload,
      debug ? printDrop : undefined
    );
    if (!checked) return;
    // A forget waits for a send under way, and this waits for a forget that is asking.
    await sendUnderTelemetryId(installId, async () => {
      // Read right before the send: a person may have said no since boot.
      if (readLiveConsent(isConsentLive)) await deliver('install', [checked]);
    });
  };

  registerTelemetryReporter(reporter);
}

/**
 * Build the wire-format payload from an {@link InstallEvent}.
 *
 * What may be sent is decided upstream, in `buildInstallEvent`. This makes the
 * last two cuts at the wire. Names that are not from a public marketplace
 * DorkOS ships with (`event.fromPublicMarketplace`, decided by name and address
 * in `buildInstallEvent`) leave hashed ({@link hashInstallName}): a private
 * marketplace's package and marketplace names, and a direct-link package's
 * name, can say what someone is building. Then it fits the event to what the
 * site accepts, so it is counted rather than refused: a public name over the length cap
 * becomes `<too-long>`, and the duration leaves as its range (`bucketDuration`). `errorCode` is only
 * included when present so successful events stay slim.
 *
 * @param event - The terminal install event reported by the installer.
 * @param installId - The stable per-machine UUID stored in dorkHome.
 * @param dorkosVersion - The current DorkOS version string.
 */
export function buildPayload(
  event: InstallEvent,
  installId: string,
  dorkosVersion: string
): TelemetryPayload {
  return {
    packageName: wireName(event.packageName, event.fromPublicMarketplace),
    marketplace: wireName(event.marketplace, event.fromPublicMarketplace),
    type: event.type,
    outcome: event.outcome,
    duration: bucketDuration(event.durationMs),
    ...(event.errorCode !== undefined && { errorCode: event.errorCode }),
    installId,
    dorkosVersion,
    sourceType: event.sourceType,
  };
}
