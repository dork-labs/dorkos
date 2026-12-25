/**
 * `http.callerFacts` for the window a call came from: the handler reads only what its surface
 * declares, off the request and never the input, on both doors.
 */
import { describe, expect, it } from 'vitest';
import type { CapabilityHandlerContext } from '../../services/core/capabilities/index.js';
import {
  CONNECTOR_AUTH_SETUP_HEADER,
  CONNECTOR_AUTH_SETUP_VERSION,
} from '@dorkos/shared/connector-provider';
import { FROM_NETWORK, mountPieceHarness, probe } from './mount-piece-harness.js';

const serve = mountPieceHarness();
let seen: CapabilityHandlerContext | undefined;
const look = (_input: unknown, context: CapabilityHandlerContext) => {
  seen = context;
  return { facts: { ...context.request?.callerFacts } };
};
const asks = probe(
  'probe.asks',
  {
    method: 'post',
    path: '/api/probe-asks',
    callerFacts: ['clientIdAsSent', 'connectorSetupAsked'],
  },
  look
);
const plain = probe('probe.plain', { method: 'post', path: '/api/probe-plain' }, look);
const FORGED = { clientIdAsSent: 'from-the-input', callerFacts: { clientIdAsSent: 'x' } };

describe('http.callerFacts, the window', () => {
  it('reads the headers as sent, on both doors, never the input', async () => {
    const { call, invoke } = serve([asks]);
    for (const send of [
      () => call('post', '/api/probe-asks').send(FORGED),
      () => invoke('probe.asks', FORGED),
    ]) {
      const none = await send();
      expect(none.body.facts).toEqual({ connectorSetupAsked: false });
      const both = await send()
        // Not a valid window id: this fact says what was sent, where the strict one refuses.
        .set('X-Client-Id', 'window 1!')
        .set(CONNECTOR_AUTH_SETUP_HEADER, CONNECTOR_AUTH_SETUP_VERSION);
      expect(both.body.facts).toEqual({ clientIdAsSent: 'window 1!', connectorSetupAsked: true });
    }
  });

  it('gives an undeclared capability none, and neither an in-process call', async () => {
    const { call, registry } = serve([asks, plain]);
    await call('post', '/api/probe-plain').set('X-Client-Id', 'window-1').expect(200);
    expect(seen!.request).toBeDefined();
    expect(seen!.request).not.toHaveProperty('callerFacts');
    await registry.invoke('probe.asks', FORGED, {});
    expect(seen!.request?.callerFacts).toBeUndefined();
  });

  it('goes on without a sheet only at this computer, while no owner exists', async () => {
    const desk = probe(
      'probe.desk',
      { method: 'get', path: '/api/probe-desk', callerFacts: ['goesOnWithoutSheet'] },
      look
    );
    expect((await serve([desk]).call('get', '/api/probe-desk')).body.facts).toEqual({
      goesOnWithoutSheet: true,
    });
    const away = serve([desk], { before: FROM_NETWORK });
    expect((await away.call('get', '/api/probe-desk')).body.facts).toEqual({
      goesOnWithoutSheet: false,
    });
  });

  it('is frozen, so no handler can rewrite an answer', async () => {
    await serve([asks]).call('post', '/api/probe-asks').expect(200);
    const facts = seen!.request!.callerFacts!;
    expect(() => Object.assign(facts, { clientIdAsSent: 'y' })).toThrow(TypeError);
  });

  it('refuses to build a mount for a fact off the closed list', () => {
    const http = { method: 'post', path: '/api/probe-bad', callerFacts: ['cookie'] };
    expect(() => serve([probe('probe.bad', http as never)])).toThrow(/closed list/);
  });
});
