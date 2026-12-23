/**
 * `connections.onEvent` across the boundary (spec `one-wake-and-watchers`
 * §10.3): the host binds an isolated child's handler only when the real ctx
 * has `connections`, and a delivery through the server's registry counts as
 * delivered only once the child answered. A throw in the child, or a child
 * that is gone, leaves the event for a retry.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ExtensionConnectionsApi } from '@dorkos/extension-api/server';
import { setup } from './fixtures.js';
import { createCtxConnections } from '../../../connections/ctx-connections.js';
import {
  createExtensionConnectionEvents,
  type ConnectionEventForApp,
} from '../../../connections/extension-connection-events.js';
import type { RetMessage } from '../../ipc-protocol.js';

const EVENT: ConnectionEventForApp = {
  eventId: 'row-1',
  service: 'github',
  eventType: 'pull_request.opened',
  title: 'PR opened',
  text: 'A made-up pull request was opened.',
  fields: { number: 7, draft: false },
  receivedAt: '2026-12-22T10:00:00.000Z',
};

/** A dispatcher whose real ctx has `connections`, backed by a fresh registry. */
function withConnections() {
  const t = setup();
  const events = createExtensionConnectionEvents();
  const { api } = createCtxConnections(
    'ext-a',
    { read: vi.fn(), status: vi.fn(async () => []) },
    {
      disposed: () => false,
      inert: () => () => undefined,
      signal: new AbortController().signal,
      events,
    }
  );
  (t.ctx as { connections?: ExtensionConnectionsApi }).connections = api;
  return { ...t, events };
}

/** The id of the one `rcall` the host sent. */
function rcallId(sent: { type: string }[]): number {
  const rcall = sent.find((m) => m.type === 'rcall') as { id: number } | undefined;
  if (!rcall) throw new Error('no rcall yet');
  return rcall.id;
}

describe('CtxDispatcher connections.onEvent', () => {
  // Purpose: a copy the host built no `connections` for binds nothing.
  it('refuses the binding when the real ctx has no connections', () => {
    const t = setup();
    t.handle({ type: 'expose', id: 1, path: 'connections.onEvent' });
    const ret = t.sent.find((m) => m.type === 'ret') as RetMessage;
    expect(ret).toMatchObject({ id: 1, ok: false });
    expect(ret.error?.code).toBe('EXTENSION_CONNECTION_NOT_DECLARED');
    expect(t.dispatcher.registrations).toBe(0);
  });

  // Purpose: delivery resolves only after the child's answer, so the inbox row stays until then.
  it('delivers only once the child answered', async () => {
    const t = withConnections();
    t.handle({ type: 'expose', id: 1, path: 'connections.onEvent' });
    let settled = false;
    const delivery = t.events.deliver('ext-a', EVENT).finally(() => (settled = true));
    await vi.waitFor(() => rcallId(t.sent));
    expect(t.sent.find((m) => m.type === 'rcall')).toMatchObject({
      handler: 1,
      method: 'onEvent',
      args: [EVENT],
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(settled).toBe(false);
    t.handle({ type: 'rret', id: rcallId(t.sent), ok: true });
    await expect(delivery).resolves.toBe('delivered');
  });

  // Purpose: a throw in the child rejects the delivery, so the worker retries later.
  it('rejects the delivery when the child handler throws', async () => {
    const t = withConnections();
    t.handle({ type: 'expose', id: 1, path: 'connections.onEvent' });
    const delivery = t.events.deliver('ext-a', EVENT);
    await vi.waitFor(() => rcallId(t.sent));
    t.handle({ type: 'rret', id: rcallId(t.sent), ok: false, error: { message: 'not yet' } });
    await expect(delivery).rejects.toThrow('not yet');
  });

  // Purpose: when the worker stops waiting, the child is told to cancel and the delivery rejects at once.
  it('cancels the child call when the worker stops waiting', async () => {
    const t = withConnections();
    t.handle({ type: 'expose', id: 1, path: 'connections.onEvent' });
    const stop = new AbortController();
    const delivery = t.events.deliver('ext-a', EVENT, stop.signal);
    await vi.waitFor(() => rcallId(t.sent));
    stop.abort();
    await expect(delivery).rejects.toThrow('cancelled');
    expect(t.sent).toContainEqual({ type: 'cancel', id: rcallId(t.sent) });
  });

  // Purpose: once the child is gone, nothing is registered, so the event waits for a retry.
  it('leaves no handler once the child is gone', async () => {
    const t = withConnections();
    t.handle({ type: 'expose', id: 1, path: 'connections.onEvent' });
    t.dispatcher.close();
    await expect(t.events.deliver('ext-a', EVENT)).resolves.toBe('no_handler');
  });
});
