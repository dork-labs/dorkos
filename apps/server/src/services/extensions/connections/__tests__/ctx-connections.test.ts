/**
 * `ctx.connections.onEvent` for one instance (spec `one-wake-and-watchers`
 * §10.3): it registers with the registry under the ctx's own extension id,
 * one handler at a time, and `release` (shutdown or reload) removes it, so a
 * stopped app gets no event and the row waits for a retry.
 */
import { describe, expect, it, vi } from 'vitest';
import { createCtxConnections, type CtxConnectionsOptions } from '../ctx-connections.js';
import {
  createExtensionConnectionEvents,
  type ConnectionEventForApp,
} from '../extension-connection-events.js';

const EVENT: ConnectionEventForApp = {
  eventId: 'row-9',
  service: 'linear',
  eventType: 'issue.created',
  title: 'Issue created',
  text: 'A made-up issue.',
  fields: {},
  receivedAt: '2026-12-22T10:00:00.000Z',
};

/** One instance's connections over a fresh registry. */
function build(overrides: Partial<CtxConnectionsOptions> = {}) {
  const events = createExtensionConnectionEvents();
  const inert = vi.fn(() => () => undefined);
  const host = {
    read: vi.fn(async () => ({ status: 'success' as const, data: 1 })),
    status: vi.fn(async () => []),
  };
  const built = createCtxConnections('ext-b', host, {
    disposed: () => false,
    inert,
    signal: new AbortController().signal,
    events,
    ...overrides,
  });
  return { ...built, events, inert, host };
}

describe('createCtxConnections onEvent', () => {
  // Purpose: the handler is registered under the ctx's id and gets the event.
  it('registers under its own extension id', async () => {
    const t = build();
    const handler = vi.fn();
    t.api.onEvent(handler);
    await expect(t.events.deliver('ext-b', EVENT)).resolves.toBe('delivered');
    expect(handler).toHaveBeenCalledWith(EVENT, undefined);
    await expect(t.events.deliver('ext-other', EVENT)).resolves.toBe('no_handler');
  });

  // Purpose: a second handler replaces the first; its unsubscribe leaves none.
  it('keeps one handler, and unsubscribes', async () => {
    const t = build();
    const first = vi.fn();
    const second = vi.fn();
    t.api.onEvent(first);
    const off = t.api.onEvent(second);
    await t.events.deliver('ext-b', EVENT);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    off();
    await expect(t.events.deliver('ext-b', EVENT)).resolves.toBe('no_handler');
  });

  // Purpose: shutdown or reload releases it whatever the app did, and later calls throw.
  it('is released on shutdown and refuses afterwards', async () => {
    const t = build();
    t.api.onEvent(vi.fn());
    t.release();
    await expect(t.events.deliver('ext-b', EVENT)).resolves.toBe('no_handler');
    expect(() => t.api.onEvent(vi.fn())).toThrow('shut down or reloaded');
  });

  // Purpose: a given-up instance registers nothing; a non-function is refused.
  it('registers nothing once disposed, and refuses a non-function', async () => {
    const disposed = build({ disposed: () => true });
    disposed.api.onEvent(vi.fn());
    expect(disposed.inert).toHaveBeenCalledWith('connections.onEvent');
    await expect(disposed.events.deliver('ext-b', EVENT)).resolves.toBe('no_handler');
    expect(() => build().api.onEvent('nope' as never)).toThrow(TypeError);
  });

  // Purpose: reads still go through the host with the instance's signal, and stop once disposed.
  it('reads through the host until disposed', async () => {
    const t = build();
    await t.api.read('LINEAR_LIST_LINEAR_PROJECTS');
    expect(t.host.read).toHaveBeenCalledWith(
      'LINEAR_LIST_LINEAR_PROJECTS',
      undefined,
      expect.any(AbortSignal)
    );
    await expect(build({ disposed: () => true }).api.read('X')).rejects.toThrow('stopped');
  });
});
