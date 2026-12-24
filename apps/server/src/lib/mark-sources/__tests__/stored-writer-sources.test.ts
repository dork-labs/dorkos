/**
 * What a room post keeps of its writer chats' sources (`room_entries.writer_sources`, spec
 * `fewer-asks` §8.2.1): only what the trusted-source check matches on, bounded; an edit widens the
 * set and never narrows it; anything that does not read back is unknown.
 */
import { describe, expect, it } from 'vitest';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import {
  editedWriterSources,
  parseWriterSources,
  storedWriterSources,
} from '../stored-mark-sources.js';

/** One unknown source, as a row stores it. */
const UNKNOWN = '[{"kind":"unknown"}]';
const web: ReadMarkSource = { kind: 'web', tool: 'WebFetch', host: 'Example.COM' };
const linear: ReadMarkSource = {
  kind: 'connector',
  connectionId: 'conn-team',
  toolkit: 'linear',
  tool: 'LIST_ISSUES',
};

describe('storedWriterSources', () => {
  it('keeps the kinds and hosts trust matches on, never a tool name', () => {
    const stored = storedWriterSources([web, linear]);
    expect(JSON.parse(stored)).toEqual([
      { kind: 'web', host: 'example.com' },
      { kind: 'connector', connectionId: 'conn-team' },
    ]);
    expect(parseWriterSources(stored)).toEqual([
      { kind: 'web', host: 'example.com' },
      { kind: 'connector', connectionId: 'conn-team' },
    ]);
  });

  it('stores a clean post as an empty list, which reads back as known clean', () => {
    expect(storedWriterSources([])).toBe('[]');
    expect(parseWriterSources('[]')).toEqual([]);
  });

  it('keeps a host that is not a bare host, or a very long set, by kind alone', () => {
    const odd = { kind: 'web', host: 'example.com/path?token=zqx' } as ReadMarkSource;
    expect(JSON.parse(storedWriterSources([odd]))).toEqual([{ kind: 'web' }]);
    // Many distinct hosts fit as kinds; that set of kinds still blocks every host.
    const hosts = Array.from({ length: 200 }, (_, i): ReadMarkSource => ({
      kind: 'web',
      host: `h${i}.example.com`,
    }));
    expect(JSON.parse(storedWriterSources(hosts))).toEqual([{ kind: 'web' }]);
  });

  it('reads anything it did not write as unknown', () => {
    for (const stored of [
      null,
      'not json',
      '{}',
      '[{"kind":"web","url":"https://example.com/?token=zqx"}]',
      '[{"kind":"made-up"}]',
      `[${'{"kind":"web"},'.repeat(2000)}{"kind":"web"}]`,
    ]) {
      expect(parseWriterSources(stored), String(stored).slice(0, 40)).toBeUndefined();
    }
  });
});

describe('editedWriterSources', () => {
  it('a clean post edited from a marked turn reads as the editing turn’s sources', () => {
    expect(parseWriterSources(editedWriterSources('[]', [web]))).toEqual([
      { kind: 'web', host: 'example.com' },
    ]);
  });

  it('keeps every source the post held: an edit from a clean turn never narrows it', () => {
    const held = storedWriterSources([web]);
    expect(parseWriterSources(editedWriterSources(held, []))).toEqual([
      { kind: 'web', host: 'example.com' },
    ]);
  });

  it('adds an unknown source for an editor nobody can name, or old sources that do not read', () => {
    const held = storedWriterSources([web]);
    expect(parseWriterSources(editedWriterSources(held, undefined))).toEqual([
      { kind: 'web', host: 'example.com' },
      { kind: 'unknown' },
    ]);
    expect(editedWriterSources(null, [])).toBe(UNKNOWN);
    expect(editedWriterSources('not json', [])).toBe(UNKNOWN);
  });
});
