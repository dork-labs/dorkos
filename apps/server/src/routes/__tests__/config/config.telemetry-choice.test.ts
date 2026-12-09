/**
 * `PATCH /api/config` reports `telemetry_choice_made` once when a saved write
 * turns sharing on, naming the card or Settings, and sends nothing when one
 * turns it off (DOR-5002, Security M1).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';

import type { DeliverTelemetry } from '../../../services/telemetry/sink/telemetry-kinds.js';
import { asPerson, server, useFreshConfigApp } from './config.fixtures.js';

const personPatch = (body: object) => asPerson(request(server).patch('/api/config').send(body));

let deliver: ReturnType<typeof vi.fn<DeliverTelemetry>>;
/**
 * The usage reporter the router sees. The fixtures reset modules before each
 * test, so it is imported fresh after that, never at the top of the file.
 */
let reporter: typeof import('../../../services/telemetry/reporters/usage-reporter.js');

async function sent(): Promise<Array<{ event: string; properties: Record<string, unknown> }>> {
  await reporter.flushUsageEvents();
  return deliver.mock.calls.flatMap(([, events]) =>
    (events as Array<{ event: string; properties: Record<string, unknown> }>).map(
      ({ event, properties }) => ({ event, properties })
    )
  );
}

describe('PATCH /api/config and the sharing choice', () => {
  const tmp = useFreshConfigApp();

  beforeEach(async () => {
    deliver = vi.fn<DeliverTelemetry>().mockResolvedValue(undefined);
    reporter = await import('../../../services/telemetry/reporters/usage-reporter.js');
    reporter.registerUsageReporter({
      enabled: true,
      isConsentLive: () => true,
      dorkHome: tmp.dir,
      dorkosVersion: '0.147.0',
      deliver,
    });
  });

  afterEach(async () => {
    await reporter.shutdownUsageReporter();
  });

  it('sends one event naming the card when the card turns sharing on', async () => {
    const res = await personPatch({
      telemetry: { install: true, heartbeat: true, usage: true, userHasDecided: true },
    });
    expect(res.status).toBe(200);
    const events = await sent();
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      event: 'telemetry_choice_made',
      properties: { surface: 'card', regionGated: false, $process_person_profile: false },
    });
  });

  it('names Settings for a one-channel switch', async () => {
    await personPatch({ telemetry: { usage: true, userHasDecided: true } });
    expect((await sent()).map((e) => e.properties.surface)).toEqual(['settings']);
  });

  it.each([
    ['the card', { install: false, heartbeat: false, usage: false, userHasDecided: true }],
    ['Settings', { usage: false, userHasDecided: true }],
  ])('sends nothing when %s turns sharing off', async (_label, telemetry) => {
    await personPatch({ telemetry: { usage: true, userHasDecided: true } });
    await reporter.flushUsageEvents();
    deliver.mockClear();

    const res = await personPatch({ telemetry });
    expect(res.status).toBe(200);
    expect(await sent()).toEqual([]);
  });
});

describe('PATCH /api/config when the card turns sharing on mid-run', () => {
  const tmp = useFreshConfigApp();

  afterEach(async () => {
    await reporter.shutdownUsageReporter();
  });

  // The usual path: no consent at boot, so the reporter starts only when the
  // saved answer turns usage on, inside the same write that reports the choice.
  it('starts the channel and sends exactly one card event', async () => {
    deliver = vi.fn<DeliverTelemetry>().mockResolvedValue(undefined);
    reporter = await import('../../../services/telemetry/reporters/usage-reporter.js');
    const { startUsageChannel } =
      await import('../../../services/telemetry/reporters/usage-channel.js');
    const { configManager } = await import('../../../services/core/config-manager.js');
    startUsageChannel({
      consentedAtBoot: false,
      usageOn: () => {
        const telemetry = configManager.get('telemetry');
        return telemetry?.userHasDecided === true && telemetry.usage === true;
      },
      onChange: (listener) => configManager.onChange(listener),
      start: () =>
        reporter.registerUsageReporter({
          enabled: true,
          isConsentLive: () => true,
          dorkHome: tmp.dir,
          dorkosVersion: '0.147.0',
          deliver,
        }),
    });

    const res = await personPatch({
      telemetry: { install: true, heartbeat: true, usage: true, userHasDecided: true },
    });
    expect(res.status).toBe(200);
    expect(await sent()).toEqual([
      {
        event: 'telemetry_choice_made',
        properties: { surface: 'card', regionGated: false, $process_person_profile: false },
      },
    ]);
  });
});
