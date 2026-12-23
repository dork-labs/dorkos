/**
 * The surface-parity test of step PS16 (spec `publish-and-share` §8.1, §20):
 * every page capability is on each of its three surfaces, as §8.1's table
 * names them: the HTTP route, the `dorkos page` verb, and the MCP tool on both
 * servers. The key doors are a person's alone and are on none but HTTP.
 *
 * That the MCP servers really register these tools, and the CLI really has the
 * verb, is the conformance suite's (`capability-conformance.test.ts`).
 */
import { describe, expect, it } from 'vitest';

import { pageDomain, publishingDomain } from '../index.js';

/** §8.1's table, for the six capabilities PS5 built. */
const TABLE = {
  'page.preview': ['post /api/page-previews', 'page preview', 'page_preview'],
  'page.publish': ['post /api/pages', 'page publish', 'page_publish'],
  'page.update': ['post /api/pages/{pageId}/versions', 'page update', 'page_update'],
  'page.list': ['get /api/pages', 'page list', 'page_list'],
  'page.get': ['get /api/pages/{pageId}', 'page show', 'page_get'],
  'page.take_down': ['delete /api/pages/{pageId}', 'page take-down', 'page_take_down'],
} as const;

/** The share writes (Security, Dec 12): HTTP and the in-session server only, no command. */
const SHARE_TABLE = {
  'page.share_password': ['post /api/pages/{pageId}/password', 'page_share_password'],
  'page.share_link': ['post /api/pages/{pageId}/shared-link', 'page_share_link'],
  'page.list_add': ['post /api/pages/{pageId}/list-entries', 'page_list_add'],
  'page.new_password': ['post /api/pages/{pageId}/new-password', 'page_new_password'],
  'page.unshare': ['post /api/pages/{pageId}/unshare', 'page_unshare'],
} as const;

describe('the page capabilities on each surface (PS16)', () => {
  it('lists every page capability, and no other', () => {
    expect(pageDomain.capabilities.map((c) => c.id).sort()).toEqual(
      [...Object.keys(TABLE), ...Object.keys(SHARE_TABLE), 'page.opens', 'page.view_token'].sort()
    );
  });

  it('the open log is the app`s screen alone: HTTP, no MCP tool and no command', () => {
    // It names the addresses on a page's list, so no agent reads it (step 5).
    const { http, cli, mcp } = pageDomain.capabilities.find((c) => c.id === 'page.opens')!.surfaces;
    expect(`${http?.method} ${http?.path}`).toBe('get /api/pages/{pageId}/opens');
    expect(mcp).toBeUndefined();
    expect(cli).toBeUndefined();
  });

  it.each(Object.entries(SHARE_TABLE))(
    '%s shares through this install alone: never the remote MCP or a command',
    (id, row) => {
      const { http, cli, mcp } = pageDomain.capabilities.find((c) => c.id === id)!.surfaces;
      expect([`${http?.method} ${http?.path}`, mcp?.toolName]).toEqual(row);
      expect(mcp?.servers).toEqual(['in-session']);
      expect(cli).toBeUndefined();
    }
  );

  it.each(Object.entries(TABLE))(
    '%s is on HTTP, the command line and both MCP servers',
    (id, row) => {
      const { http, cli, mcp } = pageDomain.capabilities.find((c) => c.id === id)!.surfaces;
      expect([
        `${http?.method} ${http?.path}`,
        `${cli?.verb} ${cli?.subcommand}`,
        mcp?.toolName,
      ]).toEqual(row);
      expect(mcp?.servers).toEqual(['in-session', 'external']);
      // A page tool reaches DorkOS Publish, and none is in the tokenless read set.
      expect(mcp?.annotations?.openWorldHint).toBe(true);
      expect(mcp?.readOnlyCarveOut).toBeUndefined();
    }
  );

  it('only a page write that converges says so', () => {
    const idempotent = pageDomain.capabilities
      .filter((c) => c.surfaces.mcp?.annotations?.idempotentHint)
      .map((c) => c.id)
      .sort();
    expect(idempotent).toEqual(['page.get', 'page.list', 'page.preview', 'page.take_down']);
  });

  it('the key doors are a person`s alone: no MCP tool and no command', () => {
    for (const capability of publishingDomain.capabilities) {
      expect(capability.surfaces.mcp, capability.id).toBeUndefined();
      expect(capability.surfaces.cli, capability.id).toBeUndefined();
      expect(capability.surfaces.http?.audience, capability.id).toBe('person');
    }
  });
});
