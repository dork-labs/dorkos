import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TelemetryEventName } from '@dorkos/shared/telemetry-events';
import { TELEMETRY_REGISTRY } from '@dorkos/shared/telemetry-registry';

import { resetEventsTelemetryRateLimit } from '@/lib/telemetry/events-rate-limit';

import { EXAMPLES } from './ingest-examples';

// `@/env` reads the PostHog key when it is first imported, so set it first
// and import the route after.
let POST: (request: Request) => Promise<Response>;
beforeAll(async () => {
  vi.stubEnv('POSTHOG_PROJECT_KEY', 'phc_test_key');
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', 'https://us.i.posthog.com');
  ({ POST } = await import('../route'));
});

/** A snapshot's own fields, as a linked install sends them. */
const FIELDS = {
  agents: '6-20',
  agentsCreated7d: '1',
  rooms: '2-5',
  directChats: '2-5',
  roomPeople: '1',
  chatConnections: '1',
  connectedApps: '2-5',
  schedules: '2-5',
  beatsOn: '1',
  workQueues: '0',
  miniApps: '1',
  packages: '2-5',
  workspaces: '1',
  runtimesConfigured: ['claude-code', 'codex'],
  cloudLinked: true,
  tunnelRunning: false,
  pushOn: true,
  onboardingFinished: true,
  autonomyPreset: 'autonomy',
};

const ENVELOPE = {
  distinctId: '7c6d2b9a-9f44-4f3a-bf67-3f3aa6bbf7c4',
  timestamp: '2026-12-08T12:00:00.000Z',
  dorkosVersion: '0.147.0',
};

/** A `workspace_snapshot` with the given properties. */
function snapshot(properties: Record<string, unknown>) {
  return { event: 'workspace_snapshot', properties, ...ENVELOPE };
}

let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
  resetEventsTelemetryRateLimit();
});

afterEach(() => {
  fetchSpy.mockRestore();
});

/** POST one event; return how many the ingest accepted and what it forwarded. */
async function send(event: unknown) {
  const res = await POST(
    new Request('https://dorkos.ai/api/telemetry/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events: [event] }),
    })
  );
  const { accepted } = (await res.json()) as { accepted: number };
  const call = fetchSpy.mock.calls[0];
  const forwarded = call
    ? (JSON.parse(String((call[1] as RequestInit).body)) as {
        batch: Array<{ properties: Record<string, unknown> }>;
      })
    : null;
  return { accepted, forwarded };
}

describe('workspace_snapshot at the ingest (DOR-5072)', () => {
  it('forwards an unlinked snapshot with no $set', async () => {
    const { accepted, forwarded } = await send(
      snapshot({ ...FIELDS, $process_person_profile: false })
    );
    expect(accepted).toBe(1);
    expect(forwarded?.batch[0].properties.$process_person_profile).toBe(false);
    expect(forwarded?.batch[0].properties).not.toHaveProperty('$set');
  });

  it('forwards a snapshot that names doe, from the one shared runtime list', async () => {
    const runtimesConfigured = ['claude-code', 'doe'];
    const { accepted, forwarded } = await send(
      snapshot({ ...FIELDS, runtimesConfigured, $process_person_profile: false })
    );
    expect(accepted).toBe(1);
    expect(forwarded?.batch[0].properties.runtimesConfigured).toEqual(runtimesConfigured);
  });

  it('forwards a linked snapshot with a $set equal to its own fields', async () => {
    const { accepted, forwarded } = await send(snapshot({ ...FIELDS, $set: { ...FIELDS } }));
    expect(accepted).toBe(1);
    expect(forwarded?.batch[0].properties.$set).toEqual(FIELDS);
  });

  // Each of these is refused: dropped, counted out of `accepted`, never forwarded.
  const refused: Array<[string, Record<string, unknown>]> = [
    ['an unknown key in $set', { ...FIELDS, $set: { ...FIELDS, plan: '1' } }],
    ['$email in $set', { ...FIELDS, $set: { ...FIELDS, $email: 'kai@example.com' } }],
    ['$name in $set', { ...FIELDS, $set: { ...FIELDS, $name: 'Kai Example' } }],
    ['a free-text value in $set', { ...FIELDS, $set: { ...FIELDS, agents: 'lots' } }],
    ['a number in $set', { ...FIELDS, $set: { ...FIELDS, agents: 12 } }],
    ['a $set missing a field', { ...FIELDS, $set: { agents: FIELDS.agents } }],
    ['a $set whose values differ from the event', { ...FIELDS, $set: { ...FIELDS, rooms: '51+' } }],
    [
      '$set together with $process_person_profile: false',
      { ...FIELDS, $process_person_profile: false, $set: { ...FIELDS } },
    ],
    ['$set_once', { ...FIELDS, $set_once: { agents: '1' } }],
    ['$unset', { ...FIELDS, $unset: ['agents'] }],
    ['a $-prefixed key beside the fields', { ...FIELDS, $email: 'kai@example.com' }],
    ['a non-enum field value', { ...FIELDS, agents: 'about ten' }],
    ['a number as a field value', { ...FIELDS, agents: 12 }],
    ['a runtime named twice', { ...FIELDS, runtimesConfigured: ['codex', 'codex'] }],
  ];

  it.each(refused)('refuses %s', async (_label, properties) => {
    const { accepted, forwarded } = await send(snapshot(properties));
    expect(accepted).toBe(0);
    expect(forwarded).toBeNull();
  });
});

/**
 * Every other usage event, as the registry lists it. Read from the registry,
 * so a new usage event is covered here the moment it is registered.
 */
const OTHER_USAGE_EVENTS = TELEMETRY_REGISTRY.filter(
  (entry) => entry.channel === 'usage' && entry.name !== 'workspace_snapshot'
).map((entry) => entry.name as TelemetryEventName);

describe('every other usage event at the ingest (DOR-5002)', () => {
  it('covers each usage event the registry lists', () => {
    expect(OTHER_USAGE_EVENTS.length).toBeGreaterThan(0);
    for (const name of OTHER_USAGE_EVENTS) expect(EXAMPLES).toHaveProperty(name);
  });

  it.each(OTHER_USAGE_EVENTS)('accepts %s as it is sent', async (name) => {
    const { accepted, forwarded } = await send(EXAMPLES[name]);
    expect(accepted).toBe(1);
    expect(forwarded).not.toBeNull();
  });

  it.each(OTHER_USAGE_EVENTS)('refuses $set on %s', async (name) => {
    const example = EXAMPLES[name];
    const { accepted, forwarded } = await send({
      ...example,
      properties: { ...example.properties, $set: { agents: '1' } },
    });
    expect(accepted).toBe(0);
    expect(forwarded).toBeNull();
  });

  it.each(OTHER_USAGE_EVENTS)('refuses an unknown key on %s', async (name) => {
    const example = EXAMPLES[name];
    const { accepted, forwarded } = await send({
      ...example,
      properties: { ...example.properties, plan: 'pro' },
    });
    expect(accepted).toBe(0);
    expect(forwarded).toBeNull();
  });
});
