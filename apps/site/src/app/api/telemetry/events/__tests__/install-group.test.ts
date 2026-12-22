/**
 * The `install` group at the ingest (DOR-5009): `$groups` on a linked install's
 * usage events, and `$groupidentify` with the install's facts. Every refusal
 * is dropped, counted out of `accepted`, and never forwarded.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { TELEMETRY_REGISTRY, isTelemetryIngestEventName } from '@dorkos/shared/telemetry-registry';

import { resetEventsTelemetryRateLimit } from '@/lib/telemetry/events-rate-limit';

import { envelope, EXAMPLES } from './ingest-examples';

// `@/env` reads the PostHog key when it is first imported, so set it first
// and import the route after.
let POST: (request: Request) => Promise<Response>;
beforeAll(async () => {
  vi.stubEnv('POSTHOG_PROJECT_KEY', 'phc_test_key');
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', 'https://us.i.posthog.com');
  ({ POST } = await import('../route'));
});

const OTHER_ID = '0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8';

let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
  resetEventsTelemetryRateLimit();
});

afterEach(() => {
  fetchSpy.mockRestore();
});

type Forwarded = { batch: Array<{ event: string; properties: Record<string, unknown> }> };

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
  const forwarded = call ? (JSON.parse(String((call[1] as RequestInit).body)) as Forwarded) : null;
  return { accepted, forwarded };
}

/** An example's properties with the anonymous marker taken off (a linked send). */
function linkedProperties(name: keyof typeof EXAMPLES): Record<string, unknown> {
  const properties: Record<string, unknown> = { ...EXAMPLES[name].properties };
  delete properties.$process_person_profile;
  return properties;
}

/** Usage events, read from the registry, so a new one is covered the moment it lands. */
const USAGE_EVENTS = TELEMETRY_REGISTRY.filter(
  (entry) => entry.channel === 'usage' && entry.name !== '$groupidentify'
).map((entry) => entry.name as keyof typeof EXAMPLES);

/** Every other event this ingest takes: crashes and AI run data. */
const NON_USAGE_EVENTS = TELEMETRY_REGISTRY.filter(
  (entry) => isTelemetryIngestEventName(entry.name) && entry.channel !== 'usage'
).map((entry) => entry.name as keyof typeof EXAMPLES);

describe('$groups on a usage event (M1)', () => {
  it('covers usage events and the other events', () => {
    expect(USAGE_EVENTS.length).toBeGreaterThan(20);
    expect(NON_USAGE_EVENTS).toEqual(
      expect.arrayContaining(['$exception', '$ai_generation', '$ai_trace', '$ai_span'])
    );
  });

  it.each(USAGE_EVENTS)('accepts %s naming its own install', async (name) => {
    const properties = { ...linkedProperties(name), $groups: { install: envelope.distinctId } };
    const { accepted, forwarded } = await send({ ...EXAMPLES[name], properties });
    expect(accepted).toBe(1);
    expect(forwarded?.batch[0].properties.$groups).toEqual({ install: envelope.distinctId });
  });

  const refusedGroups: Array<[string, (p: Record<string, unknown>) => Record<string, unknown>]> = [
    [
      'beside $process_person_profile: false',
      (p) => ({ ...p, $process_person_profile: false, $groups: { install: envelope.distinctId } }),
    ],
    ['naming another install', (p) => ({ ...p, $groups: { install: OTHER_ID } })],
    [
      'with a space key',
      (p) => ({ ...p, $groups: { install: envelope.distinctId, space: OTHER_ID } }),
    ],
    [
      'with an org key',
      (p) => ({ ...p, $groups: { install: envelope.distinctId, org: OTHER_ID } }),
    ],
    ['with only an org key', (p) => ({ ...p, $groups: { org: OTHER_ID } })],
    ['that is empty', (p) => ({ ...p, $groups: {} })],
    ['with a non-id value', (p) => ({ ...p, $groups: { install: 'my-macbook' } })],
    ['as a string', (p) => ({ ...p, $groups: envelope.distinctId })],
  ];

  for (const [label, change] of refusedGroups) {
    it.each(USAGE_EVENTS)(`refuses $groups ${label} on %s`, async (name) => {
      const { accepted, forwarded } = await send({
        ...EXAMPLES[name],
        properties: change(linkedProperties(name)),
      });
      expect(accepted).toBe(0);
      expect(forwarded).toBeNull();
    });
  }

  it.each(NON_USAGE_EVENTS)('refuses $groups on %s', async (name) => {
    const example = EXAMPLES[name];
    const { accepted, forwarded } = await send({
      ...example,
      properties: { ...example.properties, $groups: { install: envelope.distinctId } },
    });
    expect(accepted).toBe(0);
    expect(forwarded).toBeNull();
  });
});

