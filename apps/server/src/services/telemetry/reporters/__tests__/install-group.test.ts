/**
 * The `install` group on a linked install's usage events (DOR-5009): `$groups`
 * and `$groupidentify` only while linked at flush time, at most one
 * `$groupidentify` a day, and never a space or org id.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { InstallGroupSet } from '@dorkos/shared/telemetry-group-identify';

import {
  completeAccountLink,
  getOrCreateTelemetryId,
  holdAccountLinkUntilNextLink,
  noteLinkCarriesNoTelemetryId,
  noteLinkCarriesTelemetryId,
} from '../../../../lib/identity/telemetry-id.js';
import type { DeliverTelemetry } from '../../sink/telemetry-kinds.js';
import { installGroupFacts } from '../install-group.js';
import {
  flushUsageEvents,
  registerUsageReporter,
  reportUsageEvent,
  shutdownUsageReporter,
} from '../usage-reporter.js';

const FACTS: InstallGroupSet = {
  os: 'darwin',
  arch: 'arm64',
  appVersion: '0.155.0',
  channel: 'desktop',
  runtimeKinds: ['claude-code'],
};

type Sent = { event: string; distinctId: string; properties: Record<string, unknown> };

let dorkHome: string;
/** This throwaway data folder's real usage-data id. */
let instanceId: string;
let deliver: ReturnType<typeof vi.fn<DeliverTelemetry>>;
let linked: boolean;
let facts: InstallGroupSet;
let clock: Date;

beforeEach(async () => {
  dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'install-group-'));
  instanceId = await getOrCreateTelemetryId(dorkHome);
  // The account link carried this id, as a link made with usage on does.
  await completeAccountLink(dorkHome, instanceId);
  deliver = vi.fn<DeliverTelemetry>().mockResolvedValue(undefined);
  linked = true;
  facts = { ...FACTS };
  clock = new Date('2026-12-18T10:00:00.000Z');
  registerUsageReporter({
    enabled: true,
    isConsentLive: () => true,
    isAnalyticsLinkedToAccount: () => linked,
    installGroupFacts: () => facts,
    dorkHome,
    dorkosVersion: '0.155.0',
    deliver,
    now: () => clock,
  });
});

afterEach(async () => {
  await shutdownUsageReporter();
  fs.rmSync(dorkHome, { recursive: true, force: true });
  vi.clearAllMocks();
});

/** Report one event, flush, and return what this flush handed on. */
async function flushOne(): Promise<Sent[]> {
  deliver.mockClear();
  reportUsageEvent({ event: 'session_created', properties: { runtime: 'codex' } });
  await flushUsageEvents();
  return (deliver.mock.calls[0]?.[1] ?? []) as Sent[];
}

const identifies = (batch: Sent[]) => batch.filter((e) => e.event === '$groupidentify');
const usage = (batch: Sent[]) => batch.filter((e) => e.event !== '$groupidentify');

