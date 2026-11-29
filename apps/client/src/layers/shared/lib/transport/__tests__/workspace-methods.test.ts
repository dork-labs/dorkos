import { afterEach, describe, expect, it, vi } from 'vitest';

import { createWorkspaceMethods } from '../workspace-methods';
import { answer, firstRequest } from './request-stub';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createWorkspaceMethods', () => {
  it('scans checkouts with a bodyless GET, a page of 200 at a time', async () => {
    const fetchMock = answer({ root: '/w', worktrees: [], warnings: [], nextCursor: null });
    await expect(createWorkspaceMethods('/api').scanWorktrees()).resolves.toEqual({
      root: '/w',
      worktrees: [],
      warnings: [],
    });
    expect(firstRequest(fetchMock)).toEqual({
      url: '/api/workspaces/disk-checkouts?limit=200',
      method: 'GET',
      body: undefined,
    });
  });
});
