/**
 * Contract (DOR-4978): the hand routes whose paths named an action now name a
 * thing. On the composed server, a person, an agent, a program key and a caller
 * with no session each get from the new path the status and code the old path
 * gave them, and the old path is the API's own 404. {@link OLD_ANSWERS} was
 * recorded from the old paths at the base commit (92bcece9fa) with this harness.
 * A device on the network is `wifi-level-nouns-8.test.ts`.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  BOOT_HOOK_TIMEOUT_MS,
  bootComposedServer,
  CASE_TIMEOUT_MS,
  CLOSE_HOOK_TIMEOUT_MS,
  confirmSetupAt,
  stepUpAt,
  type ComposedServer,
} from './harness.js';

type Caller = 'person' | 'agent' | 'program' | 'no session';

/** Each old path and the one that replaced it, as concrete requests. */
const RENAMES = [
  ['POST /api/admin/reset/prepare', 'POST /api/admin/reset-tokens'],
  ['POST /api/admin/reset', 'POST /api/admin/resets'],
  ['POST /api/cloud/seats/s1/release', 'DELETE /api/cloud/seats/s1/assignment'],
  ['GET /api/cloud/communities/sign-in', 'GET /api/cloud/communities/sign-in-hosts'],
  [
    'POST /api/extensions/notes/forward/pending/p1/decline',
    'DELETE /api/extensions/notes/forward/pending/p1',
  ],
  [
    'PUT /api/extensions/notes/rooms/r1/threads/e1/read',
    'PUT /api/extensions/notes/rooms/r1/threads/e1/read-cursor',
  ],
  ['POST /api/files/copy', 'POST /api/files/copies'],
  ['POST /api/relay/adapters/reload', 'POST /api/relay/adapters/reloads'],
  ['POST /api/relay/bindings/b1/test', 'POST /api/relay/bindings/b1/tests'],
  ['POST /api/remote-access/close', 'POST /api/remote-access/closures'],
  ['POST /api/sign-in-landings/l1/retry', 'POST /api/sign-in-landings/l1/retries'],
  ['GET /api/workspaces/resolve?path=/nowhere', 'GET /api/workspaces/lookup?path=/nowhere'],
] as const;

/** One path's answers; with login on, a caller with no session never passes the gate. */
const answers = (person: string, agent: string, program: string): Record<Caller, string> => ({
  person,
  agent,
  program,
  'no session': '401 AUTH_REQUIRED',
});

/**
 * What each old path answered at the base commit: status and problem code. Spaces
 * are off here, so the hosted-space read is the gate's 404 for everyone;
 * `cloud-groups.contract.test.ts` drives what the gate lets through.
 */
const OLD_ANSWERS: Record<string, Record<Caller, string>> = {
  'POST /api/admin/reset/prepare': answers('200 -', '403 operator_only', '403 operator_only'),
  'POST /api/admin/reset': answers('400 invalid_request', '403 operator_only', '403 operator_only'),
  'POST /api/cloud/seats/s1/release': answers('200 -', '403 person_only', '403 person_only'),
  'GET /api/cloud/communities/sign-in': answers(
    '404 spaces_disabled',
    '404 spaces_disabled',
    '404 spaces_disabled'
  ),
  'POST /api/extensions/notes/forward/pending/p1/decline': answers(
    '403 person_only',
    '403 person_only',
    '403 person_only'
  ),
  'PUT /api/extensions/notes/rooms/r1/threads/e1/read': answers(
    '404 not_found',
    '403 person_only',
    '404 not_found'
  ),
  'POST /api/files/copy': answers(
    '400 invalid_request',
    '400 invalid_request',
    '400 invalid_request'
  ),
  'POST /api/relay/adapters/reload': answers('200 -', '200 -', '200 -'),
  'POST /api/relay/bindings/b1/test': answers('404 not_found', '404 not_found', '404 not_found'),
  'POST /api/remote-access/close': answers('200 -', '200 -', '200 -'),
  'POST /api/sign-in-landings/l1/retry': answers('404 expired', '404 expired', '404 expired'),
  'GET /api/workspaces/resolve?path=/nowhere': answers('200 -', '200 -', '200 -'),
};

const OWNER = {
  email: `owner-${randomUUID().slice(0, 8)}@dork.test`,
  password: 'a-long-password-1',
};

let server: ComposedServer | undefined;

/** One request: its status and problem code. */
async function answer(line: string, headers: Record<string, string>): Promise<string> {
  const [method, at] = line.split(' ') as [string, string];
  const res = await fetch(new URL(at, server!.baseUrl), {
    method,
    headers: { origin: server!.baseUrl, 'content-type': 'application/json', ...headers },
    ...(method === 'GET' ? {} : { body: '{}' }),
  });
  const text = await res.text();
  const code = text.startsWith('{') ? (JSON.parse(text) as { code?: string }).code : undefined;
  return `${res.status} ${code ?? '-'}`;
}

/** Send a setup write, confirming it with the owner's password when the server asks. */
async function setup(method: string, at: string, body: unknown, headers: Record<string, string>) {
  const sent = { origin: server!.baseUrl, 'content-type': 'application/json', ...headers };
  const url = new URL(at, server!.baseUrl);
  const first = await fetch(url, { method, headers: sent, body: JSON.stringify(body) });
  const res = await confirmSetupAt(server!.baseUrl, first, OWNER.password, sent);
  if (!res.ok) throw new Error(`${method} ${at} answered ${res.status}: ${await res.text()}`);
  return (await res.json()) as Record<string, unknown>;
}

describe('the renamed hand routes answer every caller as the old paths did', () => {
  const now: Record<string, Partial<Record<Caller, string>>> = {};
  const gone: Record<string, string> = {};

  beforeAll(async () => {
    server = await bootComposedServer({ DORKOS_RELAY_ENABLED: 'true' });
    const ask = async (caller: Caller, headers: Record<string, string>) => {
      for (const [old, renamed] of RENAMES) {
        (now[old] ??= {})[caller] = await answer(renamed, headers);
      }
    };
    // An agent calls with its header alone, so it meets the routes' own bars with login off.
    await ask('agent', { 'x-dorkos-agent': 'not-a-real-token' });

    await setup('POST', '/api/auth/sign-up/email', { ...OWNER, name: 'Owner' }, {});
    const person = await stepUpAt(server.baseUrl, OWNER.password);
    await setup('PATCH', '/api/config', { auth: { enabled: true } }, person);
    const { key } = await setup('POST', '/api/auth/api-key/create', { name: 'parity' }, person);
    await ask('no session', {});
    await ask('program', { authorization: `Bearer ${String(key)}` });
    await ask('person', person);
    for (const [old] of RENAMES) gone[old] = await answer(old, person);
  }, BOOT_HOOK_TIMEOUT_MS);
  afterAll(() => server?.close(), CLOSE_HOOK_TIMEOUT_MS);

  it.each(RENAMES)(
    '%s is now %s',
    (old) => {
      expect(now[old]).toEqual(OLD_ANSWERS[old]);
    },
    CASE_TIMEOUT_MS
  );

  it('answers a 404 on every old path to a person who passes every gate', () => {
    expect(Object.entries(gone).filter(([, got]) => !got.startsWith('404 '))).toEqual([]);
  });
});
