/**
 * A fire for a watch a beat's chat holds (spec `one-wake-and-watchers` §10.4
 * gap 4, O13, half of P37): no turn starts. The fire is kept for the agent's
 * next beat tick, the agent's kept fires are bounded with one audit line for
 * what the bound drops, and a watch another agent asked for is dropped. Over
 * the real space face, outbox worker, computer face and SQLite, with the
 * heartbeats domain's real read of whose beat a chat is. The other half: the
 * agent's next beat reads it once, marked, through the real `watches` gatherer.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { eq, heartbeatBeats, turnEffects, turnRuns } from '@dorkos/db';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { HeartbeatStore } from '../../heartbeats/heartbeat-store.js';
import { runBeat } from '../../heartbeats/beat-cycle.js';
import type { BeatLaunchRequest } from '../../heartbeats/beat-launch.js';
import { createWatchItemsGatherer } from '../../heartbeats/gatherers/watch-items.js';
import { resolveHeartbeatSettings } from '@dorkos/shared/heartbeat-schemas';
import { resolveWorkingHours } from '@dorkos/shared/working-hours';
import { wakeHarness, type WakeHarness } from './wake-harness.js';

const EPOCH = '01BOOTEPOCHWATCHERBEAT0000';
const APP = 'pr-watcher-demo';
const AGENT = 'agent-beat-demo';
const YESTERDAY_CHAT = 'beat-chat-yesterday-demo';

let h: WakeHarness;
let audited: { action: string; summary: string; target?: unknown }[];

afterEach(async () => {
  await h.dispose();
});

/** A harness whose chat is today's beat chat of {@link AGENT}, beside yesterday's. */
function boot(): WakeHarness {
  audited = [];
  const harness: WakeHarness = wakeHarness({
    epoch: EPOCH,
    launchOrigin: 'heartbeat',
    computer: { registry: runtimeRegistry },
    record: {
      handlers: {
        beatOfChat: (id) => new HeartbeatStore(harness.db).beatOfChat(id),
        audit: (line) => void audited.push(line),
      },
    },
  });
  const beat = (id: string, day: string, chat: string) =>
    harness.db
      .insert(heartbeatBeats)
      .values({
        id,
        agentId: AGENT,
        startedAt: day,
        kind: 'pulse',
        wake: 'tick',
        turnSessionId: chat,
      })
      .run();
  beat('beat-demo-1', '2026-12-21T09:00:00.000Z', YESTERDAY_CHAT);
  beat('beat-demo-2', '2026-12-22T09:00:00.000Z', harness.sessionId);
  return harness;
}

/** One watch on `sessionId`, asked for by `askedByAgentId` when given. */
const register = (sessionId: string, askedByAgentId?: string) =>
  h.record().wakes.create({
    sessionId,
    extensionId: APP,
    label: 'PR #123 in acme/site',
    ...(askedByAgentId ? { askedByAgentId } : {}),
  });

/** Fire one event, then let the worker deliver it. */
async function fireAndDeliver(registrationId: string, eventId: string) {
  const answer = await h.record().wakes.fire({
    registrationId,
    extensionId: APP,
    appName: 'PR Watcher',
    eventId,
    text: `PR #123 in acme/site: ${eventId}.`,
  });
  for (let i = 0; i < 3; i++) await h.pass();
  return h.record().wakes.fireById(answer.fireId)!;
}

const effectOf = (registrationId: string, eventId: string) =>
  h.db
    .select()
    .from(turnEffects)
    .where(eq(turnEffects.key, `wake:watcher:${registrationId}/${eventId}`))
    .get();

const allRuns = () => h.db.select().from(turnRuns).all();

