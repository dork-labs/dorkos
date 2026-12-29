/**
 * An edit or a remove that comes after a message for another computer was sent
 * (spec `space-computer-contract` §6.4, W18): the queue's own routes answer that
 * it came too late, and the queue still shows the words that went.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { Hono } from 'hono';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import type { ApiEnv } from '../../http/api-chain.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { setRemoteQueueSeat } from '../../services/session/remote-queue/remote-queue-seat.js';
import { registerSessionQueueRoutes } from '../session-queue-handler.js';

const target = swappableServer();
const PATH = '/api/sessions/0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b/queue/m1';

let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-queue-too-late-'));
  initConfigManager(home);
  const routes = new Hono<ApiEnv>();
  registerSessionQueueRoutes(routes, undefined);
  target.mount(honoGroupListener({ path: '/api/sessions', routes }));
});
afterEach(() => setRemoteQueueSeat(undefined));
afterAll(() => rmSync(home, { recursive: true, force: true }));

it('answers 409 queued_message_launching to an edit and to a remove', async () => {
  setRemoteQueueSeat({
    owns: () => true,
    list: () => [],
    edit: () => 'launching',
    remove: () => 'launching',
    clear: () => ({ removed: 0, own: [] }),
  });
  const answers = [
    await request(target.server).patch(PATH).send({ content: 'Do not deploy.' }),
    await request(target.server).delete(PATH),
  ];
  expect(answers.map((res) => [res.status, res.body.code])).toEqual([
    [409, 'queued_message_launching'],
    [409, 'queued_message_launching'],
  ]);
});
