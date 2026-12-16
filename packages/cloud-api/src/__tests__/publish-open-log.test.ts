/**
 * DorkOS Publish's open log (`PublishOpenLogSchema`): how each opener got in.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import * as api from '../index.js';

const fixturesRoot = path.resolve(import.meta.dirname, '..', '..', 'fixtures', 'v1', 'publish');

/** A published example from `fixtures/v1/publish`. */
function fixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(fixturesRoot, name), 'utf8')) as Record<string, unknown>;
}

describe('the open log', () => {
  it('reads an open by link as link, with no address, and round-trips it', () => {
    const log = fixture('open-log-link.json');
    const parsed = api.PublishOpenLogSchema.parse(log);
    expect(parsed).toEqual(log);
    expect(parsed.items[0]).toEqual({ at: '2026-01-02T12:10:00Z', way: 'link' });
  });

  it('knows every way in a page has, and reads a later one as unrecognised', () => {
    const at = '2026-01-02T12:00:00Z';
    for (const way of ['owner', 'list', 'password', 'link']) {
      const parsed = api.PublishOpenLogSchema.parse({ items: [{ at, way }], nextCursor: null });
      expect(parsed.items[0]?.way, way).toBe(way);
    }
    const later = api.PublishOpenLogSchema.parse({
      items: [{ at, way: 'a_later_way' }],
      nextCursor: null,
    });
    expect(later.items[0]?.way).toBe(api.UNRECOGNISED);
  });
});