describe('$groupidentify (M2)', () => {
  const identify = EXAMPLES.$groupidentify;
  const groupSet = identify.properties.$group_set;

  it('forwards the install facts as a $group_set rebuilt from the checked fields', async () => {
    const { accepted, forwarded } = await send(identify);
    expect(accepted).toBe(1);
    const sent = forwarded?.batch[0];
    expect(sent?.event).toBe('$groupidentify');
    expect(sent?.properties.$group_type).toBe('install');
    expect(sent?.properties.$group_key).toBe(envelope.distinctId);
    expect(sent?.properties.$group_set).toEqual(groupSet);
    expect(Object.keys(sent?.properties ?? {}).sort()).toEqual(
      [
        '$geoip_disable',
        '$group_key',
        '$group_set',
        '$group_type',
        '$ip',
        '$lib',
        'dorkos_version',
      ].sort()
    );
  });

  it('accepts a dev build that leaves the version out', async () => {
    const rest: Record<string, unknown> = { ...groupSet };
    delete rest.appVersion;
    const { accepted } = await send({
      ...identify,
      properties: { ...identify.properties, $group_set: rest },
    });
    expect(accepted).toBe(1);
  });

  const refused: Array<[string, Record<string, unknown>]> = [
    ['another group type', { ...identify.properties, $group_type: 'org' }],
    ['a space group type', { ...identify.properties, $group_type: 'space' }],
    ['a key that is not the distinctId', { ...identify.properties, $group_key: OTHER_ID }],
    ['a key that is not an id', { ...identify.properties, $group_key: 'my-macbook' }],
    ['$set beside it', { ...identify.properties, $set: { os: 'darwin' } }],
    ['$set_once beside it', { ...identify.properties, $set_once: { os: 'darwin' } }],
    [
      '$process_person_profile beside it',
      { ...identify.properties, $process_person_profile: false },
    ],
    ['$groups beside it', { ...identify.properties, $groups: { install: envelope.distinctId } }],
    ['an unknown key beside it', { ...identify.properties, plan: 'pro' }],
    ['no $group_set', { $group_type: 'install', $group_key: envelope.distinctId }],
    [
      'a space id in $group_set',
      { ...identify.properties, $group_set: { ...groupSet, spaceId: OTHER_ID } },
    ],
    [
      'an org id in $group_set',
      { ...identify.properties, $group_set: { ...groupSet, orgId: OTHER_ID } },
    ],
    [
      '$name in $group_set',
      { ...identify.properties, $group_set: { ...groupSet, name: 'Kai Example' } },
    ],
    [
      'a free-text os',
      { ...identify.properties, $group_set: { ...groupSet, os: 'Kai’s MacBook' } },
    ],
    ['an unknown arch', { ...identify.properties, $group_set: { ...groupSet, arch: 'ia32' } }],
    [
      'a pre-release version',
      { ...identify.properties, $group_set: { ...groupSet, appVersion: '0.144.0-beta.1' } },
    ],
    [
      'a version with a newline',
      { ...identify.properties, $group_set: { ...groupSet, appVersion: '0.144.0\n' } },
    ],
    [
      'a v-prefixed version',
      { ...identify.properties, $group_set: { ...groupSet, appVersion: 'v0.144.0' } },
    ],
    [
      'an unknown channel',
      { ...identify.properties, $group_set: { ...groupSet, channel: 'beta' } },
    ],
    [
      'an unknown runtime',
      { ...identify.properties, $group_set: { ...groupSet, runtimeKinds: ['gpt-agent'] } },
    ],
    [
      'a runtime twice',
      { ...identify.properties, $group_set: { ...groupSet, runtimeKinds: ['codex', 'codex'] } },
    ],
    [
      'runtimes as a count',
      { ...identify.properties, $group_set: { ...groupSet, runtimeKinds: 2 } },
    ],
    ['a missing fact', { ...identify.properties, $group_set: { os: 'darwin', arch: 'arm64' } }],
  ];

  it.each(refused)('refuses %s', async (_label, properties) => {
    const { accepted, forwarded } = await send({ ...identify, properties });
    expect(accepted).toBe(0);
    expect(forwarded).toBeNull();
  });

  it('refuses a $groupidentify whose distinctId is another install', async () => {
    const { accepted } = await send({ ...identify, distinctId: OTHER_ID });
    expect(accepted).toBe(0);
  });
});
