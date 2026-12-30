/**
 * The key limit of a chat whose turn ran on another computer: what holds the turns that follow,
 * before and after the home restarts.
 *
 * @vitest-environment node
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { eq, turnRuns } from '@dorkos/db';
import { WRITTEN_MAX } from '@dorkos/shared/merged-holds';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { refuseChatRows } from './chat-rows-refused.fixture.js';
import { BY_KEY, CHAT, CLEAN, KEY, MESSAGE, boot, shutDown } from './remote-chat.fixture.js';
import '../../../__tests__/setup/reaches-a-turn.js';

afterEach(shutDown);

describe('the limit of a key whose turn ran on another computer', () => {
  it('holds the turn that carries the chat on, before and after a restart', async () => {
    const db = createTestDb();
    const first = await boot(db);
    // An earlier free turn here says nothing about the turn there.
    await first.ranHere();
    first.runs(BY_KEY);
    await Promise.resolve();
    for (const home of [first, await boot(db)]) {
      expect(home.carryOn()).toEqual({ permissionCeiling: KEY, continues: true });
      expect(home.hands()).toEqual(KEY);
      // Carrying it on keeps the limit for the turn after.
      expect(home.wakes()).toEqual({});
      await Promise.resolve();
      expect(home.carryOn()).toMatchObject({ permissionCeiling: KEY });
    }
    const after = await boot(db);
    after.runs({ origin: { kind: 'resume' }, ...after.carryOn() } as never);
    await Promise.resolve();
    expect((await boot(db)).carryOn()).toMatchObject({ permissionCeiling: KEY });
  });

  it('stays while its turn waits in line and a person’s starts, across a restart', async () => {
    const db = createTestDb();
    const home = await boot(db);
    const waits = eq(turnRuns.id, home.sends(BY_KEY));
    db.update(turnRuns).set({ status: 'queued', ownerEpoch: null }).where(waits).run();
    home.runs(CLEAN);
    await Promise.resolve();
    for (const now of [home, await boot(db)]) expect(now.hands()).toEqual(KEY);
  });

  it('stays beside the hold when that turn read outside words', async () => {
    const db = createTestDb();
    const first = await boot(db);
    await first.reads(first.runs(BY_KEY));
    for (const home of [first, await boot(db)]) {
      const { permissionCeiling, carriedMarks } = home.carryOn();
      expect(permissionCeiling).toEqual(expect.arrayContaining(['runtime-default', KEY]));
      expect(carriedMarks).toEqual({ outsider: true });
      expect(home.hands()).toEqual(KEY);
    }
  });

  it.each([
    ['', false],
    [' it was already under', true],
  ])(
    'stays beside the hold%s when the chat reads outside words after a restart',
    async (_already, held) => {
      const db = createTestDb();
      const first = await boot(db);
      const run = first.runs(BY_KEY);
      await Promise.resolve();
      if (held) await first.reads(run);
      const after = await boot(db);
      after.readsHere();
      for (const home of [after, await boot(db)]) {
        expect(home.carryOn().permissionCeiling).toEqual(
          expect.arrayContaining(['runtime-default', KEY])
        );
        expect(home.hands()).toEqual(KEY);
      }
    }
  );

  it.each([
    ['a person’s message', CLEAN],
    ['another chat’s message', MESSAGE],
  ])('ends when %s starts a turn there, not when it is sent', async (_who, start) => {
    const db = createTestDb();
    const first = await boot(db);
    first.runs(BY_KEY);
    const next = first.sends(start);
    await Promise.resolve();
    expect(first.hands()).toEqual(KEY);
    expect(first.started(next, 'caller')).toBe(true);
    await Promise.resolve();
    expect(first.carryOn()).toEqual({ continues: true });
    expect((await boot(db)).carryOn()).toEqual({ continues: true });
  });

  it('ends when a free turn starts on this computer', async () => {
    const db = createTestDb();
    const first = await boot(db);
    first.runs(BY_KEY);
    await Promise.resolve();
    await first.ranHere();
    expect(first.carryOn()).toEqual({ continues: true });
    expect((await boot(db)).carryOn()).toEqual({ continues: true });
  });

  it('follows the limit of a turn that started here to a turn there', async () => {
    const db = createTestDb();
    const first = await boot(db);
    first.record.noteChatTurn(CHAT, KEY, { permissionCeiling: KEY } as never);
    await first.reads(first.runs({ ...MESSAGE, permissionCeiling: KEY }));
    expect((await boot(db)).hands()).toEqual(KEY);
    first.runs(CLEAN);
    await Promise.resolve();
    expect((await boot(db)).carryOn()).toEqual({ continues: true });
  });

  it('is kept as the turn is sent, or nothing is sent', async () => {
    const db = createTestDb();
    const home = await boot(db);
    const allow = refuseChatRows(db);
    expect(() => home.sends(BY_KEY)).toThrow();
    allow();
    db.update(turnRuns).set({ status: 'settled' }).run();
    // Its start is never seen, and the home restarts.
    home.ends(home.sends(BY_KEY));
    for (const now of [home, await boot(db)]) {
      expect(now.carryOn()).toMatchObject({ permissionCeiling: KEY });
    }
  });

  it('is read from the chat’s row when this process keeps no note of it', async () => {
    const db = createTestDb();
    const home = await boot(db);
    // Fills the cap in one transaction, so it takes a moment and not seconds.
    const others = (round: string) =>
      db.transaction(() => {
        for (let n = 0; n < WRITTEN_MAX; n++) {
          home.record.replaceKeyLimit(`chat-${round}-${n}`, undefined);
        }
      });
    await home.ranHere();
    home.runs(BY_KEY);
    await Promise.resolve();
    others('first');
    expect(home.record.keyLimitElsewhere(CHAT)).toBe('unknown');
    expect(home.carryOn()).toMatchObject({ permissionCeiling: KEY });
    expect(home.hands()).toEqual(KEY);
    // A person's turn there ends it, on the row too.
    home.runs(CLEAN);
    await Promise.resolve();
    others('second');
    expect(home.record.keyLimitElsewhere(CHAT)).toBe('unknown');
    expect(home.carryOn()).toEqual({ continues: true });
    expect((await boot(db)).carryOn()).toEqual({ continues: true });
  }, 30_000);

  it('leaves no limit after a turn of a person, an agent or a key at Full', async () => {
    const db = createTestDb();
    const full = { asks: 'never', reach: 'everything' };
    const home = await boot(db);
    for (const start of [CLEAN, MESSAGE, { ...MESSAGE, permissionCeiling: full }]) {
      home.runs(start as Partial<TurnStartRequest>);
      await Promise.resolve();
      expect(home.carryOn()).toEqual({ continues: true });
      expect(home.hands()).toBeUndefined();
    }
    expect((await boot(db)).carryOn()).toEqual({ continues: true });
  });
});