describe('a computer linked while usage was off (DOR-5723)', () => {
  it('stays anonymous with usage on: no person, no $groups, no $groupidentify', async () => {
    // Linked and opted in now, but the link sent no id, so no marker names it.
    // Fails if the gate trusts the link alone.
    fs.rmSync(path.join(dorkHome, 'telemetry-id.linked'));
    const batch = await flushOne();
    expect(identifies(batch)).toEqual([]);
    expect(usage(batch)).toHaveLength(1);
    expect(batch[0].properties.$process_person_profile).toBe(false);
    expect(batch[0].properties).not.toHaveProperty('$groups');
  });

  it('stays anonymous through a link started and cancelled, and joins once a link completes', async () => {
    // Usage on and linked now, but no completed link carried this id yet.
    fs.rmSync(path.join(dorkHome, 'telemetry-id.linked'));

    // A link that carries the id starts, then is cancelled: its key is never saved.
    // Fails if the linked marker is written when the link starts.
    await noteLinkCarriesTelemetryId(dorkHome, instanceId);
    const cancelled = await flushOne();
    expect(identifies(cancelled)).toEqual([]);
    expect(cancelled[0].properties.$process_person_profile).toBe(false);
    expect(cancelled[0].properties).not.toHaveProperty('$groups');

    // A later link that sends no id completes: the cancelled link's id is not marked by it.
    await noteLinkCarriesNoTelemetryId(dorkHome);
    await completeAccountLink(dorkHome, undefined);
    expect((await flushOne())[0].properties.$process_person_profile).toBe(false);

    // A link that carries the id completes, its key saved: events join from now on.
    await noteLinkCarriesTelemetryId(dorkHome, instanceId);
    await completeAccountLink(dorkHome, instanceId);
    const joined = usage(await flushOne());
    expect(joined[0].properties).not.toHaveProperty('$process_person_profile');
    expect(joined[0].properties.$groups).toEqual({ install: instanceId });
  });

  it('stays anonymous after the link is turned back on in Settings, until the next link', async () => {
    // Linked with this id, then the owner turned the account link back on: the yes only
    // records the choice. Fails if the gate starts joining events before a link runs again.
    await holdAccountLinkUntilNextLink(dorkHome);
    const held = await flushOne();
    expect(identifies(held)).toEqual([]);
    expect(held[0].properties.$process_person_profile).toBe(false);
    expect(held[0].properties).not.toHaveProperty('$groups');

    // A link that carries the id starts, then is cancelled: still held. Fails if the hold
    // lifts when a link starts rather than when it completes.
    await noteLinkCarriesTelemetryId(dorkHome, instanceId);
    const started = await flushOne();
    expect(started[0].properties.$process_person_profile).toBe(false);
    expect(started[0].properties).not.toHaveProperty('$groups');

    // A later link that sends no id starts and completes: the cancelled link's pending mark
    // is not spent by it.
    await noteLinkCarriesNoTelemetryId(dorkHome);
    await completeAccountLink(dorkHome, undefined);
    expect((await flushOne())[0].properties.$process_person_profile).toBe(false);

    // A yes given while that link was pending keeps the hold through its completion.
    await noteLinkCarriesTelemetryId(dorkHome, instanceId);
    await holdAccountLinkUntilNextLink(dorkHome);
    await completeAccountLink(dorkHome, instanceId);
    expect((await flushOne())[0].properties.$process_person_profile).toBe(false);

    // The next link carries the id and completes, which spends the hold.
    await noteLinkCarriesTelemetryId(dorkHome, instanceId);
    await completeAccountLink(dorkHome, instanceId);
    const joined = await flushOne();
    expect(usage(joined)[0].properties).not.toHaveProperty('$process_person_profile');
    expect(usage(joined)[0].properties).toHaveProperty('$groups');
  });

  it('stays anonymous when the marker names an older id', async () => {
    // Fails if the gate counts the marker existing, not its id.
    await completeAccountLink(dorkHome, '00000000-0000-4000-8000-000000000000');
    const batch = await flushOne();
    expect(identifies(batch)).toEqual([]);
    expect(batch[0].properties.$process_person_profile).toBe(false);
    expect(batch[0].properties).not.toHaveProperty('$groups');
  });
});

describe('a linked install', () => {
  it('names its own install as the group on every event, with no person-profile opt-out', async () => {
    const batch = usage(await flushOne());
    expect(batch).toHaveLength(1);
    expect(batch[0].properties.$groups).toEqual({ install: instanceId });
    expect(batch[0].properties).not.toHaveProperty('$process_person_profile');
  });

  it('sends one $groupidentify with its facts the first time', async () => {
    const [identify] = identifies(await flushOne());
    expect(identify).toEqual({
      event: '$groupidentify',
      properties: { $group_type: 'install', $group_key: instanceId, $group_set: FACTS },
      distinctId: instanceId,
      timestamp: clock.toISOString(),
      dorkosVersion: '0.155.0',
    });
  });

  it('sends it at most once a day, and again only when a fact changed', async () => {
    expect(identifies(await flushOne())).toHaveLength(1);
    expect(identifies(await flushOne())).toHaveLength(0);

    facts = { ...FACTS, appVersion: '0.156.0' };
    expect(identifies(await flushOne())).toHaveLength(0); // same day

    clock = new Date('2026-12-19T10:00:00.000Z');
    const [next] = identifies(await flushOne());
    expect(next?.properties.$group_set).toEqual({ ...FACTS, appVersion: '0.156.0' });

    clock = new Date('2026-12-20T10:00:00.000Z');
    expect(identifies(await flushOne())).toHaveLength(0); // nothing changed
  });

  it('remembers across a restart that it already sent today', async () => {
    expect(identifies(await flushOne())).toHaveLength(1);
    await shutdownUsageReporter();
    registerUsageReporter({
      enabled: true,
      isConsentLive: () => true,
      isAnalyticsLinkedToAccount: () => true,
      installGroupFacts: () => ({ ...FACTS, channel: 'npm' }),
      dorkHome,
      dorkosVersion: '0.155.0',
      deliver,
      now: () => clock,
    });
    expect(identifies(await flushOne())).toHaveLength(0);
  });

  it('still groups its events when the facts cannot be read, and sends no $groupidentify', async () => {
    await shutdownUsageReporter();
    registerUsageReporter({
      enabled: true,
      isConsentLive: () => true,
      isAnalyticsLinkedToAccount: () => true,
      installGroupFacts: () => {
        throw new Error('settings not ready');
      },
      dorkHome,
      dorkosVersion: '0.155.0',
      deliver,
      now: () => clock,
    });
    const batch = await flushOne();
    expect(identifies(batch)).toHaveLength(0);
    expect(usage(batch)[0].properties.$groups).toEqual({ install: instanceId });
  });
});

