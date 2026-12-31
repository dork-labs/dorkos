/**
 * What a chat ever took from outside is saved with it, so "is the whole chat clean" gets the same
 * answer after a restart. "A restart" here is what one leaves: the same rows, and nothing in this
 * process's memory, the chat's first id included. Turns and reads go through the real mark path.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { eq, sessionEverOutside, type Db } from '@dorkos/db';
import type { TrustedSource } from '@dorkos/shared/permissions';
import { resetSessionKeys } from '../../../../session/resolution/session-key-registry.js';
import {
  disposeProjector,
  getOrCreateProjector,
  rekeyProjector,
} from '../../../../session/session-state-projector.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../agent-identity/__tests__/agent-home-fixture.js';
import { wholeChatIsClean } from '../../chat-outside-words.js';
import { setContinuationHoldDb } from '../../continuation-hold.js';
import { noteReadMark, resetLiveOutsiderTurns } from '../../live-outsider-turns.js';
import { markRunningTurnOutsider } from '../../turn-levels.js';
import { markReasonOf } from '../card-reason.js';
import { everOutsideOf, setEverOutsideDb } from '../ever-outside.js';
import { EVER_SOURCES_MAX, type ReadMarkSource } from '../mark-source.js';
import { setOutsideTextPort } from '../outside-text-switch.js';
import { setTrustedSourcesPort } from '../trusted-sources.js';
import { PAGE, WREN, ownersTurn, readThenCleanTurn, restart, turn } from './whole-chat-fixture.js';

/** No agent has changed anything in a connected app without asking. */
const NO_UNASKED_WRITES = { appOf: () => undefined, unaskedWritesIn: () => false };

const TEAM: ReadMarkSource = { kind: 'connector', connectionId: 'conn-team', toolkit: 'linear' };
const TRUSTS_TEAM: TrustedSource = {
  kind: 'connection',
  connectionId: 'conn-team',
  id: 'ts_aaaaaaaa01',
  addedAt: '2026-12-21T12:00:00.000Z',
};

let db: Db;
let trusted: unknown[];
let counter = 0;
const fresh = () => `ever-${(counter += 1)}`;

/** The chat's runtime gives it a new id, as a first turn does. */
function renamed(chat: string): string {
  const next = `${chat}-new`;
  getOrCreateProjector(chat);
  rekeyProjector(chat, next);
  disposeProjector(next);
  return next;
}

beforeEach(() => {
  registerTestHomes([WREN]);
  db = createTestDb();
  trusted = [];
  setTrustedSourcesPort({ ...NO_UNASKED_WRITES, list: () => trusted, ownerMadeAt: () => true });
  restart(db);
});
afterEach(() => {
  setEverOutsideDb(undefined);
  setContinuationHoldDb(undefined);
  setTrustedSourcesPort(undefined);
  setOutsideTextPort(undefined);
  resetLiveOutsiderTurns();
  resetSessionKeys();
  clearTestHomes();
});

describe('whether the whole chat is clean, after a restart', () => {
  it('still counts what an earlier turn read, and names it on the card', async () => {
    const chat = fresh();
    await readThenCleanTurn(chat, PAGE);
    restart(db);
    await turn(chat);
    expect(wholeChatIsClean(chat, WREN)).toBe(false);
    expect(markReasonOf({ sessionIds: [chat], agentPath: WREN })).toMatchObject({
      kind: 'reads',
      reads: [{ kind: 'website', host: 'example.com' }],
    });
  });

  it('still counts outside words that started a turn', async () => {
    const chat = fresh();
    await turn(chat, { permissionCeiling: 'runtime-default' });
    await turn(chat);
    restart(db);
    await turn(chat);
    expect(wholeChatIsClean(chat, WREN)).toBe(false);
  });

  it('still counts what it read while Outside text is Don’t ask', async () => {
    setOutsideTextPort({ stopAt: () => 'off' });
    setTrustedSourcesPort({
      ...NO_UNASKED_WRITES,
      list: () => [],
      ownerMadeAt: () => true,
      outsideTextOff: () => true,
    });
    const chat = fresh();
    await turn(chat);
    markRunningTurnOutsider(chat, WREN, PAGE);
    restart(db);
    await ownersTurn(chat);
    expect(everOutsideOf(chat)).toEqual([{ kind: 'web', host: 'example.com', soleHost: true }]);
    expect(wholeChatIsClean(chat, WREN)).toBe(false);
  });

  it('leaves a chat with nothing recorded clean', async () => {
    const chat = fresh();
    await turn(chat);
    restart(db);
    await turn(chat);
    expect(wholeChatIsClean(chat, WREN)).toBe(true);
    expect(db.select().from(sessionEverOutside).all()).toEqual([]);
  });

  it('judges a saved source against the trusted list as it is now', async () => {
    const chat = fresh();
    trusted = [TRUSTS_TEAM];
    await readThenCleanTurn(chat, TEAM);
    restart(db);
    await turn(chat);
    expect(wholeChatIsClean(chat, WREN)).toBe(true);
    trusted = [];
    expect(wholeChatIsClean(chat, WREN)).toBe(false);
  });

  it('follows a chat to the id it gained, read before the rename or after it', async () => {
    const [before, after] = [fresh(), fresh()];
    await readThenCleanTurn(before, PAGE);
    const ids = [renamed(before), renamed(after)];
    await readThenCleanTurn(after, PAGE);
    restart(db);
    for (const chat of ids) {
      await turn(chat);
      expect(wholeChatIsClean(chat, WREN)).toBe(false);
    }
  });

  it('counts a record it cannot read as not clean', async () => {
    const chat = fresh();
    await readThenCleanTurn(chat, PAGE);
    db.update(sessionEverOutside)
      .set({ sources: 'not a list' })
      .where(eq(sessionEverOutside.sessionId, chat))
      .run();
    restart(db);
    await turn(chat);
    expect(everOutsideOf(chat)).toBe('unreadable');
    expect(wholeChatIsClean(chat, WREN)).toBe(false);
  });
});

describe('the saved record', () => {
  it('keeps which places, never the tool that read them', async () => {
    const chat = fresh();
    await readThenCleanTurn(chat, PAGE);
    const row = db.select().from(sessionEverOutside).get();
    expect(JSON.parse(row!.sources)).toEqual([
      { kind: 'web', host: 'example.com', soleHost: true },
    ]);
  });

  it('stops listing past the bound and says something is missing', () => {
    const chat = fresh();
    for (let i = 0; i < EVER_SOURCES_MAX + 5; i += 1) {
      noteReadMark(chat, WREN, { kind: 'web', host: `site-${i}.example` });
    }
    restart(db);
    const saved = everOutsideOf(chat);
    expect(saved).toHaveLength(EVER_SOURCES_MAX + 1);
    expect(saved).toContainEqual({ kind: 'unknown' });
  });
});
