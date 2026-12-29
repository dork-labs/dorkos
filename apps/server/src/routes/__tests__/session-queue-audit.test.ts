/**
 * What changing a message that waits on a chat leaves in the audit log: nothing for the person's
 * own edit or removal, one row for everybody else's and for one that failed, and always one for
 * sending it now. No row holds the message's words.
 *
 * @vitest-environment node
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditEvents } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { createCapabilityAttributionObserver } from '../../services/core/agent-identity/capability-attribution.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import {
  setQueuedMessageControl,
  type QueuedMessageControl,
} from '../../services/core/runtime-doors/chat-turns/queued-message-capabilities.js';
import { turnControlDomain } from '../../services/core/runtime-doors/turn-control-capabilities.js';
import { ActivityService } from '../../services/record/activity/activity-service.js';
import { resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import { wireAuditTrail } from '../../services/record/audit/wire-audit-trail.js';
import {
  MessageQueueStore,
  setMessageQueueStore,
} from '../../services/session/message-queue-store.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { queuedMessageControl } from '../session-queue-handler.js';
import { roomAuthorInstall, type CallerKind } from './room-author-harness.js';

const CHAT = '00000000-0000-4000-8000-0000000000af';
const OLD_WORDS = 'the harbor crane is painted teal';
const NEW_WORDS = 'the lighthouse stairs are painted plum';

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

let messageId = '';
const rows = () => install.stores().db.select().from(auditEvents).all();
let before = 0;

beforeAll(() => {
  const { db } = install.stores();
  wireAuditTrail({ db, activity: activity(), installId: 'inst-1', readOwnerAccount: () => null });
});
beforeEach(() => {
  everyKeyReachesAll();
  const store = new MessageQueueStore(createTestDb());
  setMessageQueueStore(store);
  messageId = store.enqueue({ sessionId: CHAT, content: OLD_WORDS, clientId: 'window-1' }).id;
  // Who may change it is `session-queue-callers.test.ts`; here every caller that gets this far may.
  const work: QueuedMessageControl = queuedMessageControl(undefined, () => true);
  setQueuedMessageControl({
    ...work,
    changeRefusal: async () => undefined,
    sendNow: async () => ({ outcome: 'moved-to-front' }) as never,
  });
  before = rows().length;
});
afterEach(() => {
  setQueuedMessageControl(undefined);
  setMessageQueueStore(undefined);
  installProgramReach(null);
});
afterAll(() => resetAuditTrail());

type Verb = 'update' | 'remove' | 'send';
const idOf = (verb: Verb) => `sessions.${verb}_queued_message`;
const change = { content: NEW_WORDS };

function byPath(kind: CallerKind, verb: Verb, message = messageId) {
  const url = `/api/sessions/${CHAT}/queue/${message}`;
  if (verb === 'update') return install.as(kind, 'patch', url).send(change);
  if (verb === 'remove') return install.as(kind, 'delete', url);
  return install.as(kind, 'post', `${url}/steer`);
}
const byId = (kind: CallerKind, verb: Verb) =>
  install
    .as(kind, 'post', `/api/capabilities/${idOf(verb)}/invoke`)
    .send({ id: CHAT, messageId, ...(verb === 'update' && { change }) });

/** What was recorded since the test began, once a later recorded call has landed too. */
async function left(): Promise<string[]> {
  expect((await byPath('person, login on', 'remove', 'no-such-message')).status).toBe(404);
  const since = () => rows().slice(before);
  const last = `capability.failed ${idOf('remove')}`;
  const named = () => since().map((row) => `${row.action} ${row.targetId}`);
  await vi.waitFor(() => expect(named()).toContain(last));
  const said = JSON.stringify(since());
  for (const words of [OLD_WORDS, NEW_WORDS]) expect(said).not.toContain(words);
  return named().filter((row) => row !== last);
}

describe.each<Verb>(['update', 'remove'])('to %s a waiting message', (verb) => {
  it('leaves no row for the person', async () => {
    expect((await byPath('person, login on', verb)).status).toBe(200);
    expect(await left()).toEqual([]);
  });

  it('by id, leaves the request’s own row for the person, naming only its path', async () => {
    expect((await byId('person, login on', verb)).status).toBe(200);
    await vi.waitFor(async () =>
      expect(await left()).toEqual([`http.post /api/capabilities/${idOf(verb)}/invoke`])
    );
  });

  it('leaves one naming the agent that did it', async () => {
    expect((await byPath('verified agent', verb)).status).toBe(200);
    expect(await left()).toEqual([`capability.invoked ${idOf(verb)}`]);
    expect(rows()[before]!.actorKind).toBe('agent');
  });
});

it('leaves a row when the person sends one now', async () => {
  expect((await byPath('person, login on', 'send')).status).toBe(200);
  expect(await left()).toEqual([`capability.invoked ${idOf('send')}`]);
});
