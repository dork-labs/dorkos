// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTelemetryCardMethods } from '../telemetry-card-methods';

const BROWSER = { timeZone: 'America/Chicago', locale: 'en-US' };

function stubFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ recorded: false, channelNotice: null })))
  );
}

function sentKey(): string | null {
  const init = vi.mocked(globalThis.fetch).mock.calls.at(-1)![1] as RequestInit;
  return new Headers(init.headers).get('x-dorkos-card-key');
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { electronAPI?: unknown }).electronAPI;
});

describe('the sharing card report', () => {
  it('sends the desktop app’s key from its own window', async () => {
    stubFetch();
    (window as { electronAPI?: unknown }).electronAPI = {
      getSharingCardKey: async () => 'made-up-card-key',
    };
    await createTelemetryCardMethods('http://localhost:4242/api').reportTelemetryCardShown(BROWSER);
    expect(sentKey()).toBe('made-up-card-key');
  });

  it('sends no key outside the desktop app', async () => {
    stubFetch();
    await createTelemetryCardMethods('http://localhost:4242/api').reportTelemetryCardShown(BROWSER);
    expect(sentKey()).toBeNull();
  });
});
