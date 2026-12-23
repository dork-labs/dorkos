/**
 * What the "Outside text" switch let through is never forgotten early (spec `fewer-asks` §7.1,
 * D9): a restart keeps it, so the checks the switch never lifts still hold and a Record only
 * chat's posts still carry; nothing drops an entry to make room; and the switch lets a read
 * through only in a turn whose start this process can place as not a stranger's.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { OutsideTextStop } from '@dorkos/shared/permissions';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import { setContinuationHoldDb } from '../../continuation-hold.js';
import { markRunningTurnOutsider, marksOf, recordTurnLevels } from '../../turn-levels.js';
import { endReadMark, resetLiveOutsiderTurns } from '../../live-outsider-turns.js';
import { chatCarriesOutsideWords, turnLetOutsideTextThrough } from '../../chat-outside-words.js';
import { keptGateHolds } from '../../outsider-turn.js';
import { resetChainOrigins } from '../../turn-start-marks.js';
import { resetMarkRecord } from '../mark-record.js';
import { setOutsideTextPort } from '../outside-text-switch.js';
import { noteSwitchRead, recordOnlyReadInTurn, setSwitchReadsDb } from '../switch-reads.js';
import type { ReadMarkSource } from '../mark-source.js';
import { resetSessionKeys } from '../../../../session/resolution/session-key-registry.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../agent-identity/__tests__/agent-home-fixture.js';

const WREN = '/agents/wren';
const WEB_READ: ReadMarkSource = { kind: 'web', tool: 'WebFetch', host: 'example.com' };

let stop: OutsideTextStop;
let db: Db;
let counter = 0;
const fresh = () => `switch-reads-${(counter += 1)}`;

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
  for await (const _event of runtime.sendMessage(sessionId, 'hi', { cwd: WREN, ...opts })) {
    // drain
  }
}

/** What a restart forgets: everything in memory. The database stays. */
function restart(): void {
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetChainOrigins();
  setSwitchReadsDb(db);
}

beforeEach(() => {
  stop = 'ask';
  setOutsideTextPort({ stopAt: (agentPath) => (agentPath === WREN ? stop : 'ask') });
  db = createTestDb();
  setContinuationHoldDb(db);
  setSwitchReadsDb(db);
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetChainOrigins();
  registerTestHomes([WREN]);
});
afterEach(() => {
  setOutsideTextPort(undefined);
  setContinuationHoldDb(undefined);
  setSwitchReadsDb(undefined);
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetChainOrigins();
  resetSessionKeys();
  clearTestHomes();
});

describe('a restart', () => {
  it('keeps the kept checks holding for a chat that read outside text at Off', async () => {
    stop = 'off';
    const chat = fresh();
    await turn(chat);
    markRunningTurnOutsider(chat, WREN, WEB_READ);
    expect(marksOf(chat, WREN).outsider).not.toBe(true);
    expect(keptGateHolds(chat, WREN)).toBe(true);

    restart();
    expect(keptGateHolds(chat, WREN)).toBe(true);
    expect(turnLetOutsideTextThrough(chat, WREN)).toBe(true);
    // A caller that names no chat reads every one of the agent's.
    expect(keptGateHolds(undefined, WREN)).toBe(true);
    // Off still carries nothing.
    expect(chatCarriesOutsideWords(chat, WREN)).toBe(false);
  });

  it('keeps a Record only chat’s posts carrying its words', async () => {
    stop = 'record-only';
    const chat = fresh();
    await turn(chat);
    markRunningTurnOutsider(chat, WREN, WEB_READ);
    restart();
    expect(chatCarriesOutsideWords(chat, WREN)).toBe(true);
    expect(keptGateHolds(chat, WREN)).toBe(true);
  });

  it('keeps Record only when an Off read follows a restart in the same read record', async () => {
    const chat = fresh();
    noteSwitchRead(chat, WREN, 'record-only');
    restart();
    noteSwitchRead(chat, WREN, 'off');
    restart();
    expect(recordOnlyReadInTurn(chat)).toBe(true);
  });

  it('notes Record only when an Off read finds a saved row it cannot read', () => {
    const chat = fresh();
    restart();
    db.$client.exec('ALTER TABLE session_switch_reads RENAME TO session_switch_reads_gone');
    noteSwitchRead(chat, WREN, 'off');
    expect(recordOnlyReadInTurn(chat)).toBe(true);
    db.$client.exec('ALTER TABLE session_switch_reads_gone RENAME TO session_switch_reads');
  });

  it('forgets it once the read record ends, and stays clean after a restart', async () => {
    stop = 'off';
    const chat = fresh();
    await turn(chat);
    markRunningTurnOutsider(chat, WREN, WEB_READ);
    // The owner's own clean turn ends the read record.
    endReadMark(chat);
    expect(turnLetOutsideTextThrough(chat, WREN)).toBe(false);
    restart();
    expect(turnLetOutsideTextThrough(chat, WREN)).toBe(false);
    expect(keptGateHolds(chat, WREN)).toBe(false);
  });

  it('counts a saved record it cannot read', async () => {
    stop = 'off';
    const chat = fresh();
    await turn(chat);
    restart();
    db.$client.exec('DROP TABLE session_switch_reads');
    expect(turnLetOutsideTextThrough(chat, WREN)).toBe(true);
    expect(recordOnlyReadInTurn(chat)).toBe(true);
  });
});

describe('a turn whose start this process can’t place', () => {
  it('marks at Off when nothing recorded how the turn started', () => {
    stop = 'off';
    const chat = fresh();
    markRunningTurnOutsider(chat, WREN, WEB_READ);
    expect(marksOf(chat, WREN).outsider).toBe(true);
  });

  it('marks at Off after a restart, before its next turn starts', async () => {
    stop = 'off';
    const chat = fresh();
    await turn(chat);
    restart();
    markRunningTurnOutsider(chat, WREN, WEB_READ);
    expect(marksOf(chat, WREN).outsider).toBe(true);
  });

  it.each<[string, MessageOpts]>([
    ['a continuation', { continuationHold: true }],
    ['a bridged message', { turnStarter: 'telegram' }],
    ['a webhook', { turnStarter: 'webhook' }],
    ['a message from outside', { turnStarter: 'outside-message' }],
    [
      'staged words from another chat',
      {
        additionalContext: [
          { kind: 'staged_context', scope: 'per-turn', data: { text: 'from elsewhere' } },
        ],
      },
    ],
  ])('marks at Off in %s', async (_name, opts) => {
    stop = 'off';
    const chat = fresh();
    await turn(chat, opts);
    markRunningTurnOutsider(chat, WREN, WEB_READ);
    expect(marksOf(chat, WREN).outsider).toBe(true);
  });

  it('lets a read through at Off in a plain start (a schedule, another chat’s message)', async () => {
    stop = 'off';
    const chat = fresh();
    await turn(chat);
    markRunningTurnOutsider(chat, WREN, WEB_READ);
    expect(marksOf(chat, WREN).outsider).not.toBe(true);
  });
});

describe('nothing is dropped to make room', () => {
  it('keeps the first Record only chat after ten thousand more', () => {
    setSwitchReadsDb(undefined);
    for (let i = 0; i <= 10_001; i += 1) noteSwitchRead(`crowd-${i}`, WREN, 'record-only');
    expect(recordOnlyReadInTurn('crowd-0')).toBe(true);
    expect(turnLetOutsideTextThrough('crowd-0', WREN)).toBe(true);
  });
});
