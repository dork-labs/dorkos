/**
 * `connections.onEvent` with more than one isolated app (spec
 * `one-wake-and-watchers` §10.3, Security's O5 condition 6). Each app's real
 * child proxy talks to its own host dispatcher, and every app's real
 * `ctx.connections` shares one event registry, as on a running server.
 *
 * - The host binds a child's handler to that app's OWN ctx, so the registry
 *   keys it by the host's extension id. Nothing the child sends names an app.
 * - An event for one app never reaches another app's handler.
 * - An app the host gave no connections has no `ctx.connections` at all, the
 *   same synchronous shape as in-process, and a binding forged over the wire
 *   is refused by the host, which is the real check.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  AgentSendError,
  InboxLimitError,
  InboxLinkError,
  StartWorkError,
  type ExtensionConnectionsApi,
} from '@dorkos/extension-api/server';
import { fakeCtx } from './fixtures.js';
import { CtxDispatcher } from '../../ctx-dispatcher.js';
import { createProxyCtx, type ProxyCtx } from '../../child/proxy-ctx.js';
import type { CtxChildMessage, HostMessage, RetMessage } from '../../ipc-protocol.js';
import { createCtxConnections } from '../../../connections/ctx-connections.js';
import {
  createExtensionConnectionEvents,
  type ConnectionEventForApp,
  type ExtensionConnectionEvents,
} from '../../../connections/extension-connection-events.js';

const EVENT: ConnectionEventForApp = {
  eventId: 'row-9',
  service: 'github',
  eventType: 'pull_request.opened',
  title: 'PR opened',
  text: 'A made-up pull request was opened.',
  fields: { number: 12 },
  receivedAt: '2026-12-22T10:00:00.000Z',
};

const errors = {
  AgentSendError: AgentSendError as never,
  InboxLimitError: InboxLimitError as never,
  InboxLinkError: InboxLinkError as never,
  StartWorkError: StartWorkError as never,
};

/** One isolated app: its real child proxy wired to its own host dispatcher. */
interface App {
  proxy: ProxyCtx;
  dispatcher: CtxDispatcher;
  /** Every message the host sent this app's child. */
  toChild: HostMessage[];
}

/** Start one app. With `events`, the host builds its ctx with `connections` on that registry. */
function startApp(id: string, events?: ExtensionConnectionEvents): App {
  const fake = fakeCtx();
  if (events) {
    const { api } = createCtxConnections(
      id,
      { read: vi.fn(), status: vi.fn(async () => []) },
      {
        disposed: () => false,
        inert: () => () => undefined,
        signal: new AbortController().signal,
        events,
      }
    );
    (fake.ctx as { connections?: ExtensionConnectionsApi }).connections = api;
  }
  const toChild: HostMessage[] = [];
  const ref: { proxy?: ProxyCtx } = {};
  const dispatcher = new CtxDispatcher({
    extensionId: id,
    displayName: id,
    ctx: fake.ctx,
    allowAgents: false,
    send: (message) => {
      toChild.push(message);
      ref.proxy?.receive(message);
      return true;
    },
    slots: { acquire: () => true, release: () => undefined },
    logger: { warn: () => undefined },
  });
  const proxy = createProxyCtx({
    send: (message) => dispatcher.handle(message as CtxChildMessage),
    init: {
      extensionId: id,
      displayName: id,
      allowAgents: false,
      connections: events !== undefined,
      personRefusal: {
        type: 'urn:dorkos:problem:person_only',
        title: 'Only a person can do that, not an agent.',
        status: 403,
        code: 'person_only',
        detail: 'Ask a person to do it in DorkOS.',
      },
      tools: [],
      ctx: { extensionDir: `/ext/${id}`, dorkHome: '/dork', filesDir: `/dork/files/${id}` },
    },
    errors,
    log: () => undefined,
  });
  ref.proxy = proxy;
  return { proxy, dispatcher, toChild };
}

describe('connections.onEvent across two isolated apps', () => {
  // Purpose: an event delivered for one app id reaches only that app's handler.
  it("never hands one app's event to another app", async () => {
    const events = createExtensionConnectionEvents();
    const alpha = startApp('pr-pal', events);
    const beta = startApp('issue-buddy', events);
    const heardByAlpha = vi.fn();
    const heardByBeta = vi.fn();
    alpha.proxy.ctx.connections!.onEvent(heardByAlpha);
    beta.proxy.ctx.connections!.onEvent(heardByBeta);

    await expect(events.deliver('pr-pal', EVENT)).resolves.toBe('delivered');
    expect(heardByAlpha).toHaveBeenCalledWith(EVENT);
    expect(heardByBeta).not.toHaveBeenCalled();

    await expect(events.deliver('issue-buddy', EVENT)).resolves.toBe('delivered');
    expect(heardByBeta).toHaveBeenCalledOnce();
    expect(heardByAlpha).toHaveBeenCalledOnce();
  });

  // Purpose: the host binds to its own ctx; a child naming another app in its message changes nothing.
  it("binds a forged binding to the sender's own id, never the one it names", async () => {
    const events = createExtensionConnectionEvents();
    startApp('pr-pal', events);
    const beta = startApp('issue-buddy', events);
    beta.dispatcher.handle({
      type: 'expose',
      id: 99,
      path: 'connections.onEvent',
      name: 'pr-pal',
      methods: ['onEvent'],
    });
    expect(beta.dispatcher.registrations).toBe(1);
    await expect(events.deliver('pr-pal', EVENT)).resolves.toBe('no_handler');
    expect(beta.toChild.some((m) => m.type === 'rcall')).toBe(false);
  });

  // Purpose: an app with no connections declared can't register, in the child or over the wire.
  it('refuses an app with no connections declared', async () => {
    const events = createExtensionConnectionEvents();
    const gamma = startApp('plain-notes');
    // No member at all: calling it throws at once, as in-process.
    expect('connections' in gamma.proxy.ctx).toBe(false);
    expect(() =>
      (gamma.proxy.ctx as { connections?: ExtensionConnectionsApi }).connections!.onEvent(vi.fn())
    ).toThrow(TypeError);
    // The host is the real check: a binding sent anyway is refused and binds nothing.
    gamma.dispatcher.handle({ type: 'expose', id: 5, path: 'connections.onEvent' });
    const ret = gamma.toChild.find((m) => m.type === 'ret' && m.id === 5) as RetMessage;
    expect(ret).toMatchObject({ ok: false, error: { code: 'EXTENSION_CONNECTION_NOT_DECLARED' } });
    expect(gamma.dispatcher.registrations).toBe(0);
    await expect(events.deliver('plain-notes', EVENT)).resolves.toBe('no_handler');
  });
});
