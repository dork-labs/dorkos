/**
 * The "Outside text" switch on the mark path (spec `fewer-asks` §7.1; §10 items 1, 2 and 4 at Ask
 * and at Off). Ask marks as before. Record only and Off leave the turn unmarked, write the read's
 * `turn.marked` row with that effect, and keep the read in the chat's history; only Off clears it
 * when a hold is checked. A turn a stranger started marks whatever the switch says.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents, type Db } from '@dorkos/db';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { OutsideTextStop } from '@dorkos/shared/permissions';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import { setContinuationHoldDb } from '../../continuation-hold.js';
import { markRunningTurnOutsider, marksOf, recordTurnLevels } from '../../turn-levels.js';
import { endReadMark, everSourcesOf, resetLiveOutsiderTurns } from '../../live-outsider-turns.js';
import {
  chatCarriesOutsideWords,
  chatReadOutsideWords,
  sendingChatHolds,
} from '../../chat-outside-words.js';
import { carryRoomPostWords, roomPostCarriesOutsideWords } from '../../outside-words.js';
import { turnIsClean } from '../../../operator/outside-words/outside-words-turn.js';
import { keptGateHolds, keptMarksOf, turnReadOutsideWords } from '../../outsider-turn.js';
import { resetChainOrigins } from '../../turn-start-marks.js';
import { markEventsOf, resetMarkRecord, setTurnMarkedSink } from '../mark-record.js';
import { outsideTextStopFor, setOutsideTextPort } from '../outside-text-switch.js';
import { everySourcePasses } from '../source-blocks.js';
import { setTrustedSourcesPort } from '../trusted-sources.js';
import type { ReadMarkSource } from '../mark-source.js';
import {
  outsideTextStopAt,
  setOutsideTextWrites,
} from '../../../permissions/outside-text-writes.js';
import { writeTurnMarkedRow } from '../../../../record/audit/turn-marked-rows.js';
import { resetSessionKeys } from '../../../../session/resolution/session-key-registry.js';
import { resetChosenTurns } from '../../full-autonomy.js';
import { AuditLog } from '../../../../record/audit/audit-log.js';
import { AccountIds } from '../../../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../../record/audit/audit-trail.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../agent-identity/__tests__/agent-home-fixture.js';

const WREN = '/agents/wren';
const STRAY = '/agents/stray';

const LINEAR_READ: ReadMarkSource = {
  kind: 'connector',
  connectionId: 'conn-team',
  toolkit: 'linear',
};
const WEB_READ: ReadMarkSource = { kind: 'web', tool: 'WebFetch', host: 'example.com' };

let stop: OutsideTextStop;
let db: Db;
let auditDb: Db;
let counter = 0;
const fresh = () => `switch-${(counter += 1)}`;

async function turn(sessionId: string, opts?: MessageOpts) {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
}

function markedRows() {
  return auditDb
    .select()
    .from(auditEvents)
    .all()
    .filter((row) => row.action === 'turn.marked')
    .map((row) => ({
      summary: row.summary,
      markSource: (
        JSON.parse(row.change!) as { field: string; after: Record<string, unknown> }[]
      )[0]!.after,
    }));
}

beforeEach(() => {
  stop = 'ask';
  setOutsideTextPort({ stopAt: (agentPath) => (agentPath === WREN ? stop : 'ask') });
  // As startup wires it: Off read from the same stop.
  setTrustedSourcesPort({
    appOf: () => undefined,
    unaskedWritesIn: () => false,
    list: () => [],
    ownerMadeAt: () => true,
    outsideTextOff: (agentPath) => outsideTextStopFor(agentPath) === 'off',
  });
  db = createTestDb();
  auditDb = createTestDb();
  setContinuationHoldDb(db);
  initAuditTrail({
    log: new AuditLog(auditDb),
    accounts: new AccountIds({ db: auditDb, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  setTurnMarkedSink(writeTurnMarkedRow);
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetChosenTurns();
  resetChainOrigins();
  registerTestHomes([WREN, STRAY]);
});
afterEach(() => {
  setOutsideTextPort(undefined);
  setTrustedSourcesPort(undefined);
  setOutsideTextWrites(undefined);
  setContinuationHoldDb(undefined);
  setTurnMarkedSink(undefined);
  resetAuditTrail();
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetChainOrigins();
  resetSessionKeys();
  clearTestHomes();
});

describe('outsideTextStopFor', () => {
  it('answers Ask with no port, no agent, or a port that throws', () => {
    stop = 'off';
    expect(outsideTextStopFor(WREN)).toBe('off');
    expect(outsideTextStopFor(undefined)).toBe('ask');
    setOutsideTextPort({
      stopAt: () => {
        throw new Error('unreadable');
      },
    });
    expect(outsideTextStopFor(WREN)).toBe('ask');
    setOutsideTextPort(undefined);
    expect(outsideTextStopFor(WREN)).toBe('ask');
  });
});

describe.each([
  ['a connected app', LINEAR_READ],
  ['the web', WEB_READ],
])('a read from %s (§10 item 2)', (_what, read) => {
  it('marks the turn at Ask, as before', async () => {
    const chat = fresh();
    await turn(chat, { cwd: WREN });
    markRunningTurnOutsider(chat, WREN, read);

    expect(marksOf(chat, WREN).outsider).toBe(true);
    expect(markedRows().map((row) => row.markSource.effect)).toEqual(['gates']);
    expect(markEventsOf(chat)).toHaveLength(1);
  });

  it('leaves the turn unmarked at Off, still writes the row, and keeps the read in the chat’s history', async () => {
    stop = 'off';
    const chat = fresh();
    await turn(chat, { cwd: WREN });
    markRunningTurnOutsider(chat, WREN, read);

    expect(marksOf(chat, WREN).outsider).not.toBe(true);
    const rows = markedRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.markSource).toMatchObject({ kind: read.kind, effect: 'off' });
    expect(rows[0]!.summary).toMatch(/Outside text is Don’t ask: nothing held\.$/);
    // Nothing a card or refusal links to: the read held nothing.
    expect(markEventsOf(chat)).toEqual([]);
    // The history keeps every source; the hold check decides (§8.2.1, option 1).
    expect(everSourcesOf(chat)).toContainEqual(read);
  });
});

describe('Record only', () => {
  it('holds nothing in the turn, but the read carries to what the chat sends', async () => {
    stop = 'record-only';
    const chat = fresh();
    await turn(chat, { cwd: WREN });
    markRunningTurnOutsider(chat, WREN, WEB_READ);

    expect(marksOf(chat, WREN).outsider).not.toBe(true);
    expect(markedRows()[0]!.markSource.effect).toBe('record-only');
    expect(markedRows()[0]!.summary).toMatch(/Outside text is Flag only: nothing held\.$/);
    expect(sendingChatHolds(chat, true)).toBe(true);
    expect(everSourcesOf(chat)).toContainEqual(WEB_READ);
    // At check time a Record only sender's source still blocks.
    expect(everySourcePasses([WEB_READ], WREN)).toBe(false);
  });
});

describe('the carried-hold check', () => {
  it('passes an agent’s sources while its switch is Off, and blocks them again at Ask', () => {
    stop = 'off';
    expect(everySourcePasses([WEB_READ], WREN)).toBe(true);
    stop = 'ask';
    expect(everySourcePasses([WEB_READ], WREN)).toBe(false);
    expect(everySourcePasses([WEB_READ], undefined)).toBe(false);
  });
});

describe('a turn a stranger started (§10 item 1)', () => {
  it.each(['ask', 'record-only', 'off'] as const)(
    'is marked from its start, and its reads mark it at %s',
    async (at) => {
      stop = at;
      const chat = fresh();
      await turn(chat, { cwd: WREN, permissionCeiling: 'runtime-default' });
      expect(marksOf(chat, WREN).outsider).toBe(true);
      markRunningTurnOutsider(chat, WREN, WEB_READ);

      expect(marksOf(chat, WREN).outsider).toBe(true);
      const effects = markedRows().map((row) => row.markSource.effect);
      expect(effects).not.toContain('off');
      expect(effects).not.toContain('record-only');
      expect(sendingChatHolds(chat, true)).toBe(true);
    }
  );
});

describe('a turn that reads with the switch, then without it', () => {
  it('is marked by the read made at Ask after one made at Off', async () => {
    stop = 'off';
    const chat = fresh();
    await turn(chat, { cwd: WREN });
    markRunningTurnOutsider(chat, WREN, LINEAR_READ);
    stop = 'ask';
    markRunningTurnOutsider(chat, WREN, WEB_READ);

    expect(marksOf(chat, WREN).outsider).toBe(true);
    expect(markedRows().map((row) => row.markSource.effect)).toEqual(['off', 'gates']);
  });
});

describe('an agent the owner didn’t make (§10 item 4)', () => {
  it('ignores everyone’s Off, through the live resolver', async () => {
    // Everyone is Off, and only Wren is in the owner-made record. A forged manifest is covered by
    // `outside-text-writes.test.ts`: the resolver never reads who a manifest says made it.
    setOutsideTextWrites({
      readEveryone: () => 'off',
      writeEveryone: () => undefined,
      agents: () => [
        { id: 'a-wren', name: 'wren', projectPath: WREN },
        { id: 'a-stray', name: 'stray', projectPath: STRAY },
      ],
      personSet: () => undefined,
      readStored: async () => undefined,
      writeAgent: async () => undefined,
      saveChoice: () => undefined,
      ownerMade: (agentId) => agentId === 'a-wren',
    });
    setOutsideTextPort({ stopAt: outsideTextStopAt });

    const own = fresh();
    await turn(own, { cwd: WREN });
    markRunningTurnOutsider(own, WREN, WEB_READ);
    expect(marksOf(own, WREN).outsider).not.toBe(true);

    const stray = fresh();
    await turn(stray, { cwd: STRAY });
    markRunningTurnOutsider(stray, STRAY, WEB_READ);
    expect(marksOf(stray, STRAY).outsider).toBe(true);
    expect(markedRows().map((row) => row.markSource.effect)).toEqual(['off', 'gates']);
  });
});

describe('what a turn sends on (Record only carries; Off does not)', () => {
  it('marks a room post a Record only turn wrote, without holding the turn itself', async () => {
    stop = 'record-only';
    const chat = fresh();
    await turn(chat, { cwd: WREN });
    markRunningTurnOutsider(chat, WREN, WEB_READ);

    // Nothing in the turn is held…
    expect(chatReadOutsideWords(chat, WREN)).toBe(false);
    // …but its post carries the words, so a room turn reading it is marked (`turn-ceiling.ts`).
    expect(chatCarriesOutsideWords(chat, WREN)).toBe(true);
    carryRoomPostWords('post-record-only', [chat], (id) => chatCarriesOutsideWords(id));
    expect(roomPostCarriesOutsideWords('post-record-only')).toBe(true);
  });

  it('carries nothing on a room post from an Off turn, by design', async () => {
    stop = 'off';
    const chat = fresh();
    await turn(chat, { cwd: WREN });
    markRunningTurnOutsider(chat, WREN, WEB_READ);

    expect(chatCarriesOutsideWords(chat, WREN)).toBe(false);
    carryRoomPostWords('post-off', [chat], (id) => chatCarriesOutsideWords(id));
    expect(roomPostCarriesOutsideWords('post-off')).toBe(false);
  });

  it('keeps carrying until the read record ends, as a mark does (DOR-3969)', async () => {
    stop = 'record-only';
    const chat = fresh();
    await turn(chat, { cwd: WREN });
    markRunningTurnOutsider(chat, WREN, WEB_READ);
    // Any later turn but the owner's own clean one re-reads the same words.
    await turn(chat, { cwd: WREN });
    expect(chatCarriesOutsideWords(chat, WREN)).toBe(true);
    endReadMark(chat);
    expect(chatCarriesOutsideWords(chat, WREN)).toBe(false);
  });
});

describe('a turn the switch let a read through is never clean (§7.3)', () => {
  it.each(['record-only', 'off'] as const)(
    'at %s: not clean for what an agent creates, by its chat or by the agent alone',
    async (at) => {
      stop = at;
      const chat = fresh();
      await turn(chat, { cwd: WREN });
      expect(turnIsClean({ sessionId: chat, agentPath: WREN })).toBe(true);
      markRunningTurnOutsider(chat, WREN, WEB_READ);

      // The gates follow the switch…
      expect(marksOf(chat, WREN).outsider).not.toBe(true);
      // …but an agent this turn creates is not owner-made, and a note it writes is stamped.
      expect(turnIsClean({ sessionId: chat, agentPath: WREN })).toBe(false);
      expect(turnIsClean({ agentPath: WREN })).toBe(false);

      endReadMark(chat);
      expect(turnIsClean({ sessionId: chat, agentPath: WREN })).toBe(true);
      expect(turnIsClean({ agentPath: WREN })).toBe(true);
    }
  );
});

describe('the gates the switch never lifts (D9)', () => {
  it.each(['record-only', 'off'] as const)(
    'at %s: a kept gate holds while one that follows the switch does not',
    async (at) => {
      stop = at;
      const chat = fresh();
      await turn(chat, { cwd: WREN });
      markRunningTurnOutsider(chat, WREN, WEB_READ);

      expect(turnReadOutsideWords(chat, WREN)).toBe(false);
      expect(keptGateHolds(chat, WREN)).toBe(true);
      expect(keptMarksOf(chat, WREN).outsider).toBe(true);
      // With no chat named, any of the agent's current turns counts.
      expect(keptGateHolds(undefined, WREN)).toBe(true);
    }
  );
});
