/**
 * `http.bodyField`: the whole JSON body arrives as one input field, so nothing in it can stand
 * in for what the path or the query says.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CapabilityToolError } from '../../services/core/capabilities/index.js';
import { mountPieceHarness, probe } from './mount-piece-harness.js';

const serve = mountPieceHarness();
const echo = (input: unknown) => ({ input });
const whole = probe(
  'probe.whole',
  { method: 'post', path: '/api/probe-whole/{id}', query: ['at'], bodyField: 'event' },
  echo
);
const spread = probe('probe.spread', { method: 'post', path: '/api/probe-spread/{id}' }, echo);

describe('http.bodyField', () => {
  it('keeps the body apart from the path and the query', async () => {
    const { call } = serve([whole]);
    const body = { id: 'another', at: 'then', event: 'x', type: 'ping' };
    const res = await call('post', '/api/probe-whole/doc-1?at=now').send(body);
    expect(res.body.input).toEqual({ id: 'doc-1', at: 'now', event: body });
  });

  it('passes a list on whole, and leaves the field out when no body came', async () => {
    const { call } = serve([whole]);
    expect((await call('post', '/api/probe-whole/doc-1').send([1])).body.input).toEqual({
      id: 'doc-1',
      event: [1],
    });
    expect((await call('post', '/api/probe-whole/doc-1')).body.input).toEqual({ id: 'doc-1' });
  });

  it('takes the same fields on /invoke, and changes nothing where it is not declared', async () => {
    const { call, invoke } = serve([whole, spread]);
    const input = { id: 'doc-1', event: { type: 'ping' } };
    expect((await invoke('probe.whole', input)).body.input).toEqual(input);
    const res = await call('post', '/api/probe-spread/doc-1').send({ id: 'another', type: 'ping' });
    expect(res.body.input).toEqual({ id: 'doc-1', type: 'ping' });
  });

  it('lets the handler answer for a list itself where its field is open, on its own path', async () => {
    const Body = z.object({ agentId: z.string() });
    const claim = probe(
      'probe.claim',
      { method: 'post', path: '/api/probe-claim/{id}', bodyField: 'claim' },
      (input) => {
        const { id, claim: body } = input as { id: string; claim?: unknown };
        if (id !== 'waiting') throw new CapabilityToolError({ code: 'NOT_FOUND', error: 'none' });
        return Body.parse(body ?? {});
      },
      z.object({ id: z.string(), claim: z.unknown() })
    );
    const { call } = serve([claim]);
    for (const body of [[1], [], {}, { agentId: 5 }]) {
      expect((await call('post', '/api/probe-claim/unknown').send(body)).status).toBe(404);
      const known = await call('post', '/api/probe-claim/waiting').send(body);
      expect([known.status, known.body.code]).toEqual([400, 'invalid_request']);
      // The issues name the body's own fields, as a hand route that parsed the body named them.
      expect(known.body.issues).toEqual(z.flattenError(Body.safeParse(body).error!));
    }
    const ok = await call('post', '/api/probe-claim/waiting').send({ agentId: 'a', id: 'unknown' });
    expect([ok.status, ok.body]).toEqual([200, { agentId: 'a' }]);
  });

  it.each([
    ['a read', { method: 'get' }, /reads a body/],
    ['a field the path fills', { bodyField: 'id' }, /fills nothing else/],
    ['a field the query fills', { query: ['event'] }, /fills nothing else/],
    ['a body matched to the path', { bodyMustMatchPath: true }, /not both/],
  ])('refuses to build a mount for %s', (_what, extra, message) => {
    const http = { method: 'post', path: '/api/probe-bad/{id}', bodyField: 'event', ...extra };
    expect(() => serve([probe('probe.bad', http as never)])).toThrow(message);
  });
});
