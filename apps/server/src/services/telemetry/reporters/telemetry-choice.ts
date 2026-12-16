/**
 * `telemetry_choice_made`: where a person turned sharing on (DOR-5002,
 * Security M1).
 *
 * Sent only when the usage channel turns ON, after the choice is saved, and
 * through the usage reporter, so the normal consent gate (the person's answer,
 * the env kill switches) decides whether it leaves. Turning sharing off sends
 * nothing at all: it is counted in a local log line only.
 *
 * Three surfaces:
 * - **card** and **settings** both save through `PATCH /api/config`. The
 *   first-run card answers for every anonymous channel in one write; Settings
 *   switches one channel at a time. {@link choiceSurfaceOf} tells them apart
 *   by that shape.
 * - **cli**: `dorkos telemetry enable` writes the settings file directly, which
 *   a running server does not see. It leaves a note beside the file
 *   (`TELEMETRY_CLI_CHOICE_FILENAME`), and the next start with sharing on
 *   reports it once and removes it ({@link reportCliChoice}).
 *
 * `regionGated` says whether this build asked for an explicit choice before
 * sharing; never which region, locale or time zone. Errors are swallowed:
 * this never blocks or fails the write it counts.
 *
 * @module services/telemetry/reporters/telemetry-choice
 */
import fs from 'node:fs';
import path from 'node:path';

import { readChannelNotice } from '@dorkos/shared/telemetry-consent';
import {
  TELEMETRY_CLI_CHOICE_FILENAME,
  type TelemetryChoiceSurface,
} from '@dorkos/shared/telemetry-product-events';

import { logger } from '../../../lib/logger.js';
import { reportUsageEvent } from './usage-reporter.js';

/** The parts of the stored `telemetry` block a choice is read from. */
export interface TelemetryChoiceState {
  userHasDecided?: boolean;
  usage?: boolean;
  channelNotice?: unknown;
}

/** Whether the person's own answer has the usage channel on. */
export function usageAnsweredOn(telemetry: TelemetryChoiceState | undefined): boolean {
  return telemetry?.userHasDecided === true && telemetry.usage === true;
}

/**
 * Whether this build asked for an explicit choice before sharing: its
 * per-build default is the explicit choice, or the card's stored record says
 * the region needed one.
 *
 * @param channelDefault - This build's per-build default.
 * @param telemetry - The stored `telemetry` block.
 */
export function choiceWasRegionGated(
  channelDefault: string,
  telemetry: TelemetryChoiceState | undefined
): boolean {
  return (
    channelDefault === 'choice' || readChannelNotice(telemetry?.channelNotice)?.informed === false
  );
}

/**
 * Which app surface a settings patch came from: the card writes all three
 * anonymous channels together, Settings one at a time.
 *
 * @param patch - The settings patch, as received.
 */
export function choiceSurfaceOf(patch: unknown): Exclude<TelemetryChoiceSurface, 'cli'> {
  const telemetry =
    typeof patch === 'object' && patch !== null
      ? (patch as { telemetry?: Record<string, unknown> }).telemetry
      : undefined;
  const all = ['install', 'heartbeat', 'usage'].every((key) => telemetry?.[key] !== undefined);
  return all ? 'card' : 'settings';
}

/** What {@link reportTelemetryChoice} compares. */
export interface TelemetryChoiceChange {
  /** The stored `telemetry` block before the write. */
  before: TelemetryChoiceState | undefined;
  /** The stored `telemetry` block after the write. */
  after: TelemetryChoiceState | undefined;
  /** Where the write came from. */
  surface: TelemetryChoiceSurface;
  /** See {@link choiceWasRegionGated}; read only when an event is sent. */
  regionGated: () => boolean;
  /**
   * The data directory, so a saved answer clears any older command-line note:
   * the app's answer replaces it, and a later start must not report it too.
   */
  dorkHome?: string;
}

/** Remove the command-line choice note, if any. Never throws. */
function clearCliChoice(dorkHome: string): void {
  try {
    fs.rmSync(path.join(dorkHome, TELEMETRY_CLI_CHOICE_FILENAME), { force: true });
  } catch {
    // Telemetry must never surface to the user.
  }
}

/**
 * Report `telemetry_choice_made` when a saved write turned the usage channel
 * on. Turning it off sends nothing; it is logged locally. Never throws.
 *
 * @param change - The block before and after, and where the write came from.
 */
export function reportTelemetryChoice(change: TelemetryChoiceChange): void {
  try {
    const was = usageAnsweredOn(change.before);
    const now = usageAnsweredOn(change.after);
    if (was === now) return;
    if (change.dorkHome) clearCliChoice(change.dorkHome);
    if (!now) {
      logger.debug('[Telemetry] Sharing turned off; nothing sent about it');
      return;
    }
    reportUsageEvent({
      event: 'telemetry_choice_made',
      properties: { surface: change.surface, regionGated: change.regionGated() },
    });
  } catch {
    // Telemetry must never fail the write it counts.
  }
}

/**
 * Report a choice `dorkos telemetry enable` left beside the settings file, once,
 * and remove the note. Call only while the usage channel is on. A note the
 * stored answer no longer bears out (sharing turned off since) is removed
 * without a report.
 *
 * @param dorkHome - The data directory holding `config.json` and the note.
 * @param answeredOn - Whether the stored answer has the usage channel on now.
 * @param regionGated - See {@link choiceWasRegionGated}.
 */
export function reportCliChoice(dorkHome: string, answeredOn: boolean, regionGated: boolean): void {
  const file = path.join(dorkHome, TELEMETRY_CLI_CHOICE_FILENAME);
  try {
    if (!fs.existsSync(file)) return;
    fs.rmSync(file, { force: true });
    if (!answeredOn) return;
    reportUsageEvent({
      event: 'telemetry_choice_made',
      properties: { surface: 'cli', regionGated },
    });
  } catch {
    // Telemetry must never surface to the user.
  }
}
