import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// `after()` only works inside a live request. Hold its callbacks so a test can
// prove nothing reached PostHog before the answer, then run them.
const background: Array<() => Promise<unknown>> = [];
vi.mock('next/server', () => ({
  after: (task: () => Promise<unknown>) => {
    background.push(task);
  },
}));

// The real env object, set per test: it is a plain object parsed once at import.
import { env } from '@/env';
import { consumeForgetGlobalQuota, resetForgetRateLimits } from '@/lib/telemetry/forget-rate-limit';

import { POST } from '../route';

const MERGED_ID = '7c6d2b9a-9f44-4f3a-bf67-3f3aa6bbf7c4';
const SINGLE_ID = '0b3f1e8c-2d4a-4c6e-9f10-aabbccddeeff';
const UNKNOWN_ID = '5e1c9a77-3b2d-4f8e-a6c0-112233445566';
const FORGET_KEY = 'phx_test_fake';
// The route's limits, spelled out: a change to them should fail here on purpose.
const FORGET_IP_RATE_LIMIT = 5;
const FORGET_ID_RATE_LIMIT = 3;
const FORGET_GLOBAL_RATE_LIMIT = 2000;

/** A forget POST with a raw body, from a given IP. */
function forget(body: string, ip = '203.0.113.7'): Request {
  return new Request('https://dorkos.ai/api/telemetry/forget', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': ip },
    body,
  });
}

const forgetId = (distinctId: string, ip?: string): Request =>
  forget(JSON.stringify({ distinctId }), ip);

/**
 * Run and clear every held `after()` callback. The job's waits are real timers
 * (the route passes no sleep), so fake `setTimeout` and step it until each job ends.
 */
async function runBackground(): Promise<void> {
  const tasks = background.splice(0);
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    for (const task of tasks) {
      let settled = false;
      const run = task().finally(() => {
        settled = true;
      });
      while (!settled) await vi.advanceTimersByTimeAsync(1000);
      await run;
    }
  } finally {
    vi.useRealTimers();
  }
}

/**
 * A fake PostHog: MERGED_ID has two ids, SINGLE_ID one, anything else none until
 * a `$set` capture creates its person.
 */
function fakePostHog() {
  const created = new Set<string>();
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.includes('?distinct_id=')) {
      const id = new URL(url).searchParams.get('distinct_id');
      if (id === MERGED_ID) return Response.json({ results: [{ distinct_ids: [id, SINGLE_ID] }] });
      if (id === SINGLE_ID)
        return Response.json({ results: [{ distinct_ids: [id], properties: {} }] });
      if (id && created.has(id)) {
        const properties = { dorkos_forget_requested: true };
        return Response.json({ results: [{ distinct_ids: [id], properties }] });
      }
      return Response.json({ results: [] });
    }
    if (url.includes('/batch')) {
      const batch = JSON.parse(String(init?.body)) as { batch: Array<{ distinct_id: string }> };
      for (const event of batch.batch) created.add(event.distinct_id);
      return Response.json({ status: 1 });
    }
    if (url.endsWith('/bulk_delete/')) return new Response(null, { status: 202 });
    throw new Error('unexpected fetch');
  });
}

