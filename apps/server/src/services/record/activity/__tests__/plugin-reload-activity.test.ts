import { describe, it, expect, vi } from 'vitest';
import type { ActivityService } from '../activity-service.js';
import { createPluginReloadActivityWriter } from '../plugin-reload-activity.js';
import type { PaidPluginReload } from '../../../runtimes/claude-code/messaging/plugin-reload-policy.js';

/** A feed writer that records what it was handed. */
function fakeActivity() {
  const emit = vi.fn().mockResolvedValue(undefined);
  return { service: { emit } as unknown as ActivityService, emit };
}

const BASE: PaidPluginReload = {
  sessionId: 'sess-1',
  deferred: false,
  heldMs: 0,
  release: undefined,
  contextTokens: 42_000,
  impact: {
    mcpServersAdded: ['plugin:flow:linear'],
    mcpServersRemoved: [],
    lspToolChange: 'adds',
  },
};

describe('createPluginReloadActivityWriter', () => {
  it('records a reload paid on the spot', () => {
    const { service, emit } = fakeActivity();

    createPluginReloadActivityWriter(service)(BASE);

    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorType: 'system',
        category: 'system',
        eventType: 'plugins.reloaded',
        resourceType: 'session',
        resourceId: 'sess-1',
        summary: 'Switched on new plugins in a chat',
      })
    );
  });

  it('carries the estimate the session never sees', () => {
    const { service, emit } = fakeActivity();

    createPluginReloadActivityWriter(service)(BASE);

    expect(emit.mock.calls[0]?.[0].metadata).toEqual({
      contextTokens: 42_000,
      deferred: false,
      heldMs: 0,
      release: null,
      mcpServersAdded: 1,
      mcpServersRemoved: 0,
      lspToolChange: 'adds',
    });
  });

  it.each([
    // A reload the runtime finally applied for nothing cost nothing.
    ['cache-cold', 7 * 60_000, 'Switched on new plugins in a chat once it was free, 7 min later'],
    // A real wait never rounds down to zero minutes.
    ['ceiling', 900, 'Switched on new plugins in a chat after waiting 1 min for a quiet moment'],
    // A reload paid at the ceiling is never called free.
    [
      'ceiling',
      15 * 60_000,
      'Switched on new plugins in a chat after waiting 15 min for a quiet moment',
    ],
    ['hand-triggered', 60_000, 'Switched on new plugins in a chat because you asked for them now'],
  ] as const)('words a deferred reload released by %s after %i ms', (release, heldMs, summary) => {
    const { service, emit } = fakeActivity();

    createPluginReloadActivityWriter(service)({ ...BASE, deferred: true, heldMs, release });

    expect(emit.mock.calls[0]?.[0].summary).toBe(summary);
  });

  it('records an unknown conversation size as unknown, not as zero', () => {
    const { service, emit } = fakeActivity();

    createPluginReloadActivityWriter(service)({ ...BASE, contextTokens: undefined });

    expect(emit.mock.calls[0]?.[0].metadata?.contextTokens).toBeNull();
  });

  it('links to the session the reload happened in', () => {
    const { service, emit } = fakeActivity();

    createPluginReloadActivityWriter(service)({ ...BASE, sessionId: 'a b/c' });

    // Built by `@dorkos/shared/session-link`, which writes a query the way the
    // client router does: a space is `+`, which the router reads back as one.
    expect(emit.mock.calls[0]?.[0].linkPath).toBe('/session?session=a+b%2Fc');
  });

  it('puts no money in the words a person reads', () => {
    const { service, emit } = fakeActivity();

    createPluginReloadActivityWriter(service)({ ...BASE, deferred: true, release: 'cache-cold' });

    expect(emit.mock.calls[0]?.[0].summary).not.toMatch(/\$|usd|cent|token|cache/i);
  });
});