describe('a fire for a watch a beat’s chat holds (§10.4 gap 4)', () => {
  it('starts no turn and keeps the fire for the beat’s next tick, today’s chat or yesterday’s (P37)', async () => {
    h = boot();
    const today = register(h.sessionId, AGENT);
    const yesterday = register(YESTERDAY_CHAT);
    const first = await fireAndDeliver(today.id, 'pr-123:merged');
    const second = await fireAndDeliver(yesterday.id, 'pr-123:closed');

    expect(allRuns()).toEqual([]);
    expect(h.answered).toEqual([]);
    for (const [reg, fired, eventId] of [
      [today, first, 'pr-123:merged'],
      [yesterday, second, 'pr-123:closed'],
    ] as const) {
      expect(fired).toMatchObject({ runId: null, outcome: 'kept' });
      expect(effectOf(reg.id, eventId)?.state).toBe('done');
      // The watch goes on: a kept fire ends nothing.
      expect(h.record().wakes.get(reg.id)?.state).toBe('active');
    }
    // What the beat's next tick will read, oldest first, each once.
    const chats = [h.sessionId, YESTERDAY_CHAT];
    expect(h.record().wakes.keptForBeat(chats, 10)).toEqual([
      expect.objectContaining({ id: first.id, content: first.content }),
      expect.objectContaining({ id: second.id, content: second.content }),
    ]);
    expect(h.record().wakes.readKeptFire(first.id, 'run-beat-demo')).toBe(true);
    expect(h.record().wakes.readKeptFire(first.id, 'run-beat-demo')).toBe(false);
    expect(
      h
        .record()
        .wakes.keptForBeat(chats, 10)
        .map((item) => item.id)
    ).toEqual([second.id]);
    expect(audited).toEqual([]);
  });

  it('drops the oldest kept fire past twenty, with one audit line and no message words', async () => {
    h = boot();
    const reg = register(h.sessionId);
    const fired = [];
    for (let i = 1; i <= 21; i++) fired.push(await fireAndDeliver(reg.id, `pr-123:push-${i}`));

    expect(allRuns()).toEqual([]);
    expect(h.record().wakes.fireById(fired[0]!.id)?.outcome).toBe('dropped');
    const kept = h.record().wakes.keptForBeat([h.sessionId, YESTERDAY_CHAT], 50);
    expect(kept.map((item) => item.id)).toEqual(fired.slice(1).map((fire) => fire.id));
    expect(audited).toEqual([
      expect.objectContaining({
        action: 'wake.beat_items_dropped',
        target: expect.objectContaining({ type: 'agent', id: AGENT }),
        summary: '1 older item for its next beat was dropped (more than 20 waited).',
      }),
    ]);
    expect(JSON.stringify(audited)).not.toContain('acme/site');
  });

  it('drops a fire for a watch another agent asked for, and ends that watch', async () => {
    h = boot();
    const reg = register(h.sessionId, 'agent-someone-else-demo');
    const fired = await fireAndDeliver(reg.id, 'pr-123:merged');

    expect(allRuns()).toEqual([]);
    expect(fired).toMatchObject({ runId: null, outcome: 'dropped' });
    expect(h.record().wakes.get(reg.id)).toMatchObject({ state: 'ended', endedBy: 'chat_gone' });
    expect(effectOf(reg.id, 'pr-123:merged')?.state).toBe('done');
    expect(h.record().wakes.keptForBeat([h.sessionId], 10)).toEqual([]);
  });
});

/** The agent's next beat, over the real run record and heartbeat tables, with a fake launch. */
async function nextBeat(launches: BeatLaunchRequest[]) {
  const wakes = () => h.record().wakes;
  return runBeat(
    {
      store: new HeartbeatStore(h.db),
      hoursFor: () => resolveWorkingHours({ timezone: 'UTC', workingHours: null }),
      gatherers: { watches: createWatchItemsGatherer(wakes) },
      todoPromises: { list: () => [] },
      launcher: {
        async launch(request) {
          launches.push(request);
          queueMicrotask(() => request.onSettled('ok'));
          return { status: 'started', sessionId: request.sessionId };
        },
        isBusy: () => false,
        lastError: () => null,
        rename: async () => undefined,
      },
      outbox: {
        accept: async () => 0,
        resolve: () => undefined,
        openRaises: () => [],
        raiseFailing: async () => undefined,
        deliverReport: async () => undefined,
      },
      clock: { now: () => Date.now(), setTimeout: () => undefined, clearTimeout: () => undefined },
      onFinished: () => undefined,
      readKeptFire: (fireId, runId) => wakes().readKeptFire(fireId, runId),
    },
    {
      agent: { id: AGENT, name: 'Demo', runtime: 'claude-code', projectPath: '/agents/demo' },
      settings: resolveHeartbeatSettings({ watch: ['todos'] }),
      checklist: null,
      mtimeMs: 0,
    },
    { wake: 'timer' },
    {}
  );
}

describe('the beat’s next tick (§10.4 gap 4, P37)', () => {
  it('reads a kept fire once, marked, with its fenced words as stored, and adds no tick', async () => {
    h = boot();
    const reg = register(h.sessionId, AGENT);
    const fired = await fireAndDeliver(reg.id, 'pr-123:merged');
    expect(fired.outcome).toBe('kept');
    expect(allRuns()).toEqual([]);

    const launches: BeatLaunchRequest[] = [];
    expect(await nextBeat(launches)).toEqual({ outcome: 'no-end-beat' });
    expect(launches).toHaveLength(1);
    expect(launches[0]!.carriedMarks).toEqual({ outsider: true });
    expect(launches[0]!.content).toContain(fired.content);
    expect(h.record().wakes.fireById(fired.id)).toMatchObject({
      runId: launches[0]!.messageId,
      outcome: null,
    });
    // Read once: the tick after it finds nothing kept, and nothing ran besides the beat.
    expect(await nextBeat(launches)).toEqual({ outcome: 'quiet' });
    expect(launches).toHaveLength(1);
    expect(allRuns()).toEqual([]);
  });
});
