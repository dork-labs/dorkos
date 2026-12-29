/**
 * How an inbox refusal goes out on the wire (DOR-4979): a list code and a fixed sentence. The
 * inbox's own word and message are never sent.
 *
 * @vitest-environment node
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';

import { honoGroupListener } from '../../../../http/__tests__/hono-group-listener.js';
import { initConfigManager } from '../../../core/config-manager.js';
import { setExtensionInbox, type ExtensionInboxService } from '../../inbox/extension-inbox.js';
import { extensionDoorRoutes } from './extension-doors-fixture.js';

const home = mkdtempSync(path.join(tmpdir(), 'extension-decision-answers-'));
initConfigManager(home);
afterAll(() => rmSync(home, { recursive: true, force: true }));
const target = swappableServer();
const DECISION_ID = '01KXQ3P7ADJY9DSXMZW1XGWCV4';

/** Dismiss an offer over an inbox that answers `refusal`. */
async function dismissOver(refusal: { status: number; code: string; message: string }) {
  const answerOffer = async () => ({ ok: false as const, ...refusal });
  setExtensionInbox({ answerOffer, stop: () => {} } as unknown as ExtensionInboxService);
  const app = target.mount(honoGroupListener([{ path: '/', routes: extensionDoorRoutes({}) }]));
  return request(app).post(`/api/extension-decisions/${DECISION_ID}/offer`).send({ accept: false });
}

afterEach(() => setExtensionInbox(null));

it('answers an offer whose project is gone as a conflict with a fixed sentence', async () => {
  const res = await dismissOver({
    status: 409,
    code: 'offer_project_unavailable',
    message: 'inbox words',
  });
  expect(res.status).toBe(409);
  expect(res.body).toMatchObject({
    code: 'conflict',
    detail: 'That project is no longer available.',
  });
});

it('answers a settings store that threw as the server’s fault, without its words', async () => {
  const res = await dismissOver({
    status: 500,
    code: 'offer_failed',
    message: 'EACCES: permission denied, open /home/sample/.dork/settings.json',
  });
  expect(res.status).toBe(500);
  expect(res.body).toMatchObject({
    code: 'internal_error',
    detail: 'Couldn’t change that. Try again.',
  });
  expect(JSON.stringify(res.body)).not.toContain('EACCES');
});

it('never sends the inbox’s own message for a word it does not know', async () => {
  const res = await dismissOver({ status: 409, code: 'something_new', message: 'internal words' });
  expect(res.status).toBe(409);
  expect(res.body).toMatchObject({ code: 'conflict' });
  expect(JSON.stringify(res.body)).not.toContain('internal words');
});
