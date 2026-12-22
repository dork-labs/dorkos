/**
 * @vitest-environment node
 */
import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { migrateCurrentSchema } from '@/db/__tests__/migrate-current-schema';
import { createPGliteTemplate, type PGliteTemplate } from '@/db/__tests__/pglite-template';
import * as schema from '@/db/schema';
// The real env object, set per test: it is a plain object parsed once at import.
import { env } from '@/env';

import { forgetTelemetryInstall } from '../forget';

const ID = '7c6d2b9a-9f44-4f3a-bf67-3f3aa6bbf7c4';
const OTHER_ID = '0b3f1e8c-2d4a-4c6e-9f10-aabbccddeeff';
const FORGET_KEY = 'phx_test_fake';
const PERSONS = 'https://us.posthog.com/api/projects/4242/persons';
// The job's timings, spelled out so a change to them fails here on purpose.
const FORGET_INGEST_WAIT_MS = 10_000;
const FORGET_POLL_ATTEMPTS = 8;
const FORGET_JOB_BUDGET_MS = 55_000;
type ForgetDb = NonNullable<NonNullable<Parameters<typeof forgetTelemetryInstall>[1]>['db']>;
const instant = async (): Promise<void> => {};

type Person = { distinct_ids: string[]; is_identified?: boolean; properties?: unknown };

/**
 * A fake PostHog: each persons lookup answers the next entry of `lookups` (the
 * last one repeats), capture and bulk_delete answer `ok`. A person given no
 * `properties` key has none (`{}`), as PostHog answers for a fresh person.
 */
function fakePostHog(lookups: Person[][], opts: { deleteOk?: boolean } = {}) {
  let lookup = 0;
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.startsWith(`${PERSONS}/?distinct_id=`)) {
      const results = lookups[Math.min(lookup, lookups.length - 1)].map((person) =>
        'properties' in person ? person : { ...person, properties: {} }
      );
      lookup += 1;
      return Response.json({ results });
    }
    if (url === `${PERSONS}/bulk_delete/`) {
      return new Response(null, { status: opts.deleteOk === false ? 500 : 202 });
    }
    if (url === 'https://us.i.posthog.com/batch/') return new Response(null, { status: 200 });
    throw new Error(`unexpected fetch ${url}`);
  });
}

/** Every call the fake saw, as `[url, init]`. */
function calls(spy: ReturnType<typeof fakePostHog>): Array<[string, RequestInit | undefined]> {
  return spy.mock.calls.map(([input, init]) => [String(input), init as RequestInit | undefined]);
}

function deleteCalls(spy: ReturnType<typeof fakePostHog>) {
  return calls(spy).filter(([url]) => url.endsWith('/bulk_delete/'));
}

