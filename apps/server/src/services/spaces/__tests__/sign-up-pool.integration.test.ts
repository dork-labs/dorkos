import { afterEach, expect, it } from 'vitest';
import {
  bootstrapHost,
  expectStatus,
  startTenancyHarness,
  TENANCY_PASSWORD,
  type TenancyHarness,
} from './tenancy-test-harness.js';
import { responseCookies } from './bootstrap-test-helper.js';

// DOR-5514: Better Auth runs a password sign-up (user, password row and first session) in one
// transaction, which holds a pool connection. Every check its create hooks make must ask on that
// connection: one that asks the pool for a second waits on itself once as many sign-ups arrive at
// once as the pool is wide. The pools here are as narrow as the shape allows, so a hook that asks
// the pool fails within the wait limit instead of passing by luck.

/** Short, so a sign-up that waits on itself fails the test in seconds, not at the HTTP timeout. */
const WAIT_MS = 3_000;

let h: TenancyHarness | undefined;

afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** Admission cookies for `count` brand-new accounts: one invitation, previewed, for each. */
async function invitations(host: TenancyHarness, count: number): Promise<string[]> {
  const operator = await bootstrapHost(host, 'Operator', 'operator@burst.test');
  const base = `/api/v1/communities/${operator.communityId}`;
  const cookies: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const issued = await expectStatus(
      await host.call(`${base}/invites`, { cookie: operator.cookie, body: { seats: 1 } }),
      201,
      'issue invite'
    );
    const { token } = (await issued.json()) as { token: string };
    const preflight = await expectStatus(
      await host.call(`${base}/invites/preflight`, { body: { token } }),
      200,
      'invite preflight'
    );
    cookies.push(responseCookies(preflight));
  }
  return cookies;
}

function signUp(host: TenancyHarness, admission: string, n: number): Promise<Response> {
  return host.call('/api/auth/sign-up/email', {
    body: { name: `Joiner ${n}`, email: `joiner${n}@burst.test`, password: TENANCY_PASSWORD },
    cookie: admission,
  });
}

it('signs up an invited account on a pool with one connection', async () => {
  // The single-connection store of a private home (roadmap item 16) is this case exactly.
  h = await startTenancyHarness('sign_up_one_conn', { pool: { max: 1, waitMs: WAIT_MS } });
  const [admission] = await invitations(h, 1);
  const response = await signUp(h, admission, 0);
  expect(response.status, await response.clone().text()).toBe(200);
  expect(((await response.json()) as { token: string | null }).token).toEqual(expect.any(String));
});

it('signs up a burst of invited accounts as wide as the pool', async () => {
  const width = 3;
  h = await startTenancyHarness('sign_up_burst', { pool: { max: width, waitMs: WAIT_MS } });
  const admissions = await invitations(h, width);
  const host = h;
  const responses = await Promise.all(admissions.map((cookie, n) => signUp(host, cookie, n)));
  expect(responses.map((response) => response.status)).toEqual(Array(width).fill(200));
  const users = await h.pool.query<{ count: string }>(
    `SELECT count(*) FROM "user" WHERE email LIKE '%@burst.test' AND email <> 'operator@burst.test'`
  );
  expect(Number(users.rows[0].count)).toBe(width);
});

it('answers a request that cannot get a connection within the wait limit', async () => {
  h = await startTenancyHarness('sign_up_pool_wait', { pool: { max: 1, waitMs: 500 } });
  const held = await h.pool.connect();
  try {
    const started = Date.now();
    const response = await h.call('/api/auth/sign-up/email', {
      body: { name: 'Waiter', email: 'waiter@burst.test', password: TENANCY_PASSWORD },
    });
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('2');
    expect(Date.now() - started).toBeLessThan(5_000);
  } finally {
    held.release();
  }
});
