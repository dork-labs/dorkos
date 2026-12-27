import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sessionMetadata } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { describe, expect, it, vi } from 'vitest';
import { RuntimeRegistry } from '../../../core/runtime-registry.js';
import { EffectStore } from '../../../runs/effects/effect-store.js';
import {
  continueRunInChat,
  continuedRoomRunIsCurrent,
} from '../../../runs/effects/move-waiting-run.js';
import { RunStore } from '../../../runs/run-store.js';
import { ChatLinkStore, setChatLinkStore } from '../../fleet/chat-link-store.js';
import { RequiredLaunchWriteError } from '../../launch/prepare-turn-launch.js';
import { ownerRow, type RoomLaunchDeps } from '../room-launch.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';

const origin = { kind: 'room', externalAuthor: false } as const;
const seat = {
  kind: 'room-seat',
  roomId: 'room-1',
  authorId: 'author-1',
  agentPath: '/agents/ana',
  allocationCreatedAt: '2026-11-19T00:00:00.000Z',
  seatCreatedAt: '2026-11-19T00:00:00.000Z',
} as const;

function launch(pendingSeatBirth: RoomLaunchDeps['pendingSeatBirth'], write = vi.fn()) {
  const deps = {
    runtimes: { persistSessionRuntime: write, forgetUnstartedSession: vi.fn() },
    runtimeTypeOf: vi.fn(),
    pendingSeatBirth,
  } as unknown as RoomLaunchDeps;
  const request = {
    sessionId: 'seat-chat',
    origin,
    room: { roomId: 'room-1', authorId: 'author-1', agentPath: '/agents/ana', bound: true },
  } as unknown as Parameters<typeof ownerRow>[1];
  return { owner: ownerRow(deps, request, 'codex'), write };
}

describe("a room turn's owner row and its seat's birth", () => {
  it('carries the pending birth on the launch write only, under the turn’s own agent', async () => {
    const pending = vi.fn().mockReturnValue({ ...seat, agentPath: '/stale/spelling' });
    const { owner, write } = launch(pending, vi.fn().mockResolvedValue(true));

    await owner.record('seat-chat', true);
    await owner.record('canonical-chat', false);

    expect(pending).toHaveBeenCalledWith('seat-chat');
    expect(write).toHaveBeenNthCalledWith(1, 'seat-chat', 'codex', origin, '/agents/ana', {
      ...seat,
      agentPath: '/agents/ana',
    });
    expect(write).toHaveBeenLastCalledWith('canonical-chat', 'codex', origin, '/agents/ana');
  });

  it("ignores a birth that belongs to another room's seat", async () => {
    const { owner, write } = launch(
      () => ({ ...seat, roomId: 'room-2' }),
      vi.fn().mockResolvedValue(true)
    );

    await owner.record('seat-chat', true);

    expect(write).toHaveBeenCalledWith('seat-chat', 'codex', origin, '/agents/ana');
  });

  it('stops the launch when a pending birth cannot be written, and only then', async () => {
    const failing = () => vi.fn().mockRejectedValue(new Error('database is locked'));

    await expect(launch(() => seat, failing()).owner.record('seat-chat', true)).rejects.toThrow(
      RequiredLaunchWriteError
    );
    await expect(
      launch(() => undefined, failing()).owner.record('seat-chat', true)
    ).resolves.toBeUndefined();
  });
});

it.each([
  { firstWriter: 'the room bind', settingsFirst: false },
  { firstWriter: 'an earlier settings write', settingsFirst: true },
])(
  'keeps the saved continuation after $firstWriter and a failed room launch',
  async ({ settingsFirst }) => {
    const agentPath = mkdtempSync(join(tmpdir(), 'room-launch-owner-'));
    const db = createTestDb();
    const runtimes = new RuntimeRegistry();
    runtimes.setDb(db);
    runtimes.register(new FakeAgentRuntime('codex'));
    const links = new ChatLinkStore(db);
    setChatLinkStore(links);
    try {
      const sessionId = 'continued-chat';
      const link = {
        toSessionId: sessionId,
        fromSessionId: 'source-chat',
        why: 'account_out',
        fromRuntime: 'codex',
        toRuntime: 'codex',
        createdAt: '2026-11-19T00:00:00.000Z',
        createdBy: null,
        seed: 'Review the invoice fixtures.',
      } as const;
      links.saveMove(link, () => {});
      const read = (id: string) =>
        db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get();
      if (settingsFirst) {
        await runtimes.saveSessionSettings(
          sessionId,
          { model: 'fixture-model' },
          links.pendingBirth(sessionId)
        );
        expect(read(sessionId)).toMatchObject({
          runtime: null,
          model: 'fixture-model',
          modelLaunchState: 'pending-v1',
        });
      }

      const runs = new RunStore(db, { epoch: '01ARZ3NDEKTSV4RRFFQ69G5FAV' });
      const run = runs.create({
        chatKey: link.fromSessionId,
        status: 'queued',
        openedBy: 'caller',
        origin,
      });
      expect(
        continueRunInChat({ runs, effects: new EffectStore(db) }, run.id, sessionId, {
          from: { id: 'meadow', label: 'Meadow' },
          to: { id: 'orchard', label: 'Orchard' },
          why: 'out',
        })
      ).toBeDefined();
      const deps: RoomLaunchDeps = {
        runtimes,
        runtimeTypeOf: async () => 'codex',
        continuedRoomRunIsCurrent: (tx, request) => continuedRoomRunIsCurrent(tx, runs, request),
      };
      const request = {
        sessionId,
        origin,
        runId: run.id,
        attempt: run.attempt,
        accountRef: 'orchard',
        room: { roomId: 'fixture-room', authorId: 'fixture-author', agentPath, bound: false },
      } as Parameters<typeof ownerRow>[1];
      const owner = ownerRow(deps, request, 'codex');
      await owner.record(sessionId, true);
      const stored = read(sessionId);
      expect(stored).toMatchObject({ runtime: 'codex', modelLaunchState: 'pending-v1' });
      expect(links.pendingBirth(sessionId)).toBeUndefined();

      await owner.forget();
      expect(read(sessionId)).toEqual(stored);
      expect(links.linkTo(sessionId)).toMatchObject(link);

      const disposable = 'discarded-room-placeholder';
      const unowned = ownerRow(deps, { ...request, sessionId: disposable }, 'codex');
      await unowned.record(disposable, true);
      expect(read(disposable)).toMatchObject({ runtime: 'codex' });
      await unowned.forget();
      expect(read(disposable)).toBeUndefined();
    } finally {
      setChatLinkStore(undefined);
      db.$client.close();
      rmSync(agentPath, { recursive: true, force: true });
    }
  }
);
