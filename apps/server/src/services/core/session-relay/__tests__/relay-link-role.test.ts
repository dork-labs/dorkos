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
import { fakeHub, olderHubRefusal } from './relay-link-hub.js';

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
    'gets a computer’s link once more as v1 from a %s hub, which pins a computer dialing the hub',
    async (older) => {
      const hub = fakeHub({ older });
      const result = await link(AS_COMPUTER, hub.fetch);
      expect(result.ok).toBe(true);
      expect(versionsSent(hub.calls)).toEqual([2, 1]);
      expect(readRelayPin(home)).toMatchObject({
        v: 3,
        role: 'computer',
        dialPath: '/api/relay/computer',
        linkedVia: 'https',
      });
    }
  );

  it.each(['v0.143.0', 'v0.141.0'] as const)(
    'never gets an agent computer’s link as v1 from a %s hub: the hub is too old',
    async (older) => {
      const hub = fakeHub({ older });
      expect(await link(AS_AGENT, hub.fetch)).toEqual({ ok: false, reason: 'hub-too-old' });
      expect(versionsSent(hub.calls)).toEqual([2]);
      expect(readRelayPin(home)).toBeNull();
    }
  );

  it('falls back on the literal body a v0.141.0 hub answers, byte for byte', async () => {
    // What `git show v0.141.0:apps/server/src/routes/hub-link.ts` answers a
    // request its schema refuses, before it spends the code.
    const literal = '{"error":"That request is not valid.","code":"INVALID"}';
    const hub = fakeHub({ older: 'v0.141.0' });
    const calls = vi.fn(async (url: string | URL | Request, init?: RequestInit) =>
      calls.mock.calls.length === 1 ? new Response(literal, { status: 400 }) : hub.fetch(url, init)
    );
    expect(await link(AS_COMPUTER, calls as unknown as typeof fetch)).toMatchObject({ ok: true });
    expect(versionsSent(calls as never)).toEqual([2, 1]);
    expect(readRelayPin(home)).toMatchObject({ role: 'computer' });
  });

  it.each([
    [
      'a malformed body',
      { code: 'malformed_request', status: 400, detail: 'That isn’t a link request.' },
      400,
    ],
    ['another sentence', { code: 'invalid_request', status: 400, detail: 'Something else.' }, 400],
    ['the older code, another sentence', { error: 'Something else.', code: 'INVALID' }, 400],
    ['the older sentence, another code', { error: 'That request is not valid.', code: 'X' }, 400],
    [
      'the older body at another status',
      { error: 'That request is not valid.', code: 'INVALID' },
      422,
    ],
    ['no body to read', null, 400],
  ])('sends no v1 after any other refusal: %s', async (_label, body, status) => {
    const calls = vi.fn(
      async () => new Response(body === null ? 'not json' : JSON.stringify(body), { status })
    );
    const result = await link(AS_COMPUTER, calls as unknown as typeof fetch);
    expect(result).toEqual({ ok: false, reason: 'hub-refused' });
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('falls back at most once', async () => {
    const calls = vi.fn(async () => olderHubRefusal());
    const result = await link(AS_COMPUTER, calls as unknown as typeof fetch);
    expect(result).toEqual({ ok: false, reason: 'hub-refused' });
    expect(calls).toHaveBeenCalledTimes(2);
  });
});
