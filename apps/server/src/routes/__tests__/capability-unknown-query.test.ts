/**
 * `http.refuseUnknownQuery`: a write that refuses a query field it does not read, before its body
 * is looked at, as the file save recovery route did by hand.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import { mountPieceHarness, probe } from './mount-piece-harness.js';

const serve = mountPieceHarness();
let ran = 0;
const run = (input: unknown) => ({ input, ran: (ran += 1) });
const Input = z.object({ id: z.string(), name: z.string(), at: z.string().optional() });
const surface: HttpSurface = { method: 'post', path: '/api/probe-strict/{id}', query: ['at'] };
const strict = probe('probe.strict', { ...surface, refuseUnknownQuery: true }, run, Input);
const worded = probe(
  'probe.worded',
  {
    ...surface,
    path: '/api/probe-worded/{id}',
    refuseUnknownQuery: true,
    inputRefusal: { detail: 'No such app.' },
  },
  run,
  Input
);
const loose = probe('probe.loose', { ...surface, path: '/api/probe-loose/{id}' }, run, Input);

describe('http.refuseUnknownQuery', () => {
  it.each(['?draft=1', '?at=now&draft=1', '?draft', '?id=another', '?__proto__=1'])(
    'refuses %s and runs nothing, whatever the body',
    async (query) => {
      ran = 0;
      const { call } = serve([strict]);
      for (const body of [{ name: 'x' }, {}, [1]]) {
        const res = await call('post', `/api/probe-strict/a${query}`).send(body);
        expect([res.status, res.body.code]).toEqual([400, 'invalid_request']);
        expect(res.body.issues.formErrors).toEqual(['This address takes no such query field.']);
      }
      expect(ran).toBe(0);
    }
  );

  it('takes the fields it reads, and none', async () => {
    const { call } = serve([strict]);
    const res = await call('post', '/api/probe-strict/a?at=now').send({ name: 'x' });
    expect([res.status, res.body.input]).toEqual([200, { id: 'a', name: 'x', at: 'now' }]);
    expect((await call('post', '/api/probe-strict/a').send({ name: 'x' })).status).toBe(200);
  });

  it('answers in the action’s own sentence, with no issues', async () => {
    const { call } = serve([worded]);
    const { body } = await call('post', '/api/probe-worded/a?draft=1').send({ name: 'x' });
    expect([body.detail, body.issues]).toEqual(['No such app.', undefined]);
  });

  it('ignores the field where it is not declared, and by id', async () => {
    const { call, invoke } = serve([strict, loose]);
    const res = await call('post', '/api/probe-loose/a?draft=1').send({ name: 'x' });
    expect([res.status, res.body.input]).toEqual([200, { id: 'a', name: 'x' }]);
    const byId = await invoke('probe.strict', { id: 'a', name: 'x' }).query({ draft: '1' });
    expect(byId.status).toBe(200);
  });

  it('is only for a write', () => {
    const read = { method: 'get', path: '/api/probe-read', refuseUnknownQuery: true } as const;
    expect(() => serve([probe('probe.read', read)])).toThrow(/so it is a write/);
  });
});
