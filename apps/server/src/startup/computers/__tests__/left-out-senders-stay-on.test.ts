/**
 * @vitest-environment node
 *
 * The senders that reach a chat by another way than the API and `chat_send`
 * (spec `space-computer-contract` §9, W18): the web, a chat app, a mini app, a
 * spin-off's report and a mini app's watch. Each finds a chat that stays on the
 * computer its agent left, by any id the chat has answered to, and a mini app's
 * message to the agent itself opens a new chat where it runs now. On the home
 * startup composes (`two-computers-rig.ts`), with the check startup wires.
 */
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, notifications, sessionMetadata, turnRuns } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { initBoundary } from '../../../lib/boundary.js';
import {
  ChatReportBack,
  REPORT_SETTLE_MS,
} from '../../../services/conversations/chat-messages/chat-report-back.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import {
  facts,
  harness,
} from '../../../services/core/session-relay/__tests__/relay-request-server/relay-request-server.fixtures.js';
import { AgentSendStore } from '../../../services/extensions/agent-send/agent-send-store.js';
import { AgentSendService } from '../../../services/extensions/agent-send/agent-send.js';
import {
  NotificationService,
  setNotificationService,
} from '../../../services/notifications/notification-service.js';
import { NotificationStore } from '../../../services/notifications/notification-store.js';
import {
  chatTakesTurns,
  setRelayPlaces,
} from '../../../services/relay/relay-turns/chat-takes-turns.js';
import { getRunRecord, turnPort } from '../../../services/runs/index.js';
import { registerDurableRekeyResolver } from '../../../services/session/turn-identity/follow-chat-rekey.js';
import { chatMarksKept } from '../remote-chat-marks.js';
import { agentRunsElsewhereNow, chatStaysOnNow } from '../remote-hand-over.js';
import { TestHome, type LinkedBox, type TwoComputers } from './two-computers-rig.js';

const SOON = 90_000;
const APP = 'made-up-app';

// A case steps through minutes, a second at a time.
vi.setConfig({ testTimeout: 60_000 });

let home: TestHome;
let two: TwoComputers;
let app: AgentSendService;
let kept: AgentSendStore;
/** Each renamed chat's old id, and the id it has now. */
const renamed = new Map<string, string>();
let forget: () => void;

beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  home = await TestHome.start();
  await initBoundary(tmpdir());
  runtimeRegistry.setDb(home.db);
  runtimeRegistry.register(new FakeAgentRuntime('claude-code') as never);
  runtimeRegistry.setDefault('claude-code');
  setNotificationService(new NotificationService(new NotificationStore(home.db)));
  forget = registerDurableRekeyResolver((id) => renamed.get(id) ?? id);
  setRelayPlaces({
    staysOn: chatStaysOnNow,
    agentRunsElsewhere: agentRunsElsewhereNow,
    tellOwner: () => {},
  });
  kept = new AgentSendStore(home.db);
  app = new AgentSendService({
    store: kept,
    extensionName: () => 'Made-up app',
    meshCore: () =>
      ({
        get: (id: string) => (id === two.agentId ? { id } : undefined),
        getProjectPath: (id: string) => (id === two.agentId ? home.homeOf(id) : undefined),
        listWithPaths: () => [],
      }) as never,
    port: turnPort,
    staysOn: chatStaysOnNow,
  });
}, 60_000);
beforeEach(async () => {
  two = await home.twoComputers();
});
afterEach(() => {
  renamed.clear();
  home.retire();
});
afterAll(() => {
  app?.stop();
  forget?.();
  setRelayPlaces(undefined);
  setNotificationService(null);
  home?.stop();
  vi.useRealTimers();
});

/** The chat's own row on the home, as a person's chat with the agent. */
function chatRow(sessionId: string): void {
  const row = { launchOrigin: 'interactive', agentPath: home.homeOf(two.agentId) };
  home.db
    .insert(sessionMetadata)
    .values({
      sessionId,
      runtime: 'claude-code',
      createdAt: new Date().toISOString(),
      ...row,
    } as never)
    .onConflictDoUpdate({ target: sessionMetadata.sessionId, set: row })
    .run();
}

/** Move the agent to the second computer, and wait until it runs there. */
async function moveAway(): Promise<void> {
  expect(home.move(two.agentId, two.b).ok).toBe(true);
  await home.until(() => home.where(two.agentId).hostId === two.b.hostId, SOON);
}

/** A chat that ran on the first computer, whose agent then moved to the second. */
async function leftThere(): Promise<string> {
  const { chat } = await home.turn(two.a, two.agentId);
  chatRow(chat);
  await moveAway();
  return chat;
}

/** A chat that ran on this home, whose agent then left for the first computer. */
async function leftHere(): Promise<string> {
  const chat = randomUUID();
  chatRow(chat);
  return chat;
}

/** The id the chat had before its runtime renamed it. */
function oldIdOf(chat: string): string {
  const old = randomUUID();
  renamed.set(old, chat);
  return old;
}

const runs = () => home.db.select().from(turnRuns).all().length;

