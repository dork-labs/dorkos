/**
 * A Linear write back in a turn that read only that Linear account, at each "Outside text" stop
 * (specs `fewer-asks` §7.1, DOR-4794), through the real permission gate. That write runs without a
 * card at every stop. The stop itself never vouches for a source: anything but that account, or a
 * source the owner trusts, still asks, and so does a read another of the agent's chats holds.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { OutsideTextStop } from '@dorkos/shared/permissions';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../agent-identity/__tests__/agent-home-fixture.js';
import { resolveCallPermission } from '../../capabilities/permission-enforcement.js';
import { resetChosenTurns } from '../../turn-power/full-autonomy.js';
import {
  resetLiveOutsiderTurns,
  type ReadMarkSource,
} from '../../turn-power/live-outsider-turns.js';
import { setOutsideTextPort } from '../../turn-power/mark-record/outside-text-switch.js';
import {
  noteSwitchRead,
  setSwitchReadDrafts,
  setSwitchReadsDb,
} from '../../turn-power/mark-record/switch-reads.js';
import { setTrustedSourcesPort } from '../../turn-power/mark-record/trusted-sources.js';
import { markRunningTurnOutsider, recordTurnLevels } from '../../turn-power/turn-levels.js';
import { resetChainOrigins } from '../../turn-power/turn-start-marks.js';
import { setShouldAskActivity } from '../should-ask.js';

const WREN = { agentPath: '/agents/wren', displayName: 'Wren', createdAt: '2026-11-19T12:00:00Z' };
const C = 'connection-tracker';
const LINEAR: ReadMarkSource = { kind: 'connector', connectionId: C };
const OTHER_LINEAR: ReadMarkSource = { kind: 'connector', connectionId: 'connection-tracker-2' };
const PAGE: ReadMarkSource = {
  kind: 'web',
  tool: 'WebFetch',
  host: 'docs.example.com',
  soleHost: true,
};
const TRUST_PAGE = {
  kind: 'host',
  host: 'docs.example.com',
  id: 'ts_aaaaaaaa01',
  addedAt: '2026-12-21T12:00:00Z',
};

let stop: OutsideTextStop;
let trusted: unknown[];
let lines: string[];
let named: unknown[];
let db: Db;
let counter = 0;

/** Run one clean turn in a chat, below Full, through the real turn recorder. */
async function cleanTurn(chat = `same-source-stop-${(counter += 1)}`): Promise<string> {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'acceptEdits'
  );
  for await (const _event of runtime.sendMessage(chat, 'hi', { cwd: WREN.agentPath })) {
    // drain
  }
  return chat;
}

/** A chat whose one clean turn read these sources. */
async function chatThatRead(...sources: ReadMarkSource[]): Promise<string> {
  const chat = await cleanTurn();
  for (const source of sources) markRunningTurnOutsider(chat, WREN.agentPath, source);
  return chat;
}

/** What the gate says to a write to C from `chat`: `null` runs unasked. */
function writeToC(chat: string, principalChat?: string) {
  return resolveCallPermission({
    action: { id: 'connectors.execute_write', tier: 'act', area: null },
    identity: WREN,
    sessionId: chat,
    ...(principalChat
      ? { principalTurn: { sessionId: principalChat, agentPath: WREN.agentPath } }
      : {}),
    sameSource: {
      connectionId: C,
      toolkit: 'linear',
      classification: 'write',
      writesBackUnasked: true,
    },
  });
}

const ASKS = { state: 'ask', forOutsideWords: true };

/** What a restart forgets: everything in memory. The saved rows stay. */
function restart(): void {
  resetLiveOutsiderTurns();
  resetChainOrigins();
  setSwitchReadsDb(db);
}

beforeEach(() => {
  trusted = [];
  lines = [];
  named = [];
  db = createTestDb();
  restart();
  resetChosenTurns();
  registerTestHomes([WREN.agentPath]);
  setOutsideTextPort({ stopAt: () => stop });
  setTrustedSourcesPort({
    appOf: () => undefined,
    unaskedWritesIn: () => false,
    list: () => trusted,
    ownerMadeAt: () => true,
    outsideTextOff: () => stop === 'off',
  });
  setShouldAskActivity({
    emit: async (event) => {
      lines.push(event.eventType);
      named.push(event.metadata?.sources);
    },
  });
});
afterEach(() => {
  setOutsideTextPort(undefined);
  setTrustedSourcesPort(undefined);
  setShouldAskActivity(undefined);
  setSwitchReadDrafts(undefined);
  setSwitchReadsDb(undefined);
  resetLiveOutsiderTurns();
  resetChainOrigins();
  resetChosenTurns();
  clearTestHomes();
});

