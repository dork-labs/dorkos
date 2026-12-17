/**
 * Where the channel hands a tools call (step W12): only with the home's own
 * record of the computer and the boot its connection named, only to a
 * registered server, and the home serves the tools features beside W14's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOME_CALLS } from '../../relay-endpoint.js';
import { serveTools, setWireToolsServer, type WireToolsCall } from '../index.js';

const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const call: WireToolsCall = {
  op: 'tools.list',
  agentId: '01KJXYKJYW4N8QGQ5W4GB6YA01',
  sessionId: '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b',
};
const signal = new AbortController().signal;
const rest = { callId: '01KJXYKJYW4N8QGQ5W4GB6YC01', hold: () => true };

afterEach(() => setWireToolsServer(undefined));

describe('serveTools', () => {
  it('hands the call on with the proven computer, its boot and the agreed features', async () => {
    const serve = vi.fn(async () => ({ tools: [] }));
    setWireToolsServer({ serve });
    const caller = { hostId: HOST, bootId: BOOT, agreed: ['tools.list'] as const, ...rest };
    await expect(serveTools(call, signal, caller)).resolves.toEqual({ tools: [] });
    expect(serve).toHaveBeenCalledWith(call, signal, caller);
  });

  it('fails the call with no record, no boot yet, or nothing registered', () => {
    const serve = vi.fn();
    setWireToolsServer({ serve });
    expect(() =>
      serveTools(call, signal, { hostId: undefined, bootId: BOOT, agreed: [], ...rest })
    ).toThrow(/no record/);
    expect(() =>
      serveTools(call, signal, { hostId: HOST, bootId: null, agreed: [], ...rest })
    ).toThrow(/boot/);
    setWireToolsServer(undefined);
    expect(() =>
      serveTools(call, signal, { hostId: HOST, bootId: BOOT, agreed: [], ...rest })
    ).toThrow(/No tools server/);
    expect(serve).not.toHaveBeenCalled();
  });

  it('is served by the home beside the reports', () => {
    for (const feature of ['tools.list', 'tools.call', 'tools.call.run', 'tools.call.marks']) {
      expect(HOME_CALLS.features).toContain(feature);
    }
  });
});
