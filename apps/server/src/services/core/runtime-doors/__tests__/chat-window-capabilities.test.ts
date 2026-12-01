/**
 * A window's missed-turn report on the capability mount (DOR-4978): the hand
 * route's checks in the hand route's order, kept. A chat id that does not
 * parse is refused first, then a chat the caller may not read answers as one
 * that does not exist, and only then is the body read. The day counts and the
 * prompt list keep their own suites (`routes/__tests__/sessions-daily-counts.test.ts`,
 * `routes/__tests__/sessions-pending-interactions.test.ts`).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { capabilityGroup } from '../../../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../../../http/__tests__/hono-group-listener.js';
import { initConfigManager } from '../../config-manager.js';
import { chatWindowDomain, setChatWindowControl } from '../chat-window-capabilities.js';

const CHAT = '00000000-0000-4000-8000-00000000c0de';
const HIDDEN = '00000000-0000-4000-8000-00000000beef';
const REPORT = { kind: 'silent-turn', silentMs: 4000, lastSeq: 12, connectionState: 'connected' };

const reported = vi.fn();
const server = listeningServer(honoGroupListener(capabilityGroup(chatWindowDomain)));

// The `/api` chain reads config (login, the host allowlist): a fresh one, in a throwaway home.
let dorkHome: string;
beforeAll(() => {
  dorkHome = mkdtempSync(join(tmpdir(), 'dork-chat-window-'));
  initConfigManager(dorkHome);
});
afterAll(() => {
  setChatWindowControl(undefined);
  rmSync(dorkHome, { recursive: true, force: true });
});
beforeEach(() => {
  reported.mockClear();
  setChatWindowControl({
    mayReadChat: (_context, chatId) => chatId !== HIDDEN,
    dailyCounts: async (days) => ({ days, dailyCounts: [], warnings: [] }),
    pendingInteractions: async () => ({ interactions: [] }),
    reportStreamHealth: reported,
  });
});

describe('POST /api/sessions/{sessionId}/stream-health', () => {
  it('logs a well-formed report and answers 204 with no body', async () => {
    const res = await request(server).post(`/api/sessions/${CHAT}/stream-health`).send(REPORT);
    expect(res.status).toBe(204);
    expect(res.text).toBe('');
    expect(reported).toHaveBeenCalledWith(CHAT, REPORT);
  });

  it('refuses an id that is not a chat id first, in the hand route’s words', async () => {
    const res = await request(server).post('/api/sessions/not-a-chat/stream-health').send({});
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'invalid_request',
      detail: 'That chat id isn’t valid.',
    });
    expect(reported).not.toHaveBeenCalled();
  });

  it('answers a chat the caller may not read as one that does not exist, before the body', async () => {
    const res = await request(server).post(`/api/sessions/${HIDDEN}/stream-health`).send({});
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('session_not_found');
    expect(reported).not.toHaveBeenCalled();
  });

  it('refuses a body that is not a report', async () => {
    const res = await request(server)
      .post(`/api/sessions/${CHAT}/stream-health`)
      .send({ ...REPORT, kind: 'something-else' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
    expect(reported).not.toHaveBeenCalled();
  });

  it('says chats are not ready before the session routes wire the work', async () => {
    setChatWindowControl(undefined);
    const res = await request(server).post(`/api/sessions/${CHAT}/stream-health`).send(REPORT);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('temporarily_unavailable');
  });
});
