/**
 * The page buttons in the app under Ask: the owner is never asked about their
 * own click, and an agent or a guest still is. A program can't change a page
 * even with a yes, so it is refused with no card. The last cases go through the real
 * `/api` chain on an install with no owner account, where the person at this
 * computer is the owner.
 *
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { PermissionState } from '@dorkos/shared/permissions';
import { createTestDb } from '@dorkos/test-utils/db';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import request from '@dorkos/test-utils/supertest';

import { honoGroupListener } from '../../../http/__tests__/hono-group-listener.js';
import { createCapabilityHttpRoutes } from '../../../routes/capability-http.js';
import { initAuth } from '../../core/auth/index.js';
import { initConfigManager } from '../../core/config-manager.js';
import { initPermissionGate } from '../../core/capabilities/permission-enforcement.js';
import {
  AS_GUEST,
  AS_JUNIPER,
  AS_MAYA,
  AS_PROGRAM,
  DECK,
  deckPort,
  ran,
  usePageHarness,
  type Fields,
} from './page-fixtures.js';
import { pageDomain } from '../index.js';

const h = usePageHarness({
  copy: deckPort(() => ({ 'index.html': '<h1>Q3 deck</h1>' })),
  deps: () => ({ sharingOn: () => true }),
});

/** The buttons that need a page whose password is on. */
const SHARED = ['page.new_password', 'page.unshare'];

/** Each button: its action, its door, and the Activity row it leaves. */
const BUTTONS = [
  ['page.update', 'versions', 'page.updated'],
  ['page.share_password', 'password', 'page.shared'],
  ['page.new_password', 'new-password', 'page.password_changed'],
  ['page.share_link', 'shared-link', 'page.shared'],
  ['page.list_add', 'list-entries', 'page.shared'],
  ['page.unshare', 'unshare', 'page.unshared'],
] as const;

const EVERYONE_ELSE = [
  ['an agent', AS_JUNIPER],
  ['a guest', AS_GUEST],
] as const;

/** Choose the Published pages state over the Trusted preset. */
function choose(state: PermissionState) {
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: { pages: state }, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
}

const target = swappableServer();

beforeEach(() => {
  initConfigManager(h.home);
  initAuth(createTestDb(), h.home);
});

/** The page doors behind the real chain, with no owner account and no login. */
function served() {
  const routes = createCapabilityHttpRoutes({
    registry: () => h.registry,
    capabilities: pageDomain.capabilities,
  });
  return target.mount(honoGroupListener({ path: '/', routes }));
}

/** Publish a page ready for the button, choose the state, and answer what the app would send. */
async function ready(id: string, state: PermissionState) {
  const { pageId } = await h.publish(AS_JUNIPER, DECK);
  if (SHARED.includes(id)) ran(await h.call('page.share_password', { pageId }, AS_MAYA));
  const { digest } = ran(await h.call('page.preview', { pageId }, AS_MAYA));
  const { page } = ran(await h.call('page.get', { pageId }, AS_MAYA));
  h.audits = [];
  choose(state);
  return inputOf(id, page, digest);
}

/** Press one button. */
async function press(id: string, state: PermissionState, context: object) {
  return h.call(id, await ready(id, state), context);
}

/** What the app sends for one button. */
function inputOf(
  id: string,
  page: Fields,
  digest: Fields
): { pageId: Fields; [field: string]: unknown } {
  const { pageId, waysIn, newestVersion, pinnedVersion, shownDigest, passwordGeneration } = page;
  if (id === 'page.list_add') return { pageId, add: { kind: 'domain', value: 'example.com' } };
  if (id !== 'page.update') return { pageId };
  const expected = { waysIn, newestVersion, pinnedVersion, shownDigest, passwordGeneration };
  return { pageId, expectDigest: digest, expect: expected };
}

describe.each(BUTTONS)('%s', (id, door, action) => {
  it('runs for the owner on Ask, and Activity names them and no password', async () => {
    const answer = await press(id, 'ask', AS_MAYA);
    const { password } = ran(answer);
    expect(h.audits).toEqual([
      {
        context: expect.objectContaining({
          caller: expect.objectContaining({ kind: 'person' }),
        }),
        input: expect.objectContaining({ action }),
      },
    ]);
    if (password) expect(JSON.stringify(h.audits)).not.toContain(String(password));
  });

  it.each(EVERYONE_ELSE)('raises a card for %s on Ask, and records nothing', async (_, who) => {
    expect(await press(id, 'ask', who)).toMatchObject({
      ok: false,
      payload: { status: 'approval_required' },
    });
    expect(h.audits).toEqual([]);
  });

  it.each([['the owner', AS_MAYA], ...EVERYONE_ELSE] as const)(
    'refuses %s on Blocked',
    async (_, who) => {
      expect(await press(id, 'blocked', who)).toMatchObject({
        ok: false,
        payload: { reason: 'permission_blocked' },
      });
    }
  );

  it.each(['allowed', 'ask', 'blocked'] as const)(
    'refuses a program on %s, and says why instead of asking',
    async (state) => {
      const answer = await press(id, state, AS_PROGRAM);
      expect(answer).toMatchObject({
        ok: false,
        payload: { code: 'PAGE_PROGRAM_CANNOT_PUBLISH' },
      });
      // Refused before the gate, so this row is the only trace the owner has.
      expect(h.audits).toEqual([
        {
          context: expect.objectContaining({
            caller: expect.objectContaining({ kind: 'program' }),
          }),
          input: expect.objectContaining({
            action: 'capability.denied',
            outcome: 'refused',
            target: expect.objectContaining({ id }),
          }),
        },
      ]);
    }
  );

  it('runs over HTTP on Ask for the person at this computer, with no login set up', async () => {
    const { pageId, ...body } = await ready(id, 'ask');
    const res = await request(served())
      .post(`/api/pages/${String(pageId)}/${door}`)
      .send(body);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ page: { pageId } });
  });
});

it('refuses a program publishing a page on Ask, and says why instead of asking', async () => {
  const { digest } = ran(
    await h.call('page.preview', { source: DECK, title: 'Q3 deck' }, AS_JUNIPER)
  );
  choose('ask');
  const input = { source: DECK, title: 'Q3 deck', expectDigest: digest };
  expect(await h.call('page.publish', input, AS_PROGRAM)).toMatchObject({
    ok: false,
    payload: { code: 'PAGE_PROGRAM_CANNOT_PUBLISH' },
  });
});

it('records a refused caller nobody could name as unidentified, never as the owner', async () => {
  const input = await ready('page.share_link', 'ask');
  for (const who of [{}, AS_PROGRAM]) {
    expect(await h.call('page.share_link', input, who)).toMatchObject({
      ok: false,
      payload: { code: 'PAGE_PROGRAM_CANNOT_PUBLISH' },
    });
  }
  // The program's own request names it, so its row leaves the name to that.
  expect(h.audits.map((row) => row.input.actor?.accountId)).toEqual(['unidentified', undefined]);
});
