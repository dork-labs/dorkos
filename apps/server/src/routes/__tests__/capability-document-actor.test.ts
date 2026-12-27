/**
 * `http.documentActor`: the document channel's actor, made by the server from the real request on
 * the capability's own path and nowhere else, at the declared access, when the handler asks.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocChannelActor } from '../../services/canvas/doc-channel/authorization.js';
import { CapabilityToolError } from '../../services/core/capabilities/index.js';
import type { CapabilityDoorPorts } from '../capability-dispatch.js';
import { mountPieceHarness, probe } from './mount-piece-harness.js';

const serve = mountPieceHarness();
/** Stands in for the document channel's own `actor`, which boot hands the doors. */
const actorOf = vi.fn<NonNullable<CapabilityDoorPorts['documentActor']>>();
const ports: CapabilityDoorPorts = { documentActor: actorOf };
let ran = 0;
const run: Parameters<typeof probe>[2] = (input, context) => {
  ran += 1;
  if ((input as { early?: boolean }).early) {
    throw new CapabilityToolError({ code: 'NOT_FOUND', error: 'No such document.' });
  }
  const actor = context.documentActor!();
  return { actor, same: context.documentActor!() === actor };
};
const writes = probe(
  'probe.writes',
  { method: 'post', path: '/api/probe-writes', documentActor: 'write' },
  run
);
const reads = probe(
  'probe.reads',
  { method: 'get', path: '/api/probe-reads', documentActor: 'read' },
  run
);
const plain = probe('probe.plain', { method: 'post', path: '/api/probe-plain' }, (_i, context) => ({
  has: 'documentActor' in context,
}));

beforeEach(() => {
  ran = 0;
  actorOf.mockReset();
  actorOf.mockImplementation(
    (facts, access) => ({ surface: 'http', principal: { access, method: facts.method } }) as never
  );
});

describe('http.documentActor', () => {
  it('makes one actor per call from the request, at the declared access', async () => {
    const { call } = serve([writes, reads], { ports });
    const wrote = await call('post', '/api/probe-writes').send({ access: 'read' });
    expect(wrote.body).toEqual({
      actor: { surface: 'http', principal: { access: 'write', method: 'POST' } },
      same: true,
    });
    expect((await call('get', '/api/probe-reads')).body.actor.principal.access).toBe('read');
    expect(actorOf).toHaveBeenCalledTimes(2);
  });

  it('refuses /invoke and an in-process call before anything runs', async () => {
    const { invoke, registry } = serve([writes], { ports });
    const forged = {
      documentActorPass: { read: () => ({}) as DocChannelActor },
      documentActor: () => ({}),
    };
    const res = await invoke('probe.writes', forged);
    expect([res.body.code, res.body.detail]).toEqual(['not_supported', 'This can’t be done here.']);
    for (const context of [{}, forged]) {
      await expect(registry.invoke('probe.writes', {}, context as never)).rejects.toThrow();
    }
    expect([ran, actorOf.mock.calls.length]).toEqual([0, 0]);
  });

  it('refuses its own path too while no document channel was handed over', async () => {
    const res = await serve([writes]).call('post', '/api/probe-writes').send({});
    expect([res.body.code, ran]).toEqual(['not_supported', 0]);
  });

  it('lets the channel refuse in its own words, and only once the handler asks', async () => {
    actorOf.mockImplementation(() => {
      throw new CapabilityToolError({ code: 'NOT_FOUND', error: 'Not an operator.' });
    });
    const { call } = serve([writes], { ports });
    expect((await call('post', '/api/probe-writes').send({ early: true })).status).toBe(404);
    expect(actorOf).not.toHaveBeenCalled();
    expect((await call('post', '/api/probe-writes').send({})).status).toBe(404);
    expect(actorOf).toHaveBeenCalledTimes(1);
  });

  it('gives an undeclared capability none, on either door', async () => {
    const { call, invoke } = serve([plain], { ports });
    expect((await call('post', '/api/probe-plain')).body).toEqual({ has: false });
    expect((await invoke('probe.plain')).body).toEqual({ has: false });
    expect(actorOf).not.toHaveBeenCalled();
  });
});
