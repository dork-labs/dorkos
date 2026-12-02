/**
 * `GET /api/devices/sessions` pages by cursor (DOR-4982) behind the real chain
 * and real Better Auth: every page read in turn gives the order the single
 * answer gives (the asking sign-in first, then the most recently used), and a
 * cursor the list did not give, or another sign-in's, is refused.
 */
import { describe, expect, it } from 'vitest';
import { INVALID_CURSOR_DETAIL } from '@dorkos/shared/paging';
import { createDevicesRoutes } from '../devices.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

describe('the signed-in devices list, a page at a time', () => {
  const owner = frontDoorStepUpHarness(() => [
    { path: '/api/devices', routes: createDevicesRoutes() },
  ]);

  /** Every page, `limit` at a time: the ids in order, and each page's other answer. */
  async function readAll(limit: number) {
    const ids: string[] = [];
    const canSignOut: boolean[] = [];
    let cursor: string | null = null;
    do {
      const query: string = `?limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`;
      const res = await owner.call('get', `/api/devices/sessions${query}`);
      expect(res.status).toBe(200);
      ids.push(...(res.body.sessions as { id: string }[]).map((device) => device.id));
      canSignOut.push(res.body.canSignOutOthers as boolean);
      cursor = res.body.nextCursor as string | null;
    } while (cursor);
    return { ids, canSignOut };
  }

  it('reads in the same order a page at a time as in one page', async () => {
    const whole = await owner.call('get', '/api/devices/sessions?limit=200');
    expect(whole.body.nextCursor).toBeNull();
    const order = (whole.body.sessions as { id: string; current: boolean }[]).map((d) => d.id);
    expect(order.length).toBeGreaterThan(4);
    expect(whole.body.sessions[0].current).toBe(true);
    const paged = await readAll(2);
    expect(paged.ids).toEqual(order);
    // Every page says whether others may be signed out.
    expect(new Set(paged.canSignOut)).toEqual(new Set([true]));
  });

  it('cuts a page at its limit and gives a cursor for the rest', async () => {
    const res = await owner.call('get', '/api/devices/sessions?limit=1');
    expect(res.body.sessions).toHaveLength(1);
    expect(typeof res.body.nextCursor).toBe('string');
  });

  it('refuses a cursor it did not give, never reading it as page one', async () => {
    const res = await owner.call('get', '/api/devices/sessions?cursor=nope');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'invalid_request', detail: INVALID_CURSOR_DETAIL });
  });

  it("refuses another sign-in's cursor: each list puts its own first", async () => {
    const mine = await owner.call('get', '/api/devices/sessions?limit=1', 'own-tunnel');
    const cursor = mine.body.nextCursor as string;
    const res = await owner.call('get', `/api/devices/sessions?cursor=${cursor}`, 'managed');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
  });

  it('still refuses an agent before reading the query', async () => {
    const res = await owner
      .call('get', '/api/devices/sessions?cursor=nope')
      .set('X-DorkOS-Agent', 'not-a-token');
    expect(res.status).toBe(403);
  });
});
