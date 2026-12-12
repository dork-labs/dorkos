// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { APP_ROUTE_PATHS } from '@/layers/shared/lib';
import { routeTabIdentity } from '../lib/tab-identity';

// Split out of `tab-identity.test.ts`, which is over its line budget.
describe('the route map (names)', () => {
  it('names each route the way a person would', () => {
    const names = Object.fromEntries(
      APP_ROUTE_PATHS.map((path) => [path, routeTabIdentity(path).primary])
    );
    expect(names).toEqual({
      '/': 'Home',
      '/activity': 'Activity',
      // The alias, named for where it lands: a tab saved before the rename
      // restores as `/agents` and must not read "DorkOS" or "Agents".
      '/agents': 'Team',
      '/apps': 'Apps',
      '/channels': 'Channels',
      '/connections': 'Connections',
      // What the help menu calls it (DOR-2232).
      '/feedback-requests': 'Your reports',
      '/marketplace': 'Marketplace',
      '/marketplace/sources': 'Marketplace',
      '/published-pages': 'Published pages',
      '/session': 'Chat',
      '/signed-in': 'Signed in',
      '/tasks': 'Schedules',
      '/team': 'Team',
      // The sidebar's Threads item opens it, and the tab says the same word.
      '/threads': 'Threads',
      '/todos': 'To-dos',
      '/workspaces': 'Workspaces',
    });
  });
});
