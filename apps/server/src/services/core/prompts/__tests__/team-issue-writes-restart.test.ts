/**
 * The acceptance case for tracker writes with no card: the owner types in a team-only room, the
 * agent's room chat is older than the last restart, and the turn has read a code host, the web and
 * another chat. Driven through the real level seam and the permission gate. A restart here is what
 * a restart does: every in-memory record goes.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { TrustedSource } from '@dorkos/shared/permissions';
import type { ChainOrigin } from '@dorkos/shared/turn-start-carries';
import type { StreamEvent } from '@dorkos/shared/types';
import { createTestDb } from '@dorkos/test-utils/db';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import {
  connectedAppFacts,
  unaskedWriteStore,
} from '../../../connectors/access/team-writes/unasked-writes-store.js';
import { resolveCallPermission } from '../../capabilities/permission-enforcement.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../agent-identity/__tests__/agent-home-fixture.js';
import { setChainOriginDb } from '../../turn-power/chain-origin/origin-records.js';
import { resetCarriedSources } from '../../turn-power/carried-sources.js';
import { resetChosenTurns } from '../../turn-power/full-autonomy.js';
import { resetHeldChatMarks } from '../../turn-power/held-chat-mark.js';
import { resetLiveOutsiderTurns } from '../../turn-power/live-outsider-turns.js';
import { resetMarkRecord } from '../../turn-power/mark-record/mark-record.js';
import {
  isTrustedSource,
  setTrustedSourcesPort,
  trustEndedIds,
} from '../../turn-power/mark-record/trusted-sources.js';
import { markRunningTurnOutsider, recordTurnLevels } from '../../turn-power/turn-levels.js';
import {
  chainOriginOf,
  noteRoomChainOrigin,
  resetChainOrigins,
} from '../../turn-power/turn-start-marks.js';
import { setUnaskedWriteStore } from '../team-write-records.js';

const WREN = { agentPath: '/agents/wren', displayName: 'Wren', createdAt: '2026-12-04T12:00:00Z' };
const TRACKER = 'connection-tracker';

let counter = 0;
const fresh = (what: string) => `restart-${what}-${(counter += 1)}`;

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

/** One room turn on a seat chat, as the room runner hands it over. */
async function roomTurn(chat: string, origin: ChainOrigin, firstTurn = false) {
  const turnId = fresh('turn');
  noteRoomChainOrigin(turnId, origin);
  const opts = { roomTurn: { roomId: 'room-1', authorId: 'owner', turnId, firstTurn } };
  for await (const _event of runtime.sendMessage(chat, 'hi', opts as unknown as MessageOpts)) {
    // drain
  }
}

/** Forget everything a restart forgets. */
function restart() {
  resetChainOrigins();
  resetHeldChatMarks();
  resetLiveOutsiderTurns();
  resetCarriedSources();
  resetMarkRecord();
  resetChosenTurns();
}

/** The mix the turn read before it wrote. */
function readTheMix(chat: string) {
  for (const source of [
    { kind: 'shell-network', tool: 'Bash', verb: 'gh', host: 'github.com', soleHost: true },
    { kind: 'web', tool: 'WebFetch', host: 'example.com' },
    { kind: 'unknown' },
  ] as const) {
    markRunningTurnOutsider(chat, WREN.agentPath, source);
  }
}

/** Whether a new tracker issue raises a card, once the owner confirmed the account. */
async function writeAsks(chat: string) {
  const answer = await resolveCallPermission({
    action: { id: 'connectors.execute_write', tier: 'act', area: null },
    identity: WREN,
    sessionId: chat,
    sameSource: {
      connectionId: TRACKER,
      toolkit: 'linear',
      classification: 'write',
      writesBackUnasked: true,
    },
    allowance: {
      toolkit: 'linear',
      slug: 'LINEAR_CREATE_LINEAR_ISSUE',
      classification: 'write',
      allowedTeams: undefined,
      touchedTeams: undefined,
      writesLastHour: 0,
      connectionId: TRACKER,
      agentId: 'agent-wren',
      sessionId: chat,
      digest: `digest-${chat}`,
    },
    teamWrite: {
      toolkit: 'linear',
      slug: 'LINEAR_CREATE_LINEAR_ISSUE',
      classification: 'write',
      argumentNames: ['team_id', 'title'],
      confirmed: true,
      synced: false,
      connectionId: TRACKER,
      agentId: 'agent-wren',
      sessionId: chat,
      digest: `digest-${chat}`,
    },
  });
  return answer?.state === 'ask';
}

