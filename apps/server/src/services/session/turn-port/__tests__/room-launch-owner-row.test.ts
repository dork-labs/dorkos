import { describe, expect, it, vi } from 'vitest';
import { SessionBirthWriteError } from '../../../core/runtime-seam/session-birth-write.js';
import { ownerRow, type RoomLaunchDeps } from '../room-launch.js';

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
      SessionBirthWriteError
    );
    await expect(
      launch(() => undefined, failing()).owner.record('seat-chat', true)
    ).resolves.toBeUndefined();
  });
});
