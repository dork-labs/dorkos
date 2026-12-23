import { describe, it, expect, vi } from 'vitest';
import { ownPageIdOf, ownPageViewUrl } from '@dorkos/shared/canvas-media-url';
import { requestOwnPageView } from '../own-page-view';
import { classifyBrowserTarget } from '../browser-url';

/** A transport whose page view answers `view`, or throws `error`. */
function answering(view: { url: unknown; matchesPublished: unknown } | { status?: number }) {
  return {
    createPageView: vi.fn(async () => {
      if ('url' in view) return view as { url: string; matchesPublished: boolean };
      throw view.status === undefined
        ? new TypeError('Failed to fetch')
        : Object.assign(new Error('refused'), { status: view.status });
    }),
  };
}

describe('own page addresses', () => {
  it('round-trips a page id and is classified as the owner’s own page', () => {
    const url = ownPageViewUrl('pg_123');
    expect(ownPageIdOf(url)).toBe('pg_123');
    expect(classifyBrowserTarget(url)).toEqual({ mode: 'own-page', pageId: 'pg_123' });
    expect(ownPageIdOf('/api/pages/pg_123/view/extra')).toBeNull();
  });
});

describe('requestOwnPageView', () => {
  const VIEW = 'http://127.0.0.1:4242/api/page-views/tok/';

  it('frames the copy the owner is given, and says when it differs from what is published', async () => {
    const transport = answering({ url: VIEW, matchesPublished: false });
    expect(await requestOwnPageView(transport, 'pg_123')).toEqual({
      state: 'ok',
      url: VIEW,
      matchesPublished: false,
    });
    expect(transport.createPageView).toHaveBeenCalledWith('pg_123');
  });

  it('keeps the page private from anyone who is not its owner', async () => {
    expect(await requestOwnPageView(answering({ status: 403 }), 'pg_123')).toEqual({
      state: 'private',
    });
    expect(await requestOwnPageView(answering({ status: 401 }), 'pg_123')).toEqual({
      state: 'private',
    });
  });

  it('never frames an address off its own copy route', async () => {
    const elsewhere = answering({ url: 'https://elsewhere.example/', matchesPublished: true });
    expect(await requestOwnPageView(elsewhere, 'pg_123')).toEqual({ state: 'unreachable' });
  });

  it('tells a missing page from an unreachable server', async () => {
    expect(await requestOwnPageView(answering({ status: 404 }), 'pg_123')).toEqual({
      state: 'gone',
    });
    expect(await requestOwnPageView(answering({}), 'pg_123')).toEqual({ state: 'unreachable' });
    expect(await requestOwnPageView(answering({ status: 500 }), 'pg_123')).toEqual({
      state: 'unreachable',
    });
  });
});
