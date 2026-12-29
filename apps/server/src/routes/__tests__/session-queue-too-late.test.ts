/**
 * An edit or a remove that comes after a message for another computer was sent
 * (spec `space-computer-contract` §6.4, W18): on its path and by id, the answer is
 * that it came too late, and the queue still shows the words that went.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { setQueuedMessageControl } from '../../services/core/runtime-doors/chat-turns/queued-message-capabilities.js';
import { setRemoteQueueSeat } from '../../services/session/remote-queue/remote-queue-seat.js';
import { queuedMessageControl } from '../session-queue-handler.js';
import { chatReadRoutes } from './chat-read-routes.js';

const site = swappableServer();
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const PATH = `/api/sessions/${CHAT}/queue/m1`;
const NAMED = { id: CHAT, messageId: 'm1' };
const NEW_WORDS = { content: 'Do not deploy.' };
const byId = (id: string, input: object) =>
  request(site.server).post(`/api/capabilities/${id}/invoke`).send(input);

let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-queue-too-late-'));
  initConfigManager(home);
  setQueuedMessageControl(queuedMessageControl(undefined, () => true));
  site.mount(honoGroupListener({ path: '/', routes: chatReadRoutes() }));
});
afterEach(() => setRemoteQueueSeat(undefined));
afterAll(() => {
  setQueuedMessageControl(undefined);
  rmSync(home, { recursive: true, force: true });
});

it.each([
  ['an edit on its path', () => request(site.server).patch(PATH).send(NEW_WORDS)],
  ['an edit by id', () => byId('sessions.update_queued_message', { ...NAMED, change: NEW_WORDS })],
  ['a remove on its path', () => request(site.server).delete(PATH)],
  ['a remove by id', () => byId('sessions.remove_queued_message', NAMED)],
])('answers 409 queued_message_launching to %s', async (_what, ask) => {
  setRemoteQueueSeat({
    owns: () => true,
    list: () => [],
    edit: () => 'launching',
    remove: () => 'launching',
    clear: () => ({ removed: 0, own: [] }),
  });
  const res = await ask();
  expect([res.status, res.body.code]).toEqual([409, 'queued_message_launching']);
});
