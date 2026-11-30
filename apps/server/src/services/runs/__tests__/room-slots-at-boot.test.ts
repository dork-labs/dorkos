/**
 * The boot path rebuilds the rooms domain's slots (T10b, spec
 * turns-survive-restarts §3.10): {@link startRunEffects}, which startup calls
 * once the server listens, takes a slot for every live room run before the
 * worker's first pass. Through the installed record, not a harness that calls
 * the rebuild itself.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  getRunRecord,
  installRunRecord,
  setRoomSlotSeat,
  startRunEffects,
  uninstallRunRecord,
} from '../index.js';
import type { RoomSlotHolder, RoomSlotSeat } from '../room-admission.js';

afterEach(() => {
  setRoomSlotSeat(undefined);
  uninstallRunRecord();
});

describe('starting the effects at boot', () => {
  it('takes a slot for a room run that was already running', () => {
    installRunRecord(createTestDb(), {
      epoch: '01BXXR00MRUN0000000000000C',
      ownerHolds: () => true,
    });
    const taken: Array<RoomSlotHolder & { runId: string }> = [];
    setRoomSlotSeat({
      holds: () => false,
      rebuild: (holders: ReadonlyArray<RoomSlotHolder & { runId: string }>) =>
        taken.push(...holders),
    } as unknown as RoomSlotSeat);
    const { line, store } = getRunRecord()!;
    const at = Date.now();
    const run = line.save({
      sessionId: crypto.randomUUID(),
      hold: {
        roomId: 'room-a',
        authorId: 'ana',
        agentPath: '/agents/ana',
        displayName: 'Ana',
        firstEntryId: 'room-a-e1',
        firstAt: at,
        triggers: [
          {
            entryId: 'room-a-e1',
            reason: 'mention',
            depth: 0,
            engaged: null,
            duringTurn: false,
            at,
          },
        ],
        parked: false,
      },
      availableAt: at,
    });
    store.move(store.get(run.id)!, 'starting', store.lease());
    store.move(store.get(run.id)!, 'started', { startedAt: store.stamp() });

    startRunEffects();
    getRunRecord()!.worker.stop();
    expect(taken.map((holder) => holder.runId)).toEqual([run.id]);
  });
});
