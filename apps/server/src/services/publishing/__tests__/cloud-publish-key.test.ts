/**
 * A linked install gets its DorkOS Publish key from DorkOS Cloud by itself
 * (DOR-5683): the page capabilities against DorkOS Publish's own test service,
 * the real key store over an in-memory credential store, and a fake Cloud that
 * answers `POST /v1/instances/publish-credential` as the contract says. No
 * network. Made-up people: Maya owns the install, Juniper is her agent.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { V1_ROUTES, type PublishCredential } from '@dork-labs/cloud-api';
import { createCloudApiClient } from '@dork-labs/cloud-api/client';

import type { CredentialStore } from '../../core/credential-provider.js';
import type { PublishCopyRequest } from '../copy-port.js';
import type { CloudV1Context } from '../../core/cloud/v1-client.js';
import { createCloudPublishKeySource, NOT_ENABLED_MEMO_MS } from '../cloud-publish-key.js';
import {
  createPublishingKeyStore,
  PUBLISHING_CLOUD_KEY_NAME,
  PUBLISHING_KEY_NAME,
} from '../publishing-key.js';
import { PUBLISHING_SENTENCES } from '../publishing-refusals.js';
import {
  AS_JUNIPER,
  AS_MAYA,
  DECK,
  MAYA_KEY,
  PUBLISH_ORIGIN,
  deckPort,
  ran,
  refused,
  usePageHarness,
  type PageHarness,
} from './page-fixtures.js';

/** How the fake Cloud answers. */
type CloudMode =
  'issue' | 'not_enabled' | 'plan_required' | 'http_origin' | 'ended_keys' | 'unreachable';

/** A fake DorkOS Cloud: mints a Publish key the test service knows, ending the one before. */
class FakeCloud {
  mode: CloudMode = 'issue';
  calls = 0;
  linked = true;
  clock = 0;
  /** Held answers, so two asks can overlap. */
  gate: Promise<void> = Promise.resolve();
  private last: string | undefined;

  constructor(private readonly harness: () => PageHarness) {}

  /** The answer to one ask. */
  private async answer(url: string, init?: RequestInit): Promise<Response> {
    if (!url.endsWith(V1_ROUTES.instancesPublishCredential) || init?.method !== 'POST') {
      return new Response(null, { status: 404 });
    }
    this.calls += 1;
    await this.gate;
    if (this.mode === 'unreachable') throw new TypeError('fetch failed');
    if (this.mode === 'not_enabled') {
      const problem = { code: 'publish_not_enabled', status: 403, title: 'Not open yet.' };
      return Response.json(problem, { status: 403 });
    }
    if (this.mode === 'plan_required') {
      const problem = { code: 'plan_required', status: 403, title: 'Needs a plan.' };
      return Response.json(problem, { status: 403 });
    }
    const keys = this.harness().serviceKeys;
    const before = keys.find((k) => k.value === this.last);
    if (before) before.ended = true;
    const value = `made-up-cloud-key-${this.calls}`;
    keys.push({
      value,
      id: `ck_${this.calls}`,
      accountId: 'acct_maya',
      label: 'from-cloud',
      abilities: ['pages:read', 'pages:publish', 'pages:narrow'],
      ...(this.mode === 'ended_keys' ? { ended: true } : {}),
    });
    this.last = value;
    const credential: PublishCredential = {
      key: value,
      keyId: `ck_${this.calls}`,
      accountId: 'acct_maya',
      abilities: ['pages:read', 'pages:publish', 'pages:narrow'],
      apiOrigin: this.mode === 'http_origin' ? 'http://publish.example.invalid' : PUBLISH_ORIGIN,
      issuedAt: '2026-12-09T12:00:00.000Z',
    };
    return Response.json(credential);
  }

  /** The link, as `captureCloudV1Context` captures it; `null` when not linked. */
  context(): CloudV1Context | null {
    if (!this.linked) return null;
    const client = createCloudApiClient({
      baseUrl: 'https://cloud.example.invalid',
      token: 'made-up-instance-key',
      fetch: (input, init) => this.answer(input, init),
    });
    return { client, isCurrent: () => this.linked };
  }
}

