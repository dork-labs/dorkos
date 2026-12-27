/**
 * The contract client's own guards (spec `publish-and-share` §13): the key goes
 * to `DORKOS_PUBLISH_URL` alone, so a redirect is refused, never followed; a
 * wait DorkOS Publish asks for is passed on held to an hour; and the origin
 * itself must be https but for this computer and test runs. The network is a
 * stub fetch; the key is made up.
 */
import { describe, expect, it } from 'vitest';

import { PUBLISH_URL_MESSAGE, publishUrlRefusal } from '../../../lib/publishing/publish-url.js';
import { CapabilityToolError } from '../../core/capabilities/capability-definition.js';
import { PUBLISH_SHARING_OFF } from '@dork-labs/cloud-api';

import {
  MAX_SERVICE_WAIT_MS,
  PublishServiceRefusal,
  PublishServiceUnreachable,
  createPublishClient,
} from '../publish-client.js';
import { serviceRefusal } from '../publishing-refusals.js';

const KEY = 'made-up-key-maya-0001';
const ORIGIN = 'https://publish.example.invalid';

/** A client over a stub fetch that answers one response and keeps what it was asked. */
function clientAnswering(res: () => Response) {
  const asked: RequestInit[] = [];
  const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
    asked.push(init ?? {});
    return res();
  };
  return { client: createPublishClient({ baseUrl: ORIGIN, key: KEY, fetch }), asked };
}

const rateLimited = (body: object, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ code: 'rate_limited', status: 429, ...body }), {
    status: 429,
    headers: { 'content-type': 'application/json', ...headers },
  });

/** The refusal a call raised. */
async function refusalOf(run: () => Promise<unknown>): Promise<PublishServiceRefusal> {
  const error = await run().then(
    () => undefined,
    (e: unknown) => e
  );
  if (!(error instanceof PublishServiceRefusal)) throw new Error(`no refusal: ${String(error)}`);
  return error;
}

describe('a call to DorkOS Publish', () => {
  it('refuses a redirect rather than follow it with the key', async () => {
    const { client, asked } = clientAnswering(
      () => new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 })
    );
    await client.listPages({});
    expect(asked).toHaveLength(1);
    expect(asked[0]?.redirect).toBe('error');
  });
});

describe('a 5xx answer from DorkOS Publish', () => {
  const answer = (status: number, body: object) => () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/problem+json' },
    });

  it('passes on the contract’s 501 sharing_off as a refusal, not an outage', async () => {
    // Purpose: fails if Cloud switching sharing off reads as "didn't answer".
    const { client } = clientAnswering(answer(501, PUBLISH_SHARING_OFF));
    const refusal = await refusalOf(() => client.key());
    expect(refusal.code).toBe('sharing_off');
    expect(refusal.status).toBe(501);
  });

  it.each([
    ['a 501 with another code', 501, { code: 'not_implemented' }],
    ['a 500 that says sharing_off', 500, PUBLISH_SHARING_OFF],
    ['a 503', 503, { code: 'temporarily_unavailable' }],
  ])('still treats %s as DorkOS Publish not answering', async (_what, status, body) => {
    // Purpose: fails if the exception widened past the one contract answer.
    const { client } = clientAnswering(answer(status, body));
    await expect(client.key()).rejects.toBeInstanceOf(PublishServiceUnreachable);
  });
});

describe('a wait DorkOS Publish asks for (C2)', () => {
  it.each([
    ['a body asking ten days', { retryAfterMs: 864_000_000 }, {}, MAX_SERVICE_WAIT_MS],
    ['a header asking a day', {}, { 'retry-after': '86400' }, MAX_SERVICE_WAIT_MS],
    ['a body asking two seconds', { retryAfterMs: 2_000 }, {}, 2_000],
    ['a header asking five seconds', {}, { 'retry-after': '5' }, 5_000],
    ['a negative body', { retryAfterMs: -1 }, {}, undefined],
  ])('passes on %s held to an hour', async (_what, body, headers, wait) => {
    const { client } = clientAnswering(() => rateLimited(body, headers));
    const refusal = await refusalOf(() => client.key());
    expect(refusal.retryAfterMs).toBe(wait);
  });

  it('answers the caller with the held wait', async () => {
    const { client } = clientAnswering(() => rateLimited({ retryAfterMs: 864_000_000 }));
    const answered = serviceRefusal(await refusalOf(() => client.key()));
    if (!(answered instanceof CapabilityToolError)) throw new Error('expected a tool refusal');
    expect(answered.payload).toMatchObject({
      code: 'PUBLISHING_RATE_LIMITED',
      retryAfterMs: MAX_SERVICE_WAIT_MS,
    });
  });
});

describe('DORKOS_PUBLISH_URL (C1)', () => {
  it.each([
    ['https://publish.example.com', false, undefined],
    ['http://localhost:4300', false, undefined],
    ['http://127.0.0.1:4300', false, undefined],
    ['http://publish.example.com', true, undefined],
    ['http://publish.example.com', false, PUBLISH_URL_MESSAGE],
    ['http://10.0.0.5:4300', false, PUBLISH_URL_MESSAGE],
    ['ftp://publish.example.com', true, PUBLISH_URL_MESSAGE],
  ] as const)('reads %s (test runtime %s) as %s', (url, testRuntime, answer) => {
    expect(publishUrlRefusal(url, testRuntime)).toBe(answer);
  });
});