let fetchSpy: ReturnType<typeof fakePostHog>;
let info: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  background.length = 0;
  resetForgetRateLimits();
  fetchSpy = fakePostHog();
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
  // No database here: the job's own-rows step fails quietly instead of reaching a
  // real one. That step is covered in lib/telemetry/__tests__/forget.
  vi.stubEnv('DATABASE_URL', '');
  // The full no-person path (create, poll, delete) is covered in lib/telemetry/__tests__/forget.
  env.POSTHOG_PROJECT_KEY = 'phc_test_fake';
  env.POSTHOG_FORGET_API_KEY = FORGET_KEY;
  env.POSTHOG_PROJECT_ID = '4242';
  env.NEXT_PUBLIC_POSTHOG_HOST = 'https://us.i.posthog.com';
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('POST /api/telemetry/forget — body', () => {
  it.each([
    ['an extra key', JSON.stringify({ distinctId: SINGLE_ID, version: '1.0.0' })],
    ['a non-uuid id', JSON.stringify({ distinctId: 'not-a-uuid' })],
    ['malformed JSON', '{"distinctId":'],
    ['no id', '{}'],
  ])('refuses %s with 400 and calls nothing', async (_label, body) => {
    const res = await POST(forget(body));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid' });
    expect(background).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses a body over the cap with 413 before parsing it', async () => {
    const res = await POST(forget(JSON.stringify({ distinctId: SINGLE_ID, pad: 'x'.repeat(300) })));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'too_large' });
    expect(background).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('POST /api/telemetry/forget — not configured', () => {
  it.each([
    ['the forget key', 'POSTHOG_FORGET_API_KEY'],
    ['the project id', 'POSTHOG_PROJECT_ID'],
    ['the project key', 'POSTHOG_PROJECT_KEY'],
  ] as const)('answers 503 unavailable for every id without %s', async (_label, name) => {
    env[name] = undefined;
    const answers = [];
    for (const id of [SINGLE_ID, UNKNOWN_ID]) {
      const res = await POST(forgetId(id));
      answers.push({ status: res.status, body: await res.text() });
    }
    expect(answers[0]).toEqual({
      status: 503,
      body: JSON.stringify({ accepted: false, reason: 'unavailable' }),
    });
    expect(answers[1]).toEqual(answers[0]);
    expect(background).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('POST /api/telemetry/forget — no oracle', () => {
  it('gives merged, single and unknown ids the same 202 and does the work afterwards', async () => {
    const answers = [];
    for (const id of [MERGED_ID, SINGLE_ID, UNKNOWN_ID]) {
      const res = await POST(forgetId(id));
      answers.push({
        status: res.status,
        body: await res.text(),
        headers: [...res.headers.entries()],
      });
    }
    expect(answers[0].status).toBe(202);
    expect(JSON.parse(answers[0].body)).toEqual({ accepted: true });
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);

    // Nothing reached PostHog while answering.
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(background).toHaveLength(3);

    await runBackground();
    // The merged id is left alone; the single and the unknown id are deleted.
    const deletes = fetchSpy.mock.calls
      .filter(([url]) => String(url).endsWith('/bulk_delete/'))
      .map(([, init]) => JSON.parse((init as RequestInit).body as string));
    expect(deletes).toEqual([
      { distinct_ids: [SINGLE_ID], delete_events: true },
      { distinct_ids: [UNKNOWN_ID], delete_events: true },
    ]);
  });

  it('never logs the ids or the key', async () => {
    for (const id of [MERGED_ID, SINGLE_ID, UNKNOWN_ID]) await POST(forgetId(id));
    await runBackground();
    const logged = JSON.stringify([...info.mock.calls, ...error.mock.calls]);
    expect(info).toHaveBeenCalled();
    for (const secret of [MERGED_ID, SINGLE_ID, UNKNOWN_ID, FORGET_KEY]) {
      expect(logged).not.toContain(secret);
    }
  });
});

describe('POST /api/telemetry/forget — limits', () => {
  const RATE_LIMITED = { error: 'rate_limited' };

  it('limits one IP', async () => {
    for (let i = 0; i < FORGET_IP_RATE_LIMIT; i += 1) {
      const id = `5e1c9a77-3b2d-4f8e-a6c0-${String(i).padStart(12, '0')}`;
      expect((await POST(forgetId(id, '198.51.100.1'))).status).toBe(202);
    }
    const res = await POST(forgetId(UNKNOWN_ID, '198.51.100.1'));
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toMatch(/^\d+$/);
    expect(await res.json()).toEqual(RATE_LIMITED);
  });

  it('limits one id across IPs', async () => {
    for (let i = 0; i < FORGET_ID_RATE_LIMIT; i += 1) {
      expect((await POST(forgetId(SINGLE_ID, `198.51.100.${i + 10}`))).status).toBe(202);
    }
    const res = await POST(forgetId(SINGLE_ID, '198.51.100.99'));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual(RATE_LIMITED);
  });

  it('holds a daily ceiling for the whole route, the same for every id', async () => {
    for (let i = 0; i < FORGET_GLOBAL_RATE_LIMIT; i += 1) consumeForgetGlobalQuota();
    const merged = await POST(forgetId(MERGED_ID, '198.51.100.20'));
    const unknown = await POST(forgetId(UNKNOWN_ID, '198.51.100.21'));
    expect(merged.status).toBe(429);
    expect(unknown.status).toBe(429);
    expect(await merged.json()).toEqual(RATE_LIMITED);
    expect(await unknown.json()).toEqual(RATE_LIMITED);
    expect(background).toHaveLength(0);
  });
});
