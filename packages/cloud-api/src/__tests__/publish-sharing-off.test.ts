/**
 * `sharing_off`: the refusal a call that widens who may open a page answers
 * while sharing is switched off. The code, status and title are wire facts the
 * service and the app both read, and narrowing (unshare, take down) must never
 * be refused.
 */
import { describe, expect, it } from 'vitest';

import * as api from '../index.js';
import { publishClient } from './support/publish-client.js';

/** The calls whose names say they answer it, and the ones that never do. */
function split() {
  const entries = Object.entries(api.PUBLISH_SHARING_OFF_CALLS);
  return {
    widening: entries.filter(([, answers]) => answers).map(([call]) => call),
    narrowing: entries.filter(([, answers]) => !answers).map(([call]) => call),
  };
}

describe('sharing_off', () => {
  it('is a 501 titled "Sharing pages is off."', () => {
    expect(api.PUBLISH_SHARING_OFF).toEqual({
      code: 'sharing_off',
      status: 501,
      title: 'Sharing pages is off.',
    });
    expect(api.ProblemCodeSchema.options).toContain('sharing_off');
    expect(api.isProblem({ ...api.PUBLISH_SHARING_OFF })).toBe(true);
  });

  it('is listed on every call that widens a page or changes what a shared one shows', () => {
    expect(split().widening.sort()).toEqual([
      'listAdd',
      'newPassword',
      'setLink',
      'setPassword',
      'updateShared',
    ]);
  });

  it('is never listed on unshare, take down, an unshared update, or asking for an approval', () => {
    expect(split().narrowing.sort()).toEqual([
      'takeDown',
      'unshare',
      'updateUnshared',
      'wideningRequest',
    ]);
  });

  it('asking for an approval answers approval_unavailable, not sharing_off', async () => {
    // With no approval path the route has one constant answer, whatever the switch says.
    const client = publishClient();
    const page = await client.newPage();
    const res = await client.call(
      'key-agent',
      'POST',
      api.v1Path.publishPageWideningRequests(page.id),
      { call: { kind: 'ways', body: { link: true, expect: api.publishExpectOf(page) } } }
    );
    expect([res.status, res.data.code]).toEqual([409, 'approval_unavailable']);
  });

  describe('an update (commit, pin, unpin) answers it exactly when a way in is on', () => {
    const shown = 'a'.repeat(64);
    const next = 'b'.repeat(64);
    const none = { list: false, password: false, link: false };

    it.each([
      ['the link', { ...none, link: true }],
      ['the password', { ...none, password: true }],
      ['the list', { ...none, list: true }],
    ])('refused when %s is on and what is shown changes', (_way, waysIn) => {
      expect(api.publishNeedsShare(waysIn, shown, next)).toBe(true);
    });

    it('works when no way in is on', () => {
      expect(api.publishNeedsShare(none, shown, next)).toBe(false);
    });

    it('works when what is shown stays the same', () => {
      expect(api.publishNeedsShare({ ...none, link: true }, shown, shown)).toBe(false);
    });
  });

  it('covers every way in a page has: turning any one on is listed', () => {
    // A new way in added to the contract must be listed here before it ships.
    const ways = Object.keys(api.PublishSetWaysRequestSchema.shape).filter((k) => k !== 'expect');
    expect(ways.sort()).toEqual(['link', 'password']);
    expect(api.PUBLISH_SHARING_OFF_CALLS.setLink).toBe(true);
    expect(api.PUBLISH_SHARING_OFF_CALLS.setPassword).toBe(true);
  });

  it('is a known Publish MCP tool error, and one parses as itself', () => {
    // The commit tool returns it on a page with a way in. If it failed to
    // parse, the service's tool-error reader would turn it into internal_error.
    expect(api.PublishMcpToolErrorCodeSchema.options).toContain('sharing_off');
    const parsed = api.PublishMcpToolErrorSchema.safeParse({
      code: 'sharing_off',
      message: 'Sharing pages is off.',
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.code).toBe('sharing_off');
  });

  it('the MCP tool list is closed, and each share tool is a call refused while sharing is off', () => {
    // A widening tool joining this closed list must also be one of the calls above.
    expect([...api.PublishMcpToolNameSchema.options].sort()).toEqual([
      'publish_add_to_list',
      'publish_commit_upload',
      'publish_get_page',
      'publish_list_pages',
      'publish_new_password',
      'publish_remove_from_list',
      'publish_start_upload',
      'publish_take_down',
      'publish_turn_off_way',
      'publish_turn_on_way',
      'publish_whoami',
    ]);
    const shareTools = api.PublishMcpToolNameSchema.options.filter(
      (name) => api.PUBLISH_MCP_TOOLS[name].ability === 'pages:share'
    );
    const callOf: Record<string, keyof typeof api.PUBLISH_SHARING_OFF_CALLS> = {
      publish_add_to_list: 'listAdd',
      publish_new_password: 'newPassword',
      publish_turn_on_way: 'setPassword',
    };
    expect([...shareTools].sort()).toEqual(Object.keys(callOf).sort());
    for (const name of shareTools) {
      expect(api.PUBLISH_SHARING_OFF_CALLS[callOf[name]!], name).toBe(true);
    }
    expect(api.PUBLISH_SHARING_OFF_CALLS.setLink).toBe(true);
  });
});
