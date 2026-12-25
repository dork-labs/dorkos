/**
 * `http.answerHeaders`: a capability's own path says what its answer depends on and who may keep
 * it, once the input was accepted, on a success and on a handler's refusal alike.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CONNECTOR_AUTH_SETUP_HEADER } from '@dorkos/shared/connector-provider';
import { HTTP_VARY_HEADERS, PERSON_ONLY_CODE } from '@dorkos/shared/capabilities';
import { CapabilityToolError } from '../../services/core/capabilities/index.js';
import { mountPieceHarness, probe } from './mount-piece-harness.js';

const serve = mountPieceHarness();
const answerHeaders = {
  vary: ['Origin', 'x-dorkos-catalog-auth-setup'],
  cacheControl: 'private, no-store',
} as const;
const Query = z.object({ fail: z.enum(['refused', 'broken', 'unread']).optional() });
const read = (input: unknown) => {
  const { fail } = input as z.infer<typeof Query>;
  if (fail === 'refused') throw new CapabilityToolError({ code: 'NOT_FOUND', error: 'Not here.' });
  if (fail === 'unread') z.string().parse(5);
  if (fail === 'broken') throw new Error('made-up fault');
  return { ok: true };
};
const dressed = probe(
  'probe.dressed',
  { method: 'get', path: '/api/probe-dressed', answerHeaders },
  read,
  Query
);
const plain = probe('probe.plain', { method: 'get', path: '/api/probe-plain' }, read, Query);
const shown = (res: { headers: Record<string, string> }) => [
  res.headers.vary,
  res.headers['cache-control'],
];
const DRESSED = ['Origin, x-dorkos-catalog-auth-setup', 'private, no-store'];

describe('http.answerHeaders', () => {
  it('sets them on a success, a refusal and a fault, never on a 400 for the input', async () => {
    const { call } = serve([dressed, plain]);
    const undressed = shown(await call('get', '/api/probe-plain'));
    expect(undressed).not.toEqual(DRESSED);
    expect(shown(await call('get', '/api/probe-dressed'))).toEqual(DRESSED);
    const refused = await call('get', '/api/probe-dressed?fail=refused');
    expect([refused.status, ...shown(refused)]).toEqual([404, ...DRESSED]);
    const broken = await call('get', '/api/probe-dressed?fail=broken');
    expect([broken.status, ...shown(broken)]).toEqual([500, ...DRESSED]);
    // What the handler could not read is its own refusal, not the input's.
    const unread = await call('get', '/api/probe-dressed?fail=unread');
    expect([unread.status, ...shown(unread)]).toEqual([400, ...DRESSED]);
    const invalid = await call('get', '/api/probe-dressed?fail=nonsense');
    expect([invalid.status, ...shown(invalid)]).toEqual([400, ...undressed]);
  });

  it('leaves /invoke as it was', async () => {
    const { invoke } = serve([dressed, plain]);
    expect(shown(await invoke('probe.dressed'))).toEqual(shown(await invoke('probe.plain')));
  });

  it('never dresses a call refused before its input was read', async () => {
    const forPeople = probe(
      'probe.people',
      { method: 'get', path: '/api/probe-people', audience: 'person', answerHeaders },
      read
    );
    const res = await serve([forPeople])
      .call('get', '/api/probe-people')
      .set('X-DorkOS-Agent', 'made-up-token');
    expect([res.status, res.body.code]).toEqual([403, PERSON_ONLY_CODE.toLowerCase()]);
    expect(res.headers.vary).not.toBe(DRESSED[0]);
  });

  it('names the header the app catalog really reads', () => {
    expect(HTTP_VARY_HEADERS).toContain(CONNECTOR_AUTH_SETUP_HEADER);
  });

  it.each([
    ['no-store beside them', { noStore: true as const }, /no-store/],
    ['no Origin', { answerHeaders: { vary: [] } }, /Origin/],
    ['an unknown header', { answerHeaders: { vary: ['Origin', 'Cookie'] } }, /closed list/],
  ])('refuses to build a mount for %s', (_what, extra, message) => {
    const http = { method: 'get', path: '/api/probe-bad', answerHeaders, ...extra };
    expect(() => serve([probe('probe.bad', http as never)])).toThrow(message);
  });
});
