/**
 * Answering a mini app from the network (DOR-4978): a yes is refused on every door, on its REST
 * path and by id, and the inbox never hears it; a no still runs. The network reach census names
 * these tests as its proofs (`http/__tests__/network-reach-proofs.ts`).
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { extensionDoorRoutes } from '../../services/extensions/http-capabilities/__tests__/extension-doors-fixture.js';
import {
  setExtensionInbox,
  type ExtensionInboxService,
} from '../../services/extensions/inbox/extension-inbox.js';

const DECISION = '01KXQ3P7ADJY9DSXMZW1XGWCV4';
const APP = 'northwind-tool';
const target = swappableServer();
let home: string;

const inbox = {
  answer: vi.fn(async () => ({
    ok: true as const,
    response: { resolved: true, message: null, navigate: null, offer: null, watch: null },
  })),
  answerOffer: vi.fn(async () => ({ ok: true as const, message: 'Done.' })),
  stepUpView: vi.fn(),
  stop: () => {},
};

beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-decision-network-'));
  initConfigManager(home);
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

beforeEach(() => {
  vi.clearAllMocks();
  setExtensionInbox(inbox as unknown as ExtensionInboxService);
  target.mount(
    honoGroupListener([{ path: '/', routes: extensionDoorRoutes({}) }], {
      // A signed-in person, on the listener other devices on the network reach.
      before: async (c, next) => {
        markIngress(c.env.incoming, 'lan');
        c.set('user', { userId: 'owner', credential: 'cookie', sessionId: 'browser' });
        await next();
      },
    })
  );
});
afterEach(() => setExtensionInbox(null));

/** POST `body` to `url` from the network. */
const post = (url: string, body: object) => request(target.server).post(url).send(body);
/** Run a capability by id from the network. */
const invoke = (id: string, body: object) => post(`/api/capabilities/${id}/invoke`, body);

/** Expect the network refusal, and an inbox that heard nothing. */
function expectRefused(res: { status: number; body: Record<string, unknown> }): void {
  expect(res.status).toBe(403);
  expect(res.body).toMatchObject({
    code: 'not_from_network',
    detail: 'Answer at your computer or over Remote Access.',
  });
  expect(res.body.heldActionId).toBeUndefined();
  expect(inbox.answer).not.toHaveBeenCalled();
  expect(inbox.answerOffer).not.toHaveBeenCalled();
}

describe('a decision answered in the inbox', () => {
  const url = `/api/extension-decisions/${DECISION}/action`;

  it('refuses a yes to a decision from the network on the REST path', async () => {
    expectRefused(await post(url, { action: 'approve' }));
  });

  it('refuses a yes to a decision from the network on /invoke', async () => {
    expectRefused(await invoke('extensions.answer_decision', { id: DECISION, action: 'approve' }));
  });

  it('refuses a typed answer and a choice too', async () => {
    expectRefused(await post(url, { action: 'word', text: 'northwind' }));
    expectRefused(await post(url, { action: 'choice', choiceId: 'one' }));
  });

  it('takes a no to a decision from the network on the REST path', async () => {
    expect((await post(url, { action: 'reject', note: 'Not yet' })).status).toBe(200);
    expect(inbox.answer).toHaveBeenCalledWith(
      DECISION,
      { action: 'reject', note: 'Not yet' },
      { kind: 'person' }
    );
  });

  it('takes a no to a decision from the network on /invoke', async () => {
    const res = await invoke('extensions.answer_decision', { id: DECISION, action: 'reject' });
    expect(res.status).toBe(200);
    expect(inbox.answer).toHaveBeenCalledOnce();
  });
});

describe('a decision answered in the mini app’s own page', () => {
  const url = `/api/extensions/${APP}/decisions/${DECISION}/action`;

  it('refuses a yes in the mini app from the network on the REST path', async () => {
    expectRefused(await post(url, { action: 'approve' }));
  });

  it('refuses a yes in the mini app from the network on /invoke', async () => {
    const answer = { id: APP, decisionId: DECISION, action: 'approve' };
    expectRefused(await invoke('extensions.answer_own_decision', answer));
  });

  it('takes a no in the mini app from the network on the REST path', async () => {
    expect((await post(url, { action: 'reject' })).status).toBe(200);
    // Recorded as the mini app's answer, never the person's.
    expect(inbox.answer).toHaveBeenCalledWith(
      DECISION,
      { action: 'reject' },
      { kind: 'extension', extensionId: APP }
    );
  });

  it('takes a no in the mini app from the network on /invoke', async () => {
    const answer = { id: APP, decisionId: DECISION, action: 'reject' };
    expect((await invoke('extensions.answer_own_decision', answer)).status).toBe(200);
    expect(inbox.answer).toHaveBeenCalledOnce();
  });
});

describe('the "next time, on its own?" offer', () => {
  const url = `/api/extension-decisions/${DECISION}/offer`;

  it('refuses accepting an offer from the network on the REST path', async () => {
    expectRefused(await post(url, { accept: true }));
  });

  it('refuses accepting an offer from the network on /invoke', async () => {
    expectRefused(await invoke('extensions.answer_offer', { id: DECISION, accept: true }));
  });

  it('takes a dismissed offer from the network on the REST path', async () => {
    expect((await post(url, { accept: false })).status).toBe(200);
    expect(inbox.answerOffer).toHaveBeenCalledWith(DECISION, false);
  });

  it('takes a dismissed offer from the network on /invoke', async () => {
    const res = await invoke('extensions.answer_offer', { id: DECISION, accept: false });
    expect(res.status).toBe(200);
    expect(inbox.answerOffer).toHaveBeenCalledWith(DECISION, false);
  });
});
