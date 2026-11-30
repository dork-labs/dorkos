/**
 * @vitest-environment node
 *
 * What a link makes this computer (spec `space-computer-contract` §4.2 and
 * §4.7, step W2): the role, the path it dials and the pipe, all from the hub's
 * signed v2 answer and never chosen here; and how a link meets a hub from
 * before v2. Against a fake hub built from the hub's own checks.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readRelayPin } from '../pin-store.js';
import { linkToHub, type CloudLinkIdentity } from '../relay-link.js';
import { OLDER_HUB_REFUSALS, fakeHub, olderHubRefusal } from './relay-link-hub.js';

const LINK_CODE = '7K3M-Q9TD-X2HV-8RNB@me.dorkos.test';
const NOT_LINKED = async (): Promise<CloudLinkIdentity> => ({ linked: false });
const PUBLIC = async () => [{ address: '203.0.113.10' }];
const AS_COMPUTER = { linkCode: LINK_CODE, computerName: 'Studio Mac', role: 'computer' } as const;
const AS_AGENT = { ...AS_COMPUTER, role: 'agent-computer' } as const;

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-relay-link-role-'));
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

/** Link against `fetch`, as a computer not signed in to a DorkOS account. */
function link(input: Parameters<typeof linkToHub>[0], fetch: typeof globalThis.fetch) {
  return linkToHub(input, { dorkHome: home, fetch, cloudIdentity: NOT_LINKED, lookup: PUBLIC });
}

/** The version of each request a hub was sent, in order. */
function versionsSent(calls: ReturnType<typeof fakeHub>['calls']): number[] {
  return calls.mock.calls.map(([, init]) => (JSON.parse(String(init?.body)) as { v: number }).v);
}

describe('the role a link makes this computer', () => {
  it('asks for a v2 answer, and pins the role, path and pipe it signs', async () => {
    const hub = fakeHub({ role: 'agent-computer', dialPath: '/relay/computer' });
    const result = await link(AS_AGENT, hub.fetch);
    expect(result.ok).toBe(true);
    expect(versionsSent(hub.calls)).toEqual([2]);
    expect(readRelayPin(home)).toMatchObject({
      v: 3,
      role: 'agent-computer',
      dialPath: '/relay/computer',
      linkedVia: 'https',
    });
    expect(readRelayPin(home)?.linkedOver).toBeUndefined();
  });

  it.each([
    ['the role', { role: 'agent-computer' }],
    ['the path', { dialPath: '/relay/computer' }],
    ['the pipe', { linkedVia: 'local-vm' }],
  ])('refuses an answer whose %s was changed after signing, and pins nothing', async (_l, edit) => {
    const hub = fakeHub({ tamper: (answer) => ({ ...answer, ...edit }) });
    expect(await link(AS_COMPUTER, hub.fetch)).toEqual({ ok: false, reason: 'signature-failed' });
    expect(readRelayPin(home)).toBeNull();
  });

  it.each([
    ['a computer’s link to an agent computer’s code', AS_COMPUTER, 'agent-computer'],
    ['an agent computer’s link to a computer’s code', AS_AGENT, 'computer'],
  ] as const)('refuses %s, and pins nothing', async (_label, input, role) => {
    const hub = fakeHub({ role });
    expect(await link(input, hub.fetch)).toEqual({ ok: false, reason: 'hub-refused' });
    expect(readRelayPin(home)).toBeNull();
  });

  it('refuses a v1 answer to its v2 request', async () => {
    const hub = fakeHub();
    const v1Answer = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const answer = (await (await hub.fetch(url, init)).json()) as Record<string, unknown>;
      return Response.json({ ...answer, v: 1 });
    });
    const result = await link(AS_COMPUTER, v1Answer as unknown as typeof fetch);
    expect(result.ok).toBe(false);
    expect(readRelayPin(home)).toBeNull();
  });
});

