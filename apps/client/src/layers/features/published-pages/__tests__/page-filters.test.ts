import { describe, expect, it } from 'vitest';
import { createMockPage } from '@dorkos/test-utils';
import {
  groupPages,
  noMatchText,
  pageFilterSchema,
  pageOrigins,
  widestAccess,
} from '../lib/page-filters';

const NOW = new Date('2026-12-23T15:00:00').getTime();
const ago = (days: number) => new Date(NOW - days * 24 * 60 * 60 * 1000).toISOString();

describe('page filters', () => {
  it('matches a page on any of its ways in, and names the widest in the row', () => {
    const both = createMockPage({
      pageId: 'both',
      waysIn: { list: false, password: true, link: true },
    });
    const mine = createMockPage({ pageId: 'mine' });
    const schema = pageFilterSchema([both, mine]);
    expect(schema.applyFilters([both, mine], { access: ['password'] })).toEqual([both]);
    expect(schema.applyFilters([both, mine], { access: ['only-you'] })).toEqual([mine]);
    expect(widestAccess(both)).toBe('link');
  });

  it('keeps unknown publishers and direct chats as their own options, listed last', () => {
    const pages = [
      createMockPage({ pageId: 'a', publisher: null, room: null }),
      createMockPage({
        pageId: 'b',
        publisher: { agentId: 'w', name: 'Writer' },
        room: { roomId: 'r', name: '#launch' },
      }),
    ];
    const origins = pageOrigins(pages);
    expect(origins.agents).toEqual(['w', 'unknown']);
    expect(origins.rooms).toEqual(['r', 'direct']);
    expect(pageFilterSchema(pages).applyFilters(pages, { room: ['direct'] })).toEqual([pages[0]]);
  });

  it('groups by Today, This week and Earlier, and keeps a title sort flat', () => {
    const pages = [0, 3, 20].map((days) =>
      createMockPage({ pageId: `p${days}`, lastChangedAt: ago(days) })
    );
    expect(groupPages(pages, 'updated', NOW).map((g) => g.heading)).toEqual([
      'Today',
      'This week',
      'Earlier',
    ]);
    expect(groupPages(pages, 'title', NOW)).toEqual([{ heading: null, pages }]);
  });

  it('builds the empty sentence from one agent and one way in, else asks for fewer filters', () => {
    const labels = { w: 'Writer' };
    expect(noMatchText({ agent: ['w'], access: ['link'] }, labels)).toBe(
      'Writer hasn’t published a page shared by link.'
    );
    expect(noMatchText({ agent: ['w'], updated: 'today' }, labels)).toBe('Try fewer filters.');
    expect(noMatchText({ agent: ['unknown'] }, labels)).toBe('Try fewer filters.');
  });
});
