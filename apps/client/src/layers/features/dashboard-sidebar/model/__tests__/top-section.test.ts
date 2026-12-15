import { describe, expect, it } from 'vitest';
import { topSection } from '../rules/top-section';
import type { SidebarApps } from '../sidebar-state';

const APPS: SidebarApps = { status: 'ready', pinned: [], heldUnpinned: false, storedPinCount: 0 };

describe('the top section', () => {
  it('holds a Published pages door before Directory only while its experiment is on', () => {
    const on = topSection({ todos: { badge: 0 }, apps: APPS, publishedPages: true });
    expect(on.rows.map((row) => [row.primary, row.target])).toEqual([
      ['Threads', { kind: 'command', commandId: 'open-threads' }],
      ['Apps', { kind: 'command', commandId: 'open-apps' }],
      ['To-dos', { kind: 'command', commandId: 'open-todos' }],
      ['Published pages', { kind: 'command', commandId: 'open-pages' }],
      ['Directory', { kind: 'command', commandId: 'open-directory' }],
    ]);
    for (const publishedPages of [false, undefined]) {
      const off = topSection({ todos: { badge: 0 }, apps: APPS, publishedPages });
      expect(off.rows.map((row) => row.primary)).not.toContain('Published pages');
    }
  });
});
