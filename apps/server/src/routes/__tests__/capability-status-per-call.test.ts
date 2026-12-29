/**
 * `http.successes`: the handler picks one of its declared statuses for each call, `204` with no
 * body among them; `/invoke` keeps answering `200`, and a surface that declares none is unchanged.
 */
import { describe, expect, it } from 'vitest';
import { ownRefusals } from '../../services/core/capabilities/capability-definition.js';
import { mintHttpAnswer } from '../../services/core/capabilities/context/http-answer.js';
import { mountPieceHarness, probe } from './mount-piece-harness.js';

const serve = mountPieceHarness();
const pick = (input: unknown, context: Parameters<Parameters<typeof probe>[2] & object>[1]) => {
  const { status } = input as { status?: 200 | 201 | 202 | 204 };
  if (status) context.httpAnswer?.status(status);
  return { status: status ?? null };
};
const picks = probe(
  'probe.pick',
  { method: 'post', path: '/api/probe-pick', successes: [201, 204] },
  pick
);
/** The same handler with nothing declared. */
const plain = probe(
  'probe.plain',
  { method: 'post', path: '/api/probe-plain', success: 201 },
  pick
);

describe('http.successes', () => {
  it('answers the status the handler picked, and the declared one when it picked none', async () => {
    const { call } = serve([picks]);
    const made = await call('post', '/api/probe-pick').send({ status: 201 });
    expect([made.status, made.body]).toEqual([201, { status: 201 }]);
    const empty = await call('post', '/api/probe-pick').send({ status: 204 });
    expect([empty.status, empty.text]).toEqual([204, '']);
    const usual = await call('post', '/api/probe-pick').send({});
    expect([usual.status, usual.body]).toEqual([200, { status: null }]);
  });

  it('answers 200 with the result on /invoke, whatever was picked', async () => {
    const { invoke } = serve([picks]);
    for (const status of [201, 204]) {
      const res = await invoke('probe.pick', { status });
      expect([res.status, res.body]).toEqual([200, { status }]);
    }
  });

  it('never answers a status the surface does not declare', async () => {
    const { call, invoke } = serve([picks]);
    expect((await call('post', '/api/probe-pick').send({ status: 202 })).status).toBe(500);
    expect((await invoke('probe.pick', { status: 202 })).status).toBe(500);
  });

  it('gives a surface that declares none no choice, and drops a look-alike', async () => {
    const { call, registry } = serve([plain, picks]);
    expect((await call('post', '/api/probe-plain').send({ status: 204 })).status).toBe(201);
    expect(mintHttpAnswer(plain.surfaces.http)).toBeUndefined();
    let asked = false;
    await registry.invoke('probe.pick', { status: 201 }, {
      httpAnswerPass: { choice: { status: () => (asked = true) } },
    } as never);
    expect(asked).toBe(false);
  });

  it('refuses to build a mount for an empty list', () => {
    expect(() =>
      serve([probe('probe.none', { method: 'post', path: '/api/probe-none', successes: [] })])
    ).toThrow(/at least one/);
  });
});

describe('a declared 429', () => {
  it('answers its own code and sentence on both doors', async () => {
    const refusals = ownRefusals({
      TERMINAL_LIMIT: {
        status: 429,
        code: 'terminal_limit',
        detail: 'Too many made-up terminals are open.',
        when: 'as many as one server may hold are open',
      },
    });
    const full = {
      ...probe('probe.full', { method: 'post', path: '/api/probe-full' }, () => {
        throw refusals.refuse('TERMINAL_LIMIT');
      }),
      httpErrors: refusals.httpErrors,
    };
    const { call, invoke } = serve([full]);
    for (const res of [await call('post', '/api/probe-full'), await invoke('probe.full')]) {
      expect([res.status, res.body.code, res.body.detail]).toEqual([
        429,
        'terminal_limit',
        'Too many made-up terminals are open.',
      ]);
    }
  });
});