describe.each<OutsideTextStop>(['ask', 'record-only', 'off'])('Outside text at %s', (at) => {
  beforeEach(() => {
    stop = at;
  });

  it('runs a write to the one account the turn read without a card, with one line', async () => {
    expect(await writeToC(await chatThatRead(LINEAR))).toBeNull();
    expect(lines).toHaveLength(1);
  });

  // The control: the gate isn't simply always shut.
  it('runs a write in a turn that read nothing', async () => {
    expect(await writeToC(await cleanTurn())).toBeNull();
  });

  it('asks when the turn also read a second Linear account', async () => {
    expect(await writeToC(await chatThatRead(LINEAR, OTHER_LINEAR))).toMatchObject(ASKS);
  });
});

it('asks in a marked turn posting a draft a let-through chat handed it', async () => {
  stop = 'ask';
  const chat = await chatThatRead(LINEAR);
  expect(await writeToC(chat)).toBeNull();
  setSwitchReadDrafts((sessionId) => sessionId === chat);
  expect(await writeToC(chat)).toMatchObject(ASKS);
});

describe.each<OutsideTextStop>(['record-only', 'off'])('a let-through read at %s', (at) => {
  beforeEach(() => {
    stop = at;
  });

  it('asks when the turn also read a web page', async () => {
    expect(await writeToC(await chatThatRead(LINEAR, PAGE))).toMatchObject(ASKS);
    expect(lines).toEqual([]);
  });

  it('asks when an earlier turn of the chat read a web page', async () => {
    const chat = await chatThatRead(PAGE);
    await cleanTurn(chat);
    markRunningTurnOutsider(chat, WREN.agentPath, LINEAR);
    expect(await writeToC(chat)).toMatchObject(ASKS);
  });

  it('passes a source the owner trusts, and asks again once the owner removes it', async () => {
    // Read before the owner trusted it, so the switch let it through, not the list.
    const chat = await chatThatRead(LINEAR, PAGE);
    trusted = [TRUST_PAGE];
    expect(await writeToC(chat)).toBeNull();
    // The line names the page too, since the app wasn't all the chat read.
    expect(named).toEqual([[`connector:${C}`, 'web:docs.example.com']]);
    trusted = [];
    expect(await writeToC(chat)).toMatchObject(ASKS);
  });

  it('asks after a restart, which forgets what the chat read', async () => {
    const chat = await chatThatRead(LINEAR);
    restart();
    expect(await writeToC(chat)).toMatchObject(ASKS);
  });

  it('asks when another of the agent’s chats holds a let-through read', async () => {
    await chatThatRead(LINEAR);
    expect(await writeToC(await chatThatRead(LINEAR))).toMatchObject(ASKS);
  });

  it('asks when a saved row names no agent', async () => {
    noteSwitchRead('no-agent-chat', undefined, 'off');
    expect(await writeToC(await chatThatRead(LINEAR))).toMatchObject(ASKS);
  });

  it('asks when the saved rows cannot be read', async () => {
    const chat = await chatThatRead(LINEAR);
    db.$client.exec('DROP TABLE session_switch_reads');
    expect(await writeToC(chat)).toMatchObject(ASKS);
  });

  it('asks in a room chat posting a draft a let-through chat handed it', async () => {
    const chat = await chatThatRead(LINEAR);
    setSwitchReadDrafts((sessionId) => sessionId === chat);
    expect(await writeToC(chat)).toMatchObject(ASKS);
  });

  it('asks when the call names a second turn that does not pass by itself', async () => {
    const chat = await chatThatRead(LINEAR);
    expect(await writeToC(chat, await cleanTurn())).toMatchObject(ASKS);
  });

  it('asks when a marked turn also holds a let-through web page', async () => {
    const chat = await chatThatRead(PAGE);
    stop = 'ask';
    markRunningTurnOutsider(chat, WREN.agentPath, LINEAR);
    expect(await writeToC(chat)).toMatchObject(ASKS);
  });
});