describe('linked is read at flush time (M3)', () => {
  it('an unlinked install sends no group and no $groupidentify', async () => {
    linked = false;
    const batch = await flushOne();
    expect(identifies(batch)).toHaveLength(0);
    expect(batch[0].properties).not.toHaveProperty('$groups');
    expect(batch[0].properties.$process_person_profile).toBe(false);
  });

  it('unlinking stops both from the next flush, even for events queued while linked', async () => {
    expect(identifies(await flushOne())).toHaveLength(1);
    reportUsageEvent({ event: 'session_created', properties: { runtime: 'claude-code' } });
    linked = false;
    clock = new Date('2026-12-19T10:00:00.000Z');
    facts = { ...FACTS, channel: 'npm' };
    const batch = await flushOne();
    expect(batch).toHaveLength(2);
    expect(identifies(batch)).toHaveLength(0);
    for (const event of batch) {
      expect(event.properties).not.toHaveProperty('$groups');
      expect(event.properties.$process_person_profile).toBe(false);
    }
  });

  it('events queued while unlinked carry the group once linked by the flush', async () => {
    linked = false;
    reportUsageEvent({ event: 'session_created', properties: { runtime: 'claude-code' } });
    linked = true;
    const batch = usage(await flushOne());
    expect(batch).toHaveLength(2);
    for (const event of batch) expect(event.properties.$groups).toEqual({ install: instanceId });
  });
});

describe('no space or org id ever leaves', () => {
  it('names nothing but the install id, linked or not', async () => {
    const linkedBatch = await flushOne();
    linked = false;
    const unlinkedBatch = await flushOne();
    const text = JSON.stringify([...linkedBatch, ...unlinkedBatch]);
    expect(text).not.toMatch(/space|org|account/i);
    const ids = text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? [];
    expect(new Set(ids)).toEqual(new Set([instanceId]));
  });
});

describe('installGroupFacts', () => {
  const runtimes = {
    codex: { enabled: true },
    opencode: { enabled: false },
  };

  it('reads enums and a plain version', () => {
    expect(
      installGroupFacts({
        platform: 'linux',
        arch: 'x64',
        version: '0.155.0',
        channel: 'npm',
        runtimes,
        doeOn: false,
      })
    ).toEqual({
      os: 'linux',
      arch: 'x64',
      appVersion: '0.155.0',
      channel: 'npm',
      runtimeKinds: ['claude-code', 'codex'],
    });
  });

  it('names an unknown system or processor other, and leaves a dev version out', () => {
    expect(
      installGroupFacts({
        platform: 'freebsd',
        arch: 'ia32',
        version: '0.0.0-dev+abc',
        channel: 'other',
        runtimes,
        doeOn: false,
      })
    ).toEqual({
      os: 'other',
      arch: 'other',
      channel: 'other',
      runtimeKinds: ['claude-code', 'codex'],
    });
  });

  // DOR-5695: `runtimes.doe.enabled` is on by default, so the switch alone
  // named doe on every install. Only the shared "counts as on" answer does.
  it('names doe only when it counts as on', () => {
    const facts = (doeOn: boolean) =>
      installGroupFacts({
        platform: 'linux',
        arch: 'x64',
        version: '0.155.0',
        channel: 'npm',
        runtimes,
        doeOn,
      }).runtimeKinds;
    expect(facts(false)).toEqual(['claude-code', 'codex']);
    expect(facts(true)).toEqual(['claude-code', 'codex', 'doe']);
  });
});