/** An in-memory credential store. */
function memoryCredentials(): CredentialStore & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    put: async (name, secret) => (values.set(name, secret), `file:${name}`),
    get: async (name) => values.get(name) ?? null,
    delete: async (name) => void values.delete(name),
  };
}

let credentials = memoryCredentials();
let cloud: FakeCloud;
let explicitUrl: string | undefined;
const urls: string[] = [];
const copies: PublishCopyRequest[] = [];
/** The key each upload was started with, in order. */
const uploadsStarted: string[] = [];
/** Refuse the next upload's first step as `invalid_token`, as for a key ended meanwhile. */
let refuseUploadOnce = false;
/** Refuse every upload as `plan_required`, as for an account whose plan lapsed. */
let planLapsed = false;

/** DorkOS Publish's test service, behind a door that can refuse one upload. */
async function publishFetch(harness: PageHarness, input: string, init?: RequestInit) {
  urls.push(input);
  const request = new Request(input, init);
  if (request.method === 'POST' && new URL(input).pathname === V1_ROUTES.publishUploads) {
    uploadsStarted.push(request.headers.get('authorization')?.replace('Bearer ', '') ?? '');
    if (refuseUploadOnce) {
      refuseUploadOnce = false;
      const problem = { code: 'invalid_token', status: 401, title: 'This key does not work.' };
      return Response.json(problem, { status: 401 });
    }
    if (planLapsed) {
      const problem = { code: 'plan_required', status: 403, title: 'Needs a plan.' };
      return Response.json(problem, { status: 403 });
    }
  }
  return harness.service.fetch(request);
}

const h = usePageHarness({
  copy: deckPort(() => ({ 'index.html': '<h1>Q3 deck</h1>' }), copies),
  deps: (harness) => {
    const keys = createPublishingKeyStore(credentials);
    return {
      keys,
      serviceUrl: () => explicitUrl,
      cloudKey: createCloudPublishKeySource({
        keys,
        captureContext: () => cloud.context(),
        now: () => cloud.clock,
      }),
      fetch: (input, init) => publishFetch(harness, String(input), init),
    };
  },
});

beforeEach(() => {
  credentials = memoryCredentials();
  cloud = new FakeCloud(() => h);
  explicitUrl = undefined;
  urls.length = 0;
  copies.length = 0;
  uploadsStarted.length = 0;
  refuseUploadOnce = false;
  planLapsed = false;
  h.build();
});

/** The Cloud key kept, as stored. */
function keptCloudKey(): { key: string; apiOrigin: string } | undefined {
  const raw = credentials.values.get(PUBLISHING_CLOUD_KEY_NAME);
  return raw ? JSON.parse(raw) : undefined;
}

