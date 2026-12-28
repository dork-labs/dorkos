/**
 * What sending a chat a message leaves in the audit log: nothing for the person's own message that
 * was taken, one row for everybody else's and for one that was refused. No row holds the message's
 * words, the name of a file it carries, or the chat's title.
 *
 * @vitest-environment node
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditEvents } from '@dorkos/db';
import { problemBody } from '@dorkos/http-kit';
import { noopLogger } from '@dorkos/shared/logger';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { createCapabilityAttributionObserver } from '../../services/core/agent-identity/capability-attribution.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { setSendMessageControl } from '../../services/core/runtime-doors/chat-turns/send-message-capability.js';
import { turnControlDomain } from '../../services/core/runtime-doors/turn-control-capabilities.js';
import { ActivityService } from '../../services/record/activity/activity-service.js';
import { resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import { wireAuditTrail } from '../../services/record/audit/wire-audit-trail.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { roomAuthorInstall, type CallerKind } from './room-author-harness.js';

const ID = 'sessions.send_message';
const CHAT = '00000000-0000-4000-8000-0000000000bf';
const WORDS = 'the ferry bell is painted amber';
const FILE = 'ferry-timetable.pdf';
const TITLE = 'Ferry season planning';
const REFUSED = 'refuse this one';

const capabilities = turnControlDomain.capabilities;
let feed: ActivityService | undefined;
const activity = () => (feed ??= new ActivityService(install.stores().db));
const install = roomAuthorInstall(() => {
  const registry = composeRegistry(
    [turnControlDomain],
    { logger: noopLogger },
    createCapabilityAttributionObserver(activity())
  );
  return [
    { path: '/', routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }) },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ];
});

const rows = () => install.stores().db.select().from(auditEvents).all();
let before = 0;

beforeAll(() => {
  const { db } = install.stores();
  wireAuditTrail({ db, activity: activity(), installId: 'inst-1', readOwnerAccount: () => null });
});
beforeEach(() => {
  everyKeyReachesAll();
  setSendMessageControl({
    mayReadChat: () => true,
    folderRefusal: async () => undefined,
    isUnusedId: async () => false,
    send: async ({ chatId, request }) =>
      request.content.startsWith(REFUSED)
        ? { refused: problemBody('conflict', { detail: `“${TITLE}” cannot take this.` }) }
        : {
            sessionId: chatId,
            messageId: 'msg-1',
            outcome: { messageId: 'msg-1', requested: 'queue', applied: 'queue' },
            queuePosition: 1,
          },
  });
  before = rows().length;
});
afterEach(() => {
  setSendMessageControl(undefined);
  installProgramReach(null);
});
afterAll(() => resetAuditTrail());

const message = (start = '') => ({ content: `${start} ${WORDS}\n\n${FILE}`, cwd: '/agents/ana' });
const byPath = (kind: CallerKind, start?: string) =>
  install.as(kind, 'post', `/api/sessions/${CHAT}/messages`).send(message(start));
const byId = (kind: CallerKind) =>
  install.as(kind, 'post', `/api/capabilities/${ID}/invoke`).send({ id: CHAT, ...message() });

/** What was recorded since the test began, once a later refused message has landed too. */
async function left(): Promise<string[]> {
  expect((await byPath('person, login on', REFUSED)).status).toBe(409);
  const since = () => rows().slice(before);
  const last = `capability.failed ${ID}`;
  const named = () => since().map((row) => `${row.action} ${row.targetId}`);
  await vi.waitFor(() => expect(named()).toContain(last));
  const said = JSON.stringify(since());
  for (const words of [WORDS, FILE, TITLE]) expect(said).not.toContain(words);
  return named().filter((row) => row !== last);
}

describe('sending a chat a message', () => {
  it('leaves no row for the person', async () => {
    expect((await byPath('person, login on')).status).toBe(202);
    expect(await left()).toEqual([]);
  });

  it('by id, leaves the request’s own row for the person, naming only its path', async () => {
    expect((await byId('person, login on')).status).toBe(200);
    await vi.waitFor(async () =>
      expect(await left()).toEqual([`http.post /api/capabilities/${ID}/invoke`])
    );
  });

  it.each([
    ['verified agent', 'agent'],
    ['program key', 'program'],
  ] as const)('leaves one naming its sender: %s', async (kind, actor) => {
    expect((await byPath(kind)).status).toBe(202);
    expect(await left()).toEqual([`capability.invoked ${ID}`]);
    expect(rows()[before]!.actorKind).toBe(actor);
  });

  it('leaves one for a caller nobody could name', async () => {
    expect((await byPath('unverified token')).status).toBe(202);
    expect(await left()).toEqual([`capability.invoked ${ID}`]);
  });
});