let info: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // No database unless a test hands one in: the own-rows step fails quietly.
  vi.stubEnv('DATABASE_URL', '');
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
  env.POSTHOG_PROJECT_KEY = 'phc_test_fake';
  env.POSTHOG_FORGET_API_KEY = FORGET_KEY;
  env.POSTHOG_PROJECT_ID = '4242';
  env.NEXT_PUBLIC_POSTHOG_HOST = 'https://us.i.posthog.com';
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('forgetTelemetryInstall', () => {
  it('does nothing when the forget key is unset', async () => {
    env.POSTHOG_FORGET_API_KEY = undefined;
    const spy = fakePostHog([[]]);
    expect(await forgetTelemetryInstall(ID, { sleep: instant })).toBe('unconfigured');
    expect(spy).not.toHaveBeenCalled();
  });

  it('never deletes a merged person (more than one distinct id)', async () => {
    const spy = fakePostHog([[{ distinct_ids: [ID, OTHER_ID] }]]);
    expect(await forgetTelemetryInstall(ID, { sleep: instant })).toBe('merged_skip');
    expect(deleteCalls(spy)).toHaveLength(0);
  });

  it('deletes a one-id person with exactly that id and its events', async () => {
    const spy = fakePostHog([[{ distinct_ids: [ID] }]]);
    expect(await forgetTelemetryInstall(ID, { sleep: instant })).toBe('deleted_queued');

    const deletes = deleteCalls(spy);
    expect(deletes).toHaveLength(1);
    const [, init] = deletes[0];
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ distinct_ids: [ID], delete_events: true });
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${FORGET_KEY}`);
  });

  it('looks up with the forget key and the id', async () => {
    const spy = fakePostHog([[{ distinct_ids: [ID] }]]);
    await forgetTelemetryInstall(ID, { sleep: instant });
    const [url, init] = calls(spy)[0];
    expect(url).toBe(`${PERSONS}/?distinct_id=${ID}`);
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${FORGET_KEY}`);
  });

  it('with no person, sends an empty $set, polls, re-checks, then deletes', async () => {
    const spy = fakePostHog([[], [], [{ distinct_ids: [ID] }]]);
    expect(await forgetTelemetryInstall(ID, { sleep: instant })).toBe('deleted_queued');

    const seen = calls(spy).map(([url]) => url);
    expect(seen).toEqual([
      `${PERSONS}/?distinct_id=${ID}`, // first lookup: none
      'https://us.i.posthog.com/batch/', // create the person
      `${PERSONS}/?distinct_id=${ID}`, // poll: still none
      `${PERSONS}/?distinct_id=${ID}`, // poll: found
      `${PERSONS}/?distinct_id=${ID}`, // re-check before delete
      `${PERSONS}/bulk_delete/`,
    ]);

    const capture = JSON.parse(calls(spy)[1][1]?.body as string);
    expect(capture.api_key).toBe('phc_test_fake');
    // Exactly one fixed marker, no $ip, nothing from the request but the id.
    expect(capture.batch).toEqual([
      {
        event: '$set',
        distinct_id: ID,
        properties: { $set: { dorkos_forget_requested: true }, $geoip_disable: true },
      },
    ]);
    expect(JSON.stringify(capture)).not.toContain('$ip');
  });

  it('stops without deleting when the re-check finds the person merged', async () => {
    const spy = fakePostHog([[], [{ distinct_ids: [ID] }], [{ distinct_ids: [ID, OTHER_ID] }]]);
    expect(await forgetTelemetryInstall(ID, { sleep: instant })).toBe('merged_skip');
    expect(deleteCalls(spy)).toHaveLength(0);
  });

  it('gives up after a bounded number of polls when no person appears', async () => {
    const sleep = vi.fn(instant);
    const spy = fakePostHog([[]]);
    expect(await forgetTelemetryInstall(ID, { sleep })).toBe('no_person');
    // The ingest wait, then one per poll.
    expect(sleep).toHaveBeenCalledTimes(FORGET_POLL_ATTEMPTS + 1);
    expect(deleteCalls(spy)).toHaveLength(0);
  });

  it('cannot create a person without the project key, and deletes nothing', async () => {
    env.POSTHOG_PROJECT_KEY = undefined;
    const spy = fakePostHog([[]]);
    expect(await forgetTelemetryInstall(ID, { sleep: instant })).toBe('create_failed');
    expect(calls(spy)).toHaveLength(1);
  });

  it('reports a failed lookup as a kind and deletes nothing', async () => {
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('boom', { status: 500 }));
    expect(await forgetTelemetryInstall(ID, { sleep: instant })).toBe('lookup_failed');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('reports a failed delete as a kind', async () => {
    fakePostHog([[{ distinct_ids: [ID] }]], { deleteOk: false });
    expect(await forgetTelemetryInstall(ID, { sleep: instant })).toBe('delete_failed');
  });

  it('never throws when fetch itself fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('fetch failed'));
    expect(await forgetTelemetryInstall(ID, { sleep: instant })).toBe('errored');
  });

  it('never logs the id, the key, or what PostHog answered', async () => {
    fakePostHog([[], [{ distinct_ids: [ID] }]]);
    await forgetTelemetryInstall(ID, { sleep: instant });
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error(`fetch failed ${ID} ${FORGET_KEY}`));
    await forgetTelemetryInstall(ID, { sleep: instant });

    const logged = JSON.stringify([...info.mock.calls, ...error.mock.calls]);
    expect(logged).not.toContain(ID);
    expect(logged).not.toContain(FORGET_KEY);
    expect(logged).not.toContain('distinct_ids');
    expect(info).toHaveBeenCalledWith('[telemetry/forget] outcome', {
      outcome: 'deleted_queued',
      storedRows: 'failed',
    });
  });
  it('never deletes an identified person, even with one id', async () => {
    const spy = fakePostHog([[{ distinct_ids: [ID], is_identified: true }]]);
    expect(await forgetTelemetryInstall(ID, { sleep: instant })).toBe('identified_skip');
    expect(deleteCalls(spy)).toHaveLength(0);
  });

  it('stops without deleting when the re-check finds the person identified', async () => {
    const spy = fakePostHog([
      [{ distinct_ids: [ID] }],
      [{ distinct_ids: [ID], is_identified: true }],
    ]);
    expect(await forgetTelemetryInstall(ID, { sleep: instant })).toBe('identified_skip');
    expect(deleteCalls(spy)).toHaveLength(0);
  });

  it.each([
    ['the site account flag', { is_account: true }],
    ['a linked snapshot field', { agents: '2-5', cloudLinked: true }],
    ['a property nobody planned for', { plan: 'anything' }],
    ['properties beside the marker', { dorkos_forget_requested: true, is_account: true }],
    ["PostHog's own email key", { $email: 'kai@example.com' }],
    ['no readable properties', undefined],
    ['properties that are not an object', ['is_account']],
  ])('never deletes a one-id person carrying %s', async (_label, properties) => {
    const spy = fakePostHog([[{ distinct_ids: [ID], properties }]]);
    expect(await forgetTelemetryInstall(ID, { sleep: instant })).toBe('account_props_skip');
    expect(deleteCalls(spy)).toHaveLength(0);
  });

  it("deletes a person carrying only PostHog's own properties and the marker", async () => {
    const properties = {
      $geoip_disable: true,
      $creator_event_uuid: 'x',
      dorkos_forget_requested: true,
    };
    const spy = fakePostHog([[{ distinct_ids: [ID], properties }]]);
    expect(await forgetTelemetryInstall(ID, { sleep: instant })).toBe('deleted_queued');
    expect(deleteCalls(spy)).toHaveLength(1);
  });

  it('stops without deleting when the re-check finds account properties', async () => {
    const spy = fakePostHog([
      [{ distinct_ids: [ID] }],
      [{ distinct_ids: [ID], properties: { is_account: true } }],
    ]);
    expect(await forgetTelemetryInstall(ID, { sleep: instant })).toBe('account_props_skip');
    expect(deleteCalls(spy)).toHaveLength(0);
  });

  it('waits for ingestion before the first lookup', async () => {
    const waits: number[] = [];
    const spy = fakePostHog([[{ distinct_ids: [ID] }]]);
    await forgetTelemetryInstall(ID, {
      sleep: async (ms) => {
        // Nothing has reached PostHog yet when the first wait starts.
        if (waits.length === 0) expect(spy).not.toHaveBeenCalled();
        waits.push(ms);
      },
    });
    expect(waits).toEqual([FORGET_INGEST_WAIT_MS]);
  });

  it('stops polling before the time budget runs out', async () => {
    let clock = 0;
    const spy = fakePostHog([[]]);
    const outcome = await forgetTelemetryInstall(ID, {
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    expect(outcome).toBe('no_person');
    expect(clock).toBeLessThanOrEqual(FORGET_JOB_BUDGET_MS);
    expect(deleteCalls(spy)).toHaveLength(0);
  });

  it('works on the lowercase form of an uppercase id', async () => {
    const spy = fakePostHog([[{ distinct_ids: [ID] }]]);
    expect(await forgetTelemetryInstall(ID.toUpperCase(), { sleep: instant })).toBe(
      'deleted_queued'
    );
    const urls = calls(spy).map(([url]) => url);
    expect(urls[0]).toBe(`${PERSONS}/?distinct_id=${ID}`);
    expect(JSON.parse(deleteCalls(spy)[0][1]?.body as string).distinct_ids).toEqual([ID]);
  });
});