describe('a linked install with no key', () => {
  it('asks Cloud once, keeps the key, then publishes with it at the origin Cloud named', async () => {
    const { page } = await h.publish(AS_JUNIPER, DECK);
    expect(page.title).toBe('Q3 deck');
    expect(cloud.calls).toBe(1);
    expect(keptCloudKey()).toEqual({ key: 'made-up-cloud-key-1', apiOrigin: PUBLISH_ORIGIN });
    expect(credentials.values.has(PUBLISHING_KEY_NAME)).toBe(false);
    expect(urls.every((url) => url.startsWith(`${PUBLISH_ORIGIN}/`))).toBe(true);
    // Kept: the next call does not ask again.
    ran(await h.call('page.list', {}, AS_JUNIPER));
    expect(cloud.calls).toBe(1);
  });

  it('asks once for two calls at once', async () => {
    let open!: () => void;
    cloud.gate = new Promise((resolve) => (open = resolve));
    const both = Promise.all([
      h.call('page.list', {}, AS_JUNIPER),
      h.call('page.list', {}, AS_MAYA),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    open();
    const [first, second] = await both;
    ran(first);
    ran(second);
    expect(cloud.calls).toBe(1);
  });

  it('uses a Cloud key when DORKOS_PUBLISH_URL names the same origin', async () => {
    explicitUrl = `${PUBLISH_ORIGIN}/`;
    ran(await h.call('page.list', {}, AS_JUNIPER));
    expect(urls.every((url) => url.startsWith(`${PUBLISH_ORIGIN}/`))).toBe(true);
  });
});

describe('a Cloud key goes only to the origin it came with', () => {
  it('is not sent to another DORKOS_PUBLISH_URL: no_account, and no new key asked for', async () => {
    await credentials.put(
      PUBLISHING_CLOUD_KEY_NAME,
      JSON.stringify({ key: 'made-up-cloud-key-kept', apiOrigin: PUBLISH_ORIGIN })
    );
    explicitUrl = 'https://dev-publish.example.invalid';
    expect(refused(await h.call('page.list', {}, AS_JUNIPER)).reason).toBe('no_account');
    expect(urls).toEqual([]);
    expect(cloud.calls).toBe(0);
  });

  it("still sends a person's key to DORKOS_PUBLISH_URL", async () => {
    explicitUrl = PUBLISH_ORIGIN;
    await credentials.put(PUBLISHING_KEY_NAME, MAYA_KEY);
    ran(await h.call('page.list', {}, AS_JUNIPER));
    expect(urls.length).toBeGreaterThan(0);
    expect(cloud.calls).toBe(0);
  });
});

describe('a Cloud key that stops working', () => {
  it('takes one new key and runs the call once more', async () => {
    await credentials.put(
      PUBLISHING_CLOUD_KEY_NAME,
      JSON.stringify({ key: 'made-up-ended-key', apiOrigin: PUBLISH_ORIGIN })
    );
    ran(await h.call('page.list', {}, AS_JUNIPER));
    expect(cloud.calls).toBe(1);
    expect(keptCloudKey()?.key).toBe('made-up-cloud-key-1');
  });

  it('runs the whole publish again under the new key, not one request inside it', async () => {
    await h.publish(AS_JUNIPER, DECK);
    const { digest } = ran(await h.call('page.preview', { source: DECK }, AS_JUNIPER));
    copies.length = 0;
    uploadsStarted.length = 0;
    // The key works for the check, then is refused at the upload's first step.
    refuseUploadOnce = true;
    const input = { source: DECK, title: 'Q3 deck', expectDigest: digest };
    const done = ran(await h.call('page.publish', input, AS_JUNIPER));
    expect(done.page.title).toBe('Q3 deck');
    expect(cloud.calls).toBe(2);
    // Copied again from the start, and uploaded again from the file list.
    expect(copies).toHaveLength(2);
    expect(uploadsStarted).toEqual(['made-up-cloud-key-1', 'made-up-cloud-key-2']);
  });

  it('never loops: a new key that is refused too is key_refused, after one ask', async () => {
    cloud.mode = 'ended_keys';
    await credentials.put(
      PUBLISHING_CLOUD_KEY_NAME,
      JSON.stringify({ key: 'made-up-ended-key', apiOrigin: PUBLISH_ORIGIN })
    );
    const answer = refused(await h.call('page.list', {}, AS_JUNIPER));
    expect(answer.reason).toBe('key_refused');
    expect(cloud.calls).toBe(1);
  });
});

describe('when Cloud gives no key', () => {
  it('answers no_account for publish_not_enabled, and does not ask again for a while', async () => {
    cloud.mode = 'not_enabled';
    expect(refused(await h.call('page.list', {}, AS_JUNIPER)).reason).toBe('no_account');
    expect(refused(await h.call('page.list', {}, AS_JUNIPER)).reason).toBe('no_account');
    expect(cloud.calls).toBe(1);
    cloud.clock += NOT_ENABLED_MEMO_MS + 1;
    cloud.mode = 'issue';
    ran(await h.call('page.list', {}, AS_JUNIPER));
    expect(cloud.calls).toBe(2);
  });

  it('answers plan_required, and a retry right after subscribing publishes', async () => {
    cloud.mode = 'plan_required';
    const answer = refused(await h.call('page.preview', { source: DECK }, AS_JUNIPER));
    expect(answer).toMatchObject({
      reason: 'plan_required',
      error: PUBLISHING_SENTENCES.planRequired,
    });
    expect(answer.offer).toBeUndefined();
    // Not remembered: each retry asks Cloud again, with no clock moved.
    expect(refused(await h.call('page.list', {}, AS_JUNIPER)).reason).toBe('plan_required');
    expect(cloud.calls).toBe(2);
    cloud.mode = 'issue';
    const { page } = await h.publish(AS_JUNIPER, DECK);
    expect(page.title).toBe('Q3 deck');
    expect(cloud.calls).toBe(3);
  });

  it('answers the same no_account when not linked or Cloud is unreachable', async () => {
    cloud.linked = false;
    const unlinked = refused(await h.call('page.list', {}, AS_JUNIPER));
    expect(cloud.calls).toBe(0);
    cloud.linked = true;
    cloud.mode = 'unreachable';
    const unreachable = refused(await h.call('page.list', {}, AS_JUNIPER));
    expect(unreachable).toEqual(unlinked);
    expect(unlinked.reason).toBe('no_account');
  });

  it('refuses an http apiOrigin, keeping nothing', async () => {
    cloud.mode = 'http_origin';
    expect(refused(await h.call('page.list', {}, AS_JUNIPER)).reason).toBe('no_account');
    expect(credentials.values.size).toBe(0);
    await expect(
      createPublishingKeyStore(credentials).setCloud?.({
        key: 'made-up',
        apiOrigin: 'http://publish.example.invalid',
      })
    ).rejects.toThrow();
    expect(credentials.values.size).toBe(0);
  });
});

describe('a plan that lapses after a key was kept', () => {
  it('refuses a write plan_required, asks Cloud for no new key, and still reads', async () => {
    const { digest } = ran(await h.call('page.preview', { source: DECK }, AS_JUNIPER));
    planLapsed = true;
    const input = { source: DECK, title: 'Q3 deck', expectDigest: digest };
    expect(refused(await h.call('page.publish', input, AS_JUNIPER)).reason).toBe('plan_required');
    expect(cloud.calls).toBe(1);
    ran(await h.call('page.list', {}, AS_JUNIPER));
  });

  it('answers plan_required when a kept key stops working and Cloud gives no new one', async () => {
    cloud.mode = 'plan_required';
    await credentials.put(
      PUBLISHING_CLOUD_KEY_NAME,
      JSON.stringify({ key: 'made-up-ended-key', apiOrigin: PUBLISH_ORIGIN })
    );
    expect(refused(await h.call('page.list', {}, AS_JUNIPER)).reason).toBe('plan_required');
    expect(cloud.calls).toBe(1);
  });
});

describe("a person's key", () => {
  it('is never replaced or renewed from Cloud, even when refused', async () => {
    explicitUrl = PUBLISH_ORIGIN;
    await credentials.put(PUBLISHING_KEY_NAME, 'made-up-pasted-dead-key');
    expect(refused(await h.call('page.list', {}, AS_JUNIPER)).reason).toBe('key_refused');
    expect(cloud.calls).toBe(0);
    expect(credentials.values.get(PUBLISHING_KEY_NAME)).toBe('made-up-pasted-dead-key');
    expect(credentials.values.has(PUBLISHING_CLOUD_KEY_NAME)).toBe(false);
  });

  it('wins over a kept Cloud key', async () => {
    explicitUrl = PUBLISH_ORIGIN;
    await h.publish(AS_JUNIPER, DECK);
    await credentials.put(PUBLISHING_KEY_NAME, 'made-up-pasted-dead-key');
    expect(refused(await h.call('page.list', {}, AS_JUNIPER)).reason).toBe('key_refused');
    expect(cloud.calls).toBe(1);
  });
});

describe('where the key goes', () => {
  it('reaches no audit row and no refusal', async () => {
    await h.publish(AS_JUNIPER, DECK);
    cloud.mode = 'ended_keys';
    h.serviceKeys.forEach((k) => (k.ended = true));
    const refusal = refused(await h.call('page.list', {}, AS_JUNIPER));
    const seen = JSON.stringify({ audits: h.audits, refusal });
    expect(seen).not.toContain('made-up-cloud-key');
  });
});
