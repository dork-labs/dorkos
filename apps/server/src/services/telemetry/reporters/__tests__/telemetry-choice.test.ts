/**
 * `telemetry_choice_made` (DOR-5002, Security M1): sent only when sharing is
 * turned on, never when it is turned off, from any surface.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { TELEMETRY_CLI_CHOICE_FILENAME } from '@dorkos/shared/telemetry-product-events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DeliverTelemetry } from '../../sink/telemetry-kinds.js';
import {
  choiceSurfaceOf,
  choiceWasRegionGated,
  reportTelemetryChoice,
} from '../telemetry-choice.js';
import {
  flushUsageEvents,
  registerUsageReporter,
  shutdownUsageReporter,
} from '../usage-reporter.js';

let deliver: ReturnType<typeof vi.fn<DeliverTelemetry>>;
let dorkHome: string;

beforeEach(() => {
  dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'telemetry-choice-'));
  deliver = vi.fn<DeliverTelemetry>().mockResolvedValue(undefined);
  registerUsageReporter({
    enabled: true,
    isConsentLive: () => true,
    dorkHome,
    dorkosVersion: '0.147.0',
    deliver,
  });
});

afterEach(async () => {
  await shutdownUsageReporter();
  fs.rmSync(dorkHome, { recursive: true, force: true });
});

async function sent(): Promise<Array<{ event: string; properties: Record<string, unknown> }>> {
  await flushUsageEvents();
  return deliver.mock.calls.flatMap(([, events]) =>
    (events as Array<{ event: string; properties: Record<string, unknown> }>).map(
      ({ event, properties }) => ({ event, properties })
    )
  );
}

const OFF = { userHasDecided: true, install: false, heartbeat: false, usage: false };
const ON = { userHasDecided: true, install: true, heartbeat: true, usage: true };
const UNANSWERED = { userHasDecided: false, usage: false };

/** The patches the app sends: the card answers every channel, Settings one. */
const CARD_ON = {
  telemetry: { install: true, heartbeat: true, usage: true, userHasDecided: true },
};
const CARD_OFF = {
  telemetry: { install: false, heartbeat: false, usage: false, userHasDecided: true },
};
const SETTINGS_ON = { telemetry: { usage: true, userHasDecided: true } };
const SETTINGS_OFF = { telemetry: { usage: false, userHasDecided: true } };

describe('telemetry_choice_made', () => {
  it.each([
    ['the card', CARD_ON, 'card'],
    ['Settings', SETTINGS_ON, 'settings'],
  ])('is sent once when %s turns sharing on', async (_label, patch, surface) => {
    reportTelemetryChoice({
      before: UNANSWERED,
      after: ON,
      surface: choiceSurfaceOf(patch),
      regionGated: () => false,
    });
    expect(await sent()).toEqual([
      {
        event: 'telemetry_choice_made',
        properties: { surface, regionGated: false, $process_person_profile: false },
      },
    ]);
  });

  it.each([
    ['the card', CARD_OFF],
    ['Settings', SETTINGS_OFF],
  ])('sends nothing when %s turns sharing off', async (_label, patch) => {
    const regionGated = vi.fn(() => true);
    reportTelemetryChoice({ before: ON, after: OFF, surface: choiceSurfaceOf(patch), regionGated });
    expect(await sent()).toEqual([]);
    expect(regionGated).not.toHaveBeenCalled();
  });

  it('sends nothing when sharing is turned off from the command line', async () => {
    reportTelemetryChoice({ before: ON, after: OFF, surface: 'cli', regionGated: () => false });
    expect(await sent()).toEqual([]);
  });

  it('sends nothing for a write that leaves sharing as it was', async () => {
    reportTelemetryChoice({ before: ON, after: ON, surface: 'settings', regionGated: () => false });
    reportTelemetryChoice({ before: OFF, after: OFF, surface: 'card', regionGated: () => false });
    expect(await sent()).toEqual([]);
  });

  it('never throws, even when the region reader does', async () => {
    expect(() =>
      reportTelemetryChoice({
        before: UNANSWERED,
        after: ON,
        surface: 'card',
        regionGated: () => {
          throw new Error('boom');
        },
      })
    ).not.toThrow();
    expect(await sent()).toEqual([]);
  });
});

describe('an older command-line note', () => {
  it('is cleared by an answer saved in the app, so a later start cannot report it', async () => {
    const note = path.join(dorkHome, TELEMETRY_CLI_CHOICE_FILENAME);
    fs.writeFileSync(note, '{}\n');
    reportTelemetryChoice({
      before: ON,
      after: OFF,
      surface: 'settings',
      regionGated: () => false,
      dorkHome,
    });
    expect(fs.existsSync(note)).toBe(false);
    expect(await sent()).toEqual([]);
  });
});

describe('choiceWasRegionGated', () => {
  it('is true for a build that asks first, and never names a region', () => {
    expect(choiceWasRegionGated('choice', ON)).toBe(true);
    expect(choiceWasRegionGated('inform', ON)).toBe(false);
    expect(choiceWasRegionGated('off', undefined)).toBe(false);
  });
});