/** The owner trusts the tracker, which never keeps a write asking, and one folder. */
const ADDED = { addedAt: '2026-12-04T12:00:00Z' };
const TRUSTED: TrustedSource[] = [
  { id: 'ts_aaaaaaaa01', kind: 'connection', connectionId: TRACKER, ...ADDED },
  { id: 'ts_aaaaaaaa02', kind: 'host', host: 'linear.app', ...ADDED },
  { id: 'ts_aaaaaaaa03', kind: 'local-path', path: '/projects/acme', ...ADDED },
];

beforeEach(() => {
  const db = createTestDb();
  setChainOriginDb(db);
  setUnaskedWriteStore(unaskedWriteStore(db));
  setTrustedSourcesPort({
    list: () => TRUSTED,
    ownerMadeAt: () => true,
    ...connectedAppFacts(db),
    appOf: () => 'linear',
  });
  restart();
  registerTestHomes([WREN.agentPath]);
});
afterEach(() => {
  restart();
  setChainOriginDb(undefined);
  setUnaskedWriteStore(undefined);
  setTrustedSourcesPort(undefined);
  clearTestHomes();
});

describe('a tracker write from a room chat older than the last restart', () => {
  it('raises no card when the owner asked and every turn before was the team’s', async () => {
    const chat = fresh('seat');
    await roomTurn(chat, 'team', true);
    restart();
    await roomTurn(chat, 'team');
    readTheMix(chat);
    expect(chainOriginOf(chat)).toBe('team');
    expect(await writeAsks(chat)).toBe(false);
  });

  it('asks when no record of the chat’s earlier turns exists', async () => {
    const chat = fresh('seat');
    await roomTurn(chat, 'team');
    readTheMix(chat);
    expect(await writeAsks(chat)).toBe(true);
  });

  it('asks when a stranger’s turn ran in the chat before the restart', async () => {
    const chat = fresh('seat');
    await roomTurn(chat, 'stranger', true);
    restart();
    await roomTurn(chat, 'team');
    readTheMix(chat);
    expect(await writeAsks(chat)).toBe(true);
  });
});

describe('an owner who trusts the tracker', () => {
  const reads = [
    { kind: 'connector', connectionId: TRACKER },
    { kind: 'connector', connectionId: 'connection-tracker-2' },
    { kind: 'web', tool: 'WebFetch', host: 'linear.app', soleHost: true },
  ] as const;
  const trusted = () => reads.map((read) => isTrustedSource(read, WREN));

  it('still gets no card, and the first write ends that trust before it is sent', async () => {
    const chat = fresh('seat');
    await roomTurn(chat, 'team', true);
    readTheMix(chat);
    // The second account was never on the list.
    expect(trusted()).toEqual([true, false, true]);
    expect(trustEndedIds(TRUSTED)).toEqual([]);
    expect(await writeAsks(chat)).toBe(false);
    expect(trusted()).toEqual([false, false, false]);
    // The owner's list says so under both of the tracker's entries, never under the folder.
    expect(trustEndedIds(TRUSTED)).toEqual(['ts_aaaaaaaa01', 'ts_aaaaaaaa02']);
  });

  it('keeps that trust while a write only asks', async () => {
    const chat = fresh('seat');
    await roomTurn(chat, 'stranger', true);
    readTheMix(chat);
    expect(await writeAsks(chat)).toBe(true);
    expect(trusted()).toEqual([true, false, true]);
  });
});
