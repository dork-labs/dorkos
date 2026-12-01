/**
 * The mini app lists that keep a person's folders from an agent, on the
 * capability mount (DOR-4978, A1 ruling R5): the person and a program holding
 * the person's key read every field, an agent reads each row without its
 * folder, and a cursor given to one kind of reader is refused to the other.
 * The mount works the reader out from the caller principal
 * (`context.request.notAnAgentCaller`), as the hand routes did.
 *
 * @vitest-environment node
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';

import { configManager, initConfigManager } from '../../../core/config-manager.js';
import { honoGroupListener } from '../../../../http/__tests__/hono-group-listener.js';
import { useProgramKeys } from '../../../../http/__tests__/program-keys.js';
import { extensionDoorRoutes } from './extension-doors-fixture.js';

const KEY = 'made-up-program-key';
useProgramKeys([{ bearer: KEY, keyId: 'key-lists', userId: 'user-program' }]);

const AGENT = { 'x-dorkos-agent': 'agent-token-abc' };
const PROGRAM = { Authorization: `Bearer ${KEY}` };

const server = listeningServer(
  honoGroupListener([
    {
      path: '/',
      routes: extensionDoorRoutes({ listRecords: () => [], listShadowedPublic: () => [] }),
    },
  ])
);

let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-extension-approval-lists-'));
  initConfigManager(home);
  configManager.set('extensions', {
    ...configManager.get('extensions'),
    approvedToRun: ['gone', 'left'],
    approvedSources: {
      gone: { path: '/made-up/home/extensions/gone' },
      left: { path: '/made-up/home/extensions/left' },
    },
  });
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

const stale = (headers: Record<string, string>, query = '') =>
  request(server).get(`/api/extensions/stale-approvals${query}`).set(headers);

describe('GET /api/extensions/stale-approvals on the mount (R5)', () => {
  it('gives the person every folder', async () => {
    const res = await stale({});
    expect(res.status).toBe(200);
    expect(res.body.approvals.map((row: { path: string }) => row.path)).toEqual([
      '/made-up/home/extensions/left',
      '/made-up/home/extensions/gone',
    ]);
  });

  it('gives a program holding the person’s key every folder, as the hand route did', async () => {
    const res = await stale(PROGRAM);
    expect(res.status).toBe(200);
    expect(res.body.approvals[0].path).toBe('/made-up/home/extensions/left');
  });

  it('gives an agent each row without its folder', async () => {
    const res = await stale(AGENT);
    expect(res.status).toBe(200);
    expect(res.body.approvals).toEqual([
      { id: 'left', path: null, plugin: null },
      { id: 'gone', path: null, plugin: null },
    ]);
  });

  it('refuses a cursor given to one kind of reader to the other', async () => {
    const asPerson = await stale({}, '?limit=1');
    const asAgent = await stale(AGENT, '?limit=1');
    expect((await stale(AGENT, `?cursor=${asPerson.body.nextCursor}`)).status).toBe(400);
    expect((await stale({}, `?cursor=${asAgent.body.nextCursor}`)).status).toBe(400);
    const rest = await stale(AGENT, `?cursor=${asAgent.body.nextCursor}`);
    expect(rest.status).toBe(200);
    expect(rest.body.approvals).toEqual([{ id: 'gone', path: null, plugin: null }]);
  });
});
