/**
 * `http.bodyField`: the whole JSON body arrives as one input field, so nothing in it can stand
 * in for what the path or the query says.
 */
import { describe, expect, it } from 'vitest';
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