/** Send the agent a message from the mini app, and wait for the turn to reach `box`. */
async function appSends(box: LinkedBox, idempotencyKey: string): Promise<string> {
  const before = box.starts().length;
  const { sessionId } = await app.send(APP, {
    to: two.agentId,
    text: 'Please review.',
    idempotencyKey,
  });
  await home.until(() => box.starts().length === before + 1, SOON);
  return sessionId!;
}

describe.each([
  ['the computer its agent left', leftThere],
  ['this home', leftHere],
] as const)('a chat that stays on %s', (_where, leave) => {
  describe.each([
    ['its id', (chat: string) => chat],
    ['the id it had before', oldIdOf],
  ] as const)('named by %s', (_name, idOf) => {
    it('takes nothing from the web, a chat app or a mini app', async () => {
      const id = idOf(await leave());
      const before = runs();

      const web = harness({ chats: [facts(id)], deps: { staysOn: chatStaysOnNow } });
      web.send('m', { op: 'session.send', sessionId: id, content: 'Please review.' });
      await home.settle();
      expect(web.answerTo('m')).toMatchObject({ error: { status: 409, code: 'refused' } });
      expect(web.handOverTurn).not.toHaveBeenCalled();

      expect(chatTakesTurns(two.agentId, id)).toBe(false);

      // The app's own reach check reads the row it asks by.
      chatRow(id);
      await expect(
        app.send(APP, { to: id, text: 'Please review.', idempotencyKey: randomUUID() })
      ).rejects.toMatchObject({ code: 'not_allowed' });
      expect(await app.reachOf(APP, id)).toBe('not_reachable');
      expect(runs()).toBe(before);
    });

    it('takes no report, and the person is told with no second try', async () => {
      const parent = idOf(await leave());
      const send = vi.fn();
      const onUndelivered = vi.fn(async () => {});
      const delay = vi.fn(async (_ms: number) => {});
      await new ChatReportBack({
        service: { send },
        store: { listStopsOf: () => [], latestInterruptFrom: () => undefined },
        reportTargetOf: () => ({ parentSessionId: parent }),
        staysOn: chatStaysOnNow,
        agentPathOf: async () => home.homeOf(two.agentId),
        marksOfTurn: () => ({}),
        holdsBackgroundWork: async () => false,
        statusOf: () => null,
        history: async () => [
          { id: 'a1', role: 'assistant', content: 'Done.', timestamp: new Date().toISOString() },
        ],
        delay,
        later: () => {},
        onUndelivered,
      }).onTurnEnd(randomUUID(), null, { to: Date.now() });
      await home.settle();
      expect(onUndelivered).toHaveBeenCalledOnce();
      expect(send).not.toHaveBeenCalled();
      // Only the wait for the turn's last words: no wait before another try.
      expect(delay.mock.calls).toEqual([[REPORT_SETTLE_MS]]);
    });

    it('is not woken by a watch, which ends and tells the person', async () => {
      const id = idOf(await leave());
      const { wakes } = getRunRecord()!;
      const before = runs();
      const watch = wakes.create({ sessionId: id, extensionId: APP, label: 'A made-up watch' });
      await wakes.fire({
        registrationId: watch.id,
        extensionId: APP,
        appName: 'Made-up app',
        eventId: 'something-changed',
        text: 'Something changed.',
      });
      const cards = () =>
        home.db.select().from(notifications).where(eq(notifications.sessionId, id)).all();
      await home.until(() => cards().length > 0, SOON);
      expect(cards()).toHaveLength(1);
      expect(cards()[0]!.body).toMatch(
        /^The chat’s agent moved, so this app’s updates to it stopped\. /
      );
      expect(wakes.get(watch.id)?.state).not.toBe('active');
      expect(runs()).toBe(before);
    });
  });
});

it('lets a chat app open no chat for an agent that runs elsewhere', () => {
  expect(chatTakesTurns(two.agentId, undefined)).toBe(false);
  expect(chatTakesTurns('an-agent-of-this-home', undefined)).toBe(true);
});

it('starts a mini app’s new chat where the agent runs now, and keeps to it', async () => {
  const { a, b, agentId } = two;
  const first = await appSends(a, 'one');
  const [run] = getRunRecord()!.port.list(first);
  await home.begin(a, { runId: run!.id, chat: first, agentId });
  await home.answer(a.fact({ kind: 'ended', runId: run!.id, ending: 'completed' } as never));
  await moveAway();
  expect(chatStaysOnNow(first)).toBeDefined();

  const onA = a.starts().length;
  const next = await appSends(b, 'two');
  expect(next).not.toBe(first);
  expect(chatStaysOnNow(next)).toBeUndefined();
  expect(kept.keptChat(APP, agentId)).toBe(next);
  // An app's words are outside words there too.
  expect(chatMarksKept(next)).toMatchObject({ outsider: true });
  expect(a.starts().length).toBe(onA);
});

it('leaves a chat this home’s mini app kept, for one where the agent runs now', async () => {
  const chat = await leftHere();
  kept.keepChat(APP, two.agentId, chat);
  expect(await appSends(two.a, 'three')).not.toBe(chat);
});
