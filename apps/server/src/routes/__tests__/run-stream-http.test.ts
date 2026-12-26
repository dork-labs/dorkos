/**
 * The run stream over HTTP, `GET /api/runs/:runId/events` (spec
 * `send-to-an-agent` §9.2, D9): who may read it (P10), that it carries only a
 * run's status, its reply's words and its end, with replay inside the window
 * and a snapshot past it (P37), and that nothing ends it for time (P11). Real
 * SQLite, the real run record and the real chain; the turn's events are told
 * through the run's own teller, as the dispatcher tells them.
 *
 * @vitest-environment node
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ulid } from 'ulidx';
import { apikey, eq, programCallers } from '@dorkos/db';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { settleProgramConnections } from '../../services/core/auth/programs/live-program-connections.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import { setRunStreamDeps } from '../../services/runs/sends/run-doors.js';
import { sendWorld, type SendWorld } from '../../services/runs/sends/__tests__/send-fixture.js';
import {
  endRun,
  openRunStream,
  releaseRunningRuns,
  runningRun,
  tell,
  runStreamAreas,
  runStreamGroup,
} from './run-stream.fixture.js';

const NO_RUN = 'No run you can read has that id.';

let world: SendWorld;
const as: { user?: RequestUser } = {};
const site = swappableServer();
let home: string;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-run-stream-http-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

beforeEach(() => {
  world = sendWorld([
    { id: 'key-a' },
    { id: 'key-b', row: { reach: 'own' } },
    { id: 'key-c', row: { reach: 'all' } },
  ]);
  as.user = keyUser('key-a') as RequestUser;
  site.mount(
    honoGroupListener(runStreamGroup(world.deps), {
      before: async (c, next) => {
        if (as.user) c.set('user', as.user);
        await next();
      },
    })
  );
});

afterEach(() => {
  vi.useRealTimers();
  releaseRunningRuns();
  setRunStreamDeps(undefined);
});

const openStream = (runId: string, lastEventId?: string) =>
  openRunStream(site.server, runId, lastEventId);

describe('who may read a run’s stream (P10)', () => {
  it('opens for the starter, the owner and an all-reach key; anyone else as no run at all', async () => {
    const runId = runningRun(world);
    const refused: unknown[] = [];
    for (const user of [keyUser('key-b'), keyUser('key-a')]) {
      as.user = user as RequestUser;
      const missing = user.credentialId === 'key-a' ? ulid() : runId;
      const stream = await openStream(missing);
      expect(stream.res.status).toBe(404);
      refused.push(await stream.res.json());
    }
    expect(refused[0]).toEqual(refused[1]);
    expect(refused[0]).toMatchObject({ code: 'not_found', detail: NO_RUN });
    for (const user of [keyUser('key-a'), undefined, keyUser('key-c')]) {
      as.user = user as RequestUser | undefined;
      const stream = await openStream(runId);
      expect(stream.res.status).toBe(200);
      await stream.until(1);
      expect(stream.frames[0]!.data).toMatchObject({
        type: 'run.status',
        payload: { status: 'running' },
      });
      await stream.cancel();
    }
  });
});

describe('what a stream asks before it opens', () => {
  it('is blocked for a program where the owner blocked messages, as runs.get is, and not for the owner', async () => {
    const runId = runningRun(world);
    runStreamAreas({ messages: 'blocked' });
    const blocked = await openStream(runId);
    expect([blocked.res.status, (await blocked.res.json()).code]).toEqual([403, 'forbidden']);
    as.user = undefined;
    const owner = await openStream(runId);
    expect(owner.res.status).toBe(200);
    await owner.cancel();
  });

  it('refuses a caller that holds as many streams as it may, and takes it back when one closes', async () => {
    const runId = runningRun(world);
    const streams = [];
    for (let i = 0; i < 64; i += 1) streams.push(await openStream(runId));
    expect((await openStream(runId)).res.status).toBe(503);
    await streams[0]!.cancel();
    await vi.waitFor(async () => {
      const again = await openStream(runId);
      expect(again.res.status).toBe(200);
      await again.cancel();
    });
    await Promise.all(streams.slice(1).map((stream) => stream.cancel()));
  });
});

describe('a stream and the credential that opened it', () => {
  it.each([
    ['removed', () => world.db.delete(apikey).where(eq(apikey.id, 'key-c')).run()],
    [
      'given another reach',
      () =>
        world.db
          .update(programCallers)
          .set({ reach: 'own' })
          .where(eq(programCallers.keyId, 'key-c'))
          .run(),
    ],
  ])('settles with a key that was %s, and leaves another key’s stream', async (_how, change) => {
    const runId = runningRun(world);
    as.user = { ...keyUser('key-c'), reachedAll: true } as RequestUser;
    const settled = await openStream(runId);
    as.user = keyUser('key-a') as RequestUser;
    const kept = await openStream(runId);
    await Promise.all([settled.until(1), kept.until(1)]);

    change();
    settleProgramConnections(world.db);

    await settled.ended();
    tell(runId, { type: 'text_delta', data: { text: 'Draft.' } });
    await kept.until(2);
    expect(settled.frames).toHaveLength(1);
    expect(kept.isClosed()).toBe(false);
    await kept.cancel();
  });
});

describe('what a run’s stream carries (P37)', () => {
  it('sends only status, the reply’s words and the end, replays inside the window, and snapshots past it', async () => {
    const runId = runningRun(world);
    const first = await openStream(runId);
    await first.until(1);
    tell(runId, { type: 'tool_call_start', data: { toolCallId: 't1', toolName: 'Read' } });
    tell(runId, { type: 'thinking_delta', data: { text: 'hmm' } });
    tell(runId, { type: 'text_delta', data: { text: 'Draft ' } });
    tell(runId, { type: 'tool_result', data: { toolCallId: 't1', result: 'secret' } });
    tell(runId, { type: 'approval_required', data: { toolCallId: 't2', toolName: 'Bash' } });
    tell(runId, { type: 'text_delta', data: { text: 'ready.' } });
    await first.until(4);
    expect(first.frames.map((f) => [f.event, f.data.payload])).toEqual([
      ['run.status', { status: 'running' }],
      ['run.text', { delta: 'Draft ' }],
      ['run.held', {}],
      ['run.text', { delta: 'ready.' }],
    ]);
    expect(JSON.stringify(first.frames)).not.toMatch(/secret|hmm|Bash/);

    const inside = await openStream(runId, first.frames[1]!.id);
    await inside.until(2);
    expect(inside.frames.map((f) => f.data.seq)).toEqual([
      first.frames[2]!.data.seq,
      first.frames[3]!.data.seq,
    ]);

    const stale = first.frames[1]!.id!.replace(/-[^-]+-(\d+)$/, '-oldgeneration-$1');
    const past = await openStream(runId, stale);
    await past.until(2);
    expect(past.frames.map((f) => [f.event, f.data.seq, f.data.payload])).toEqual([
      ['run.status', null, { status: 'running' }],
      ['run.text', null, { delta: 'Draft ready.', snapshot: true }],
    ]);

    endRun(world, runId);
    await Promise.all([first.ended(), inside.ended(), past.ended()]);
    expect(first.frames.at(-1)).toMatchObject({
      event: 'run.ended',
      data: { payload: { ending: 'completed' } },
    });
    expect(past.isClosed()).toBe(true);
  });

  it('gives a reader that joins mid-reply the words already written', async () => {
    const runId = runningRun(world);
    world.deps = { ...world.deps, replySoFar: () => 'Draft ' };
    setRunStreamDeps(world.deps);
    const stream = await openStream(runId);
    await stream.until(2);
    tell(runId, { type: 'text_delta', data: { text: 'ready.' } });
    await stream.until(3);
    expect(stream.frames.slice(1).map((f) => f.data.payload)).toEqual([
      { delta: 'Draft ', snapshot: true },
      { delta: 'ready.' },
    ]);
    await stream.cancel();
  });

  it('still ends when the reply cannot be read', async () => {
    const runId = runningRun(world);
    setRunStreamDeps({
      ...world.deps,
      chatHistory: async () => Promise.reject(new Error('the transcript is gone')),
    });
    const stream = await openStream(runId);
    await stream.until(1);
    endRun(world, runId);
    await stream.ended();
    expect(stream.frames.at(-1)!.data.payload).toEqual({ ending: 'completed' });
  });

  it('answers a run that already ended with its status and its end, then closes', async () => {
    const runId = runningRun(world);
    endRun(world, runId);
    const stream = await openStream(runId);
    await stream.ended();
    expect(stream.frames.map((f) => f.event)).toEqual(['run.status', 'run.ended']);
  });
});

describe('a long run (P11)', () => {
  it('keeps the stream open through three hours, then ends it with the reply', async () => {
    const runId = runningRun(world);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const stream = await openStream(runId);
    await stream.until(1);
    await vi.advanceTimersByTimeAsync(3 * 60 * 60 * 1000);
    expect(stream.isClosed()).toBe(false);
    tell(runId, { type: 'text_delta', data: { text: 'Done at last.' } });
    endRun(world, runId);
    await stream.ended();
    expect(stream.frames.map((f) => f.event)).toEqual([
      'run.status',
      'run.text',
      'run.status',
      'run.ended',
    ]);
  });
});