describe('a hub from before v2', () => {
  it.each(['v0.143.0', 'v0.141.0'] as const)(
    'falls back once on the %s answer: v1, with the same code, pins a computer dialing the hub',
    async (older) => {
      const hub = fakeHub({ older });
      const result = await link(AS_COMPUTER, hub.fetch);
      expect(result.ok).toBe(true);
      const sent = hub.calls.mock.calls.map(
        ([, init]) => JSON.parse(String(init?.body)) as { v: number; code: string }
      );
      expect(sent.map((request) => request.v)).toEqual([2, 1]);
      expect(sent[1]!.code).toBe(sent[0]!.code);
      expect(readRelayPin(home)).toMatchObject({
        v: 3,
        role: 'computer',
        dialPath: '/api/relay/computer',
        linkedVia: 'https',
        linkedOver: 'v1',
      });
    }
  );

  it.each(['v0.143.0', 'v0.141.0'] as const)(
    'never sends an agent computer’s link as v1 to a %s hub: the hub is too old',
    async (older) => {
      const hub = fakeHub({ older });
      expect(await link(AS_AGENT, hub.fetch)).toEqual({ ok: false, reason: 'hub-too-old' });
      expect(versionsSent(hub.calls)).toEqual([2]);
      expect(readRelayPin(home)).toBeNull();
    }
  );

  /** A refusal of `status` with `body` (JSON unless a string). */
  const answer = (status: number, body: unknown) => () =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  const NEAR_143 = JSON.parse(OLDER_HUB_REFUSALS['v0.143.0']) as Record<string, unknown>;
  const NEAR_141 = JSON.parse(OLDER_HUB_REFUSALS['v0.141.0']) as Record<string, unknown>;

  it.each([
    ['a straight apostrophe', answer(400, { ...NEAR_143, detail: "That isn't a link request." })],
    ['a bare 400', answer(400, '')],
    ['a 400 that is not JSON', answer(400, 'Bad Request')],
    ['malformed_request', answer(400, { ...NEAR_143, code: 'malformed_request' })],
    ['invalid_request with another sentence', answer(400, { ...NEAR_143, detail: 'No.' })],
    ['INVALID with another sentence', answer(400, { ...NEAR_141, error: 'No.' })],
    ['the v0.141.0 sentence with another code', answer(400, { ...NEAR_141, code: 'X' })],
    ['the v0.141.0 body at 422', answer(422, NEAR_141)],
    ['the v0.143.0 body at 413', answer(413, NEAR_143)],
    ['link_code_refused', answer(401, { code: 'link_code_refused', status: 401 })],
    ['LINK_REFUSED', answer(401, { error: 'That link code did not work.', code: 'LINK_REFUSED' })],
    ['rate_limited', answer(429, { code: 'rate_limited', status: 429 })],
    ['HUB_NOT_READY', answer(503, { error: 'Not yet.', code: 'HUB_NOT_READY' })],
    ['a 500', answer(500, NEAR_143)],
    ['a 502', answer(502, NEAR_141)],
    [
      'a network error',
      () => {
        throw new TypeError('fetch failed');
      },
    ],
  ])('never falls back on %s', async (_label, respond) => {
    const calls = vi.fn(async () => respond());
    const result = await link(AS_COMPUTER, calls as unknown as typeof fetch);
    expect(result.ok).toBe(false);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(readRelayPin(home)).toBeNull();
  });

  it('never tries a third time, and shows the v1 try’s own failure', async () => {
    const again = vi.fn(async () => olderHubRefusal('v0.141.0'));
    expect(await link(AS_COMPUTER, again as unknown as typeof fetch)).toEqual({
      ok: false,
      reason: 'hub-refused',
    });
    expect(again).toHaveBeenCalledTimes(2);

    let n = 0;
    const thenLinked = vi.fn(async () =>
      ++n === 1 ? olderHubRefusal('v0.143.0') : answer(409, { code: 'already_linked' })()
    );
    expect(await link(AS_COMPUTER, thenLinked as unknown as typeof fetch)).toEqual({
      ok: false,
      reason: 'already-linked',
    });
    expect(thenLinked).toHaveBeenCalledTimes(2);
    expect(readRelayPin(home)).toBeNull();
  });
});