describe("forgetTelemetryInstall — this site's stored rows", () => {
  let template: PGliteTemplate;
  let client: PGlite;
  let db: ForgetDb;

  beforeAll(async () => {
    template = await createPGliteTemplate(async (builder) => {
      await migrateCurrentSchema(drizzle(builder, { schema }));
    });
  }, 60_000);

  beforeEach(async () => {
    client = await template.fresh();
    db = drizzle(client, { schema }) as unknown as ForgetDb;
    for (const id of [ID, OTHER_ID]) {
      await db.insert(schema.instanceHeartbeats).values({
        instanceId: id,
        dorkosVersion: '0.46.0',
        os: 'darwin-arm64',
        runtimesConfigured: ['claude-code'],
        tunnelEnabled: false,
        cloudLinked: false,
        countAgents: '1',
        countTasks: '0',
        countRelayAdapters: '0',
      });
      await db.insert(schema.marketplaceInstallEvents).values({
        packageName: 'code-reviewer',
        marketplace: 'dorkos-community',
        type: 'agent',
        outcome: 'success',
        duration: '<1s',
        installId: id,
        dorkosVersion: '0.46.0',
        sourceType: 'github',
      });
    }
  });

  afterEach(async () => {
    await client.close();
  });

  /** The ids that still have a heartbeat row, and those with install events. */
  async function storedIds(): Promise<{ heartbeats: string[]; installs: string[] }> {
    const heartbeats = await client.query<{ id: string }>(
      'SELECT instance_id AS id FROM instance_heartbeats ORDER BY id'
    );
    const installs = await client.query<{ id: string }>(
      'SELECT DISTINCT install_id AS id FROM marketplace_install_events ORDER BY id'
    );
    return {
      heartbeats: heartbeats.rows.map((row) => row.id),
      installs: installs.rows.map((row) => row.id),
    };
  }

  const BOTH = [OTHER_ID, ID].sort();

  it('deletes the rows of an unmerged id and leaves other ids alone', async () => {
    fakePostHog([[{ distinct_ids: [ID] }]]);
    expect(await forgetTelemetryInstall(ID.toUpperCase(), { sleep: instant, db })).toBe(
      'deleted_queued'
    );
    expect(await storedIds()).toEqual({ heartbeats: [OTHER_ID], installs: [OTHER_ID] });
    expect(info).toHaveBeenCalledWith('[telemetry/forget] outcome', {
      outcome: 'deleted_queued',
      storedRows: 'deleted',
    });
  });

  it.each([
    ['merged', [{ distinct_ids: [ID, OTHER_ID] }]],
    ['identified', [{ distinct_ids: [ID], is_identified: true }]],
    ['account-side', [{ distinct_ids: [ID], properties: { is_account: true } }]],
  ])('keeps every row for a %s id', async (_label, person) => {
    fakePostHog([person]);
    await forgetTelemetryInstall(ID, { sleep: instant, db });
    expect(await storedIds()).toEqual({ heartbeats: BOTH, installs: BOTH });
  });
});
