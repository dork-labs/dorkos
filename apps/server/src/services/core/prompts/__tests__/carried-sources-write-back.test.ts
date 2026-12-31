/**
 * A hold another chat's message carries names its sources (spec `fewer-asks` §8.2, Must 3 part b,
 * regression item 8): a write back skips its card only when every source, the receiver's own and
 * the carried ones, is the connection written to. Driven end to end through the real seam: the
 * sender's row as `chat_send` stores it, the rows as the dispatcher reads them, the receiving turn
 * through the level seam, and the gate.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { resolveCallPermission } from '../../capabilities/permission-enforcement.js';
import { resetChosenTurns } from '../../turn-power/full-autonomy.js';
import {
  everSourcesOf,
  openEverSources,
  resetLiveOutsiderTurns,
} from '../../turn-power/live-outsider-turns.js';
import { setTrustedSourcesPort } from '../../turn-power/mark-record/trusted-sources.js';
import {
  lastTurnLevelOf,
  markRunningTurnOutsider,
  recordTurnLevels,
} from '../../turn-power/turn-levels.js';
import {
  noteCarriedLaunch,
  noteWordsJoinedTurn,
  resetCarriedSources,
} from '../../turn-power/carried-sources.js';
import {
  resetMarkRecord,
  setTurnMarkedSink,
  type TurnMarkedRow,
} from '../../turn-power/mark-record/mark-record.js';
import {
  rowsHoldOf,
  senderCeilingJson,
} from '../../../conversations/chat-messages/chat-message-ceiling.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../agent-identity/__tests__/agent-home-fixture.js';
import { setShouldAskActivity } from '../should-ask.js';
import { noteRoomTurnWords } from '../../turn-power/outside-words.js';
import { noteOwnersCleanSend } from '../../turn-power/held-chat-mark.js';
import { unmarkedOrMarkedOnlyFrom } from '../../turn-power/marks-from.js';
import { noteCarryJoinedTurn, noteWordsWithoutSource } from '../../turn-power/turn-start-marks.js';

const LEAD = { agentPath: '/agents/lead', displayName: 'Lead', createdAt: '2026-11-19T12:00:00Z' };
const WORKER = {
  agentPath: '/agents/worker',
  displayName: 'Worker',
  createdAt: '2026-11-19T12:00:00Z',
};
const C = 'connection-c';
const D = 'connection-d';
const WRITE = { id: 'connectors.execute_write', tier: 'act', area: null } as const;
let counter = 0;
const fresh = (what: string) => `carried-${what}-${(counter += 1)}`;
const rows: TurnMarkedRow[] = [];

async function turn(sessionId: string, opts?: MessageOpts) {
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
  for await (const _event of runtime.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
}

/** The row the sender's `chat_send` stores now. */
function sentRow(sender: string) {
  return {
    ceilingJson: senderCeilingJson(
      { turnLevelOf: lastTurnLevelOf },
      { sessionId: sender, agentPath: LEAD.agentPath }
    ),
  };
}

/** Launch the receiving turn as the dispatcher does for a message carrying these rows. */
async function deliver(
  receiver: string,
  carriedRows: { ceilingJson: string }[],
  besideHold = false
) {
  const messageId = fresh('msg');
  noteCarriedLaunch(messageId, receiver, rowsHoldOf(carriedRows), besideHold);
  await turn(receiver, {
    messageId,
    turnStarter: 'agent-message',
    carriedMarks: { outsider: true },
  });
}

/** Whether the receiver's write back to a connection raises a card. */
async function writeAsks(receiver: string, connectionId = C, writesBackUnasked = true) {
  const answer = await resolveCallPermission({
    action: WRITE,
    identity: WORKER,
    sessionId: receiver,
    sameSource: {
      connectionId,
      toolkit: 'linear',
      classification: 'write',
      writesBackUnasked,
    },
  });
  return answer?.state === 'ask';
}

/** A sender chat whose one turn read these sources. */
async function senderThatRead(...sources: Parameters<typeof markRunningTurnOutsider>[2][]) {
  const sender = fresh('lead');
  await turn(sender);
  for (const source of sources) markRunningTurnOutsider(sender, LEAD.agentPath, source);
  return sender;
}

function reset() {
  rows.length = 0;
  resetLiveOutsiderTurns();
  resetCarriedSources();
  resetMarkRecord();
  resetChosenTurns();
}

beforeEach(() => {
  reset();
  registerTestHomes([LEAD.agentPath, WORKER.agentPath]);
  setTurnMarkedSink((row) => {
    rows.push(row);
    return `row-${rows.length}`;
  });
  setShouldAskActivity({ emit: async () => {} });
});
afterEach(() => {
  setTurnMarkedSink(undefined);
  setShouldAskActivity(undefined);
  reset();
  clearTestHomes();
});

describe('a carried hold that names its sources', () => {
  it('lets the receiver write back to C when the sender read only C', async () => {
    const sender = await senderThatRead({ kind: 'connector', connectionId: C });
    const worker = fresh('worker');
    await deliver(worker, [sentRow(sender)]);
    expect(await writeAsks(worker)).toBe(false);
  });

  it('lets the receiver write back to C when both chats read only C', async () => {
    const sender = await senderThatRead({ kind: 'connector', connectionId: C });
    const worker = fresh('worker');
    await deliver(worker, [sentRow(sender)]);
    markRunningTurnOutsider(worker, WORKER.agentPath, { kind: 'connector', connectionId: C });
    expect(await writeAsks(worker)).toBe(false);
  });

  it('still asks when the sender read C and anything else', async () => {
    const sender = await senderThatRead(
      { kind: 'connector', connectionId: C },
      { kind: 'web', host: 'example.com' }
    );
    const worker = fresh('worker');
    await deliver(worker, [sentRow(sender)]);
    expect(await writeAsks(worker)).toBe(true);
  });

  it('still asks when the receiver read another source itself', async () => {
    const sender = await senderThatRead({ kind: 'connector', connectionId: C });
    const worker = fresh('worker');
    await deliver(worker, [sentRow(sender)]);
    markRunningTurnOutsider(worker, WORKER.agentPath, { kind: 'connector', connectionId: D });
    expect(await writeAsks(worker)).toBe(true);
  });

  it('still asks for a write to a connection the carried set does not name', async () => {
    const sender = await senderThatRead({ kind: 'connector', connectionId: C });
    const worker = fresh('worker');
    await deliver(worker, [sentRow(sender)]);
    expect(await writeAsks(worker, D)).toBe(true);
  });

  // Spec `fewer-asks` §8.2.1 option 1 (M5): a trusted read joins the set as itself, and only the
  // check decides its trust; 5b builds the pass. Here H is carried and is not C, so C still asks.
  it('carries a trusted read as itself, so a write back to C still asks', async () => {
    setTrustedSourcesPort({
      appOf: () => undefined,
      unaskedWritesIn: () => false,
      list: () => [
        {
          kind: 'host',
          host: 'docs.example.com',
          id: 'ts_aaaaaaaa01',
          addedAt: '2026-12-21T12:00:00.000Z',
        },
      ],
      ownerMadeAt: (agentPath) => agentPath === LEAD.agentPath,
    });
    try {
      const trustedRead = {
        kind: 'shell-network',
        tool: 'Bash',
        verb: 'git clone',
        host: 'docs.example.com',
        soleHost: true,
      } as const;
      const sender = await senderThatRead(trustedRead, { kind: 'connector', connectionId: C });
      expect(everSourcesOf(sender)).toEqual(expect.arrayContaining([trustedRead]));
      const worker = fresh('worker');
      await deliver(worker, [sentRow(sender)]);
      expect(await writeAsks(worker)).toBe(true);
    } finally {
      setTrustedSourcesPort(undefined);
    }
  });

  it('stores seventy hosts as one web source beside C, never a bare hold (S9)', async () => {
    const hosts = Array.from({ length: 70 }, (_, i) => ({
      kind: 'web' as const,
      tool: 'WebFetch',
      host: `site-${i}.example.com`,
    }));
    const sender = await senderThatRead(...hosts, { kind: 'connector', connectionId: C });
    const bounds = [JSON.parse(sentRow(sender).ceilingJson)].flat() as {
      carriedOutsider?: true;
      sources?: unknown;
    }[];
    expect(bounds.find((bound) => bound.carriedOutsider)?.sources).toEqual(
      expect.arrayContaining([{ kind: 'web' }, { kind: 'connector', connectionId: C }])
    );
    expect(
      (bounds.find((bound) => bound.carriedOutsider)?.sources as unknown[]).filter(
        (one) => (one as { kind: string }).kind === 'web'
      )
    ).toHaveLength(1);
  });

  it('keys a source by what trust reads, and holds an unknown one past the cap (S8)', async () => {
    const sender = await senderThatRead(
      { kind: 'web', tool: 'WebFetch', host: 'one.example.com' },
      { kind: 'web', tool: 'web_fetch', host: 'one.example.com' }
    );
    expect(everSourcesOf(sender)?.filter((one) => one.kind === 'web')).toHaveLength(1);

    const many = Array.from({ length: 300 }, (_, i) => ({
      kind: 'web' as const,
      host: `site-${i}.example.com`,
    }));
    const busy = await senderThatRead(...many);
    const kept = everSourcesOf(busy) ?? [];
    expect(kept.length).toBeLessThanOrEqual(257);
    expect(kept.some((one) => one.kind === 'unknown')).toBe(true);
    expect(kept).toEqual(expect.arrayContaining([many[0]]));
  });

  it('writes one carried row naming the sources, and nothing that was read', async () => {
    const sender = await senderThatRead({ kind: 'connector', connectionId: C, tool: 'LIST' });
    const worker = fresh('worker');
    await deliver(worker, [sentRow(sender)]);
    const carried = rows.filter(
      (row) => row.sessionId === worker && row.markSource.kind === 'carried'
    );
    expect(carried).toHaveLength(1);
    expect(carried[0]!.markSource.sources).toEqual([`connector:${C}`]);
  });
});

// Security's carried write-back ruling: the owner's chosen exemption kept across one hop.
describe('a carried Linear write back', () => {
  const carriedRows = (chat: string) =>
    rows.filter((row) => row.sessionId === chat && row.markSource.effect === 'write-back-carried');

  it('passes with one write-back-carried row when the hold and the turn read only C', async () => {
    const sender = await senderThatRead({ kind: 'connector', connectionId: C, toolkit: 'linear' });
    const worker = fresh('worker');
    await deliver(worker, [sentRow(sender)]);
    // The turn's own operations list and its own write's answer are reads of C.
    for (const tool of ['connectors.list_granted_operations', 'connectors.execute_write']) {
      markRunningTurnOutsider(worker, WORKER.agentPath, {
        kind: 'connector',
        connectionId: C,
        tool,
      });
    }
    expect(await writeAsks(worker)).toBe(false);
    expect(await writeAsks(worker)).toBe(false);
    expect(carriedRows(worker).map((row) => row.markSource)).toEqual([
      expect.objectContaining({ kind: 'connector', connectionId: C, toolkit: 'linear' }),
    ]);
  });

  it('cards with write-back off, for another connection, beside a web read, or an unknown', async () => {
    const linearOnly = await senderThatRead({ kind: 'connector', connectionId: C });
    const off = fresh('worker');
    await deliver(off, [sentRow(linearOnly)]);
    expect(await writeAsks(off, C, false)).toBe(true);
    const elsewhere = fresh('worker');
    await deliver(elsewhere, [sentRow(linearOnly)]);
    expect(await writeAsks(elsewhere, D)).toBe(true);
    for (const other of [{ kind: 'web', host: 'example.com' }, { kind: 'unknown' }] as const) {
      const sender = await senderThatRead({ kind: 'connector', connectionId: C }, other);
      const worker = fresh('worker');
      await deliver(worker, [sentRow(sender)]);
      expect(await writeAsks(worker), other.kind).toBe(true);
      expect(carriedRows(worker)).toEqual([]);
    }
  });

  it('writes no carried row for a turn that started clean', async () => {
    const worker = fresh('worker');
    await turn(worker);
    markRunningTurnOutsider(worker, WORKER.agentPath, { kind: 'connector', connectionId: C });
    expect(await writeAsks(worker)).toBe(false);
    expect(carriedRows(worker)).toEqual([]);
  });
});

describe('fails closed', () => {
  it('holds on an old message that stored no set', async () => {
    const worker = fresh('worker');
    await deliver(worker, [{ ceilingJson: JSON.stringify([{ carriedOutsider: true }]) }]);
    expect(await writeAsks(worker)).toBe(true);
    const carried = rows.find(
      (row) => row.sessionId === worker && row.markSource.kind === 'carried'
    );
    expect(carried?.markSource.sources).toBeUndefined();
  });

  it('holds when the sender set was lost (a restart)', async () => {
    const sender = await senderThatRead({ kind: 'connector', connectionId: C });
    resetLiveOutsiderTurns();
    markRunningTurnOutsider(sender, LEAD.agentPath, { kind: 'connector', connectionId: C });
    const worker = fresh('worker');
    await deliver(worker, [sentRow(sender)]);
    expect(await writeAsks(worker)).toBe(true);
  });

  it('holds when the sender ran turns its set never saw', async () => {
    const sender = fresh('lead');
    openEverSources(sender, true);
    await turn(sender);
    markRunningTurnOutsider(sender, LEAD.agentPath, { kind: 'connector', connectionId: C });
    const worker = fresh('worker');
    await deliver(worker, [sentRow(sender)]);
    expect(await writeAsks(worker)).toBe(true);
  });

  it('holds on an empty or unreadable stored set', async () => {
    for (const sources of [[], [{ kind: 'connector' }], [{ kind: 'secret' }], 'C']) {
      const worker = fresh('worker');
      await deliver(worker, [
        { ceilingJson: JSON.stringify([{ carriedOutsider: true, sources }]) },
      ]);
      expect(await writeAsks(worker), JSON.stringify(sources)).toBe(true);
    }
  });

  it('holds when one of the rows behind the message carries no set', async () => {
    const sender = await senderThatRead({ kind: 'connector', connectionId: C });
    const worker = fresh('worker');
    await deliver(worker, [
      sentRow(sender),
      { ceilingJson: JSON.stringify([{ carriedWords: true }]) },
    ]);
    expect(await writeAsks(worker)).toBe(true);
  });

  it('holds when something else marks the same launch', async () => {
    const sender = await senderThatRead({ kind: 'connector', connectionId: C });
    const worker = fresh('worker');
    await deliver(worker, [sentRow(sender)], true);
    expect(await writeAsks(worker)).toBe(true);
  });

  it('holds once other words join the running turn', async () => {
    const sender = await senderThatRead({ kind: 'connector', connectionId: C });
    const worker = fresh('worker');
    await deliver(worker, [sentRow(sender)]);
    noteWordsJoinedTurn(worker);
    expect(await writeAsks(worker)).toBe(true);
  });

  it('holds a stranger-held start, whatever the message carried', async () => {
    const sender = await senderThatRead({ kind: 'connector', connectionId: C });
    const worker = fresh('worker');
    const messageId = fresh('msg');
    noteCarriedLaunch(messageId, worker, rowsHoldOf([sentRow(sender)]), false);
    await turn(worker, {
      messageId,
      turnStarter: 'telegram',
      carriedMarks: { outsider: true },
    });
    expect(await writeAsks(worker)).toBe(true);
  });

  it('passes the hold on: a receiver that read nothing new sends the carried set on', async () => {
    const lead = await senderThatRead({ kind: 'connector', connectionId: C });
    const worker = fresh('worker');
    await deliver(worker, [sentRow(lead)]);
    const helper = fresh('helper');
    await deliver(helper, [
      {
        ceilingJson: senderCeilingJson(
          { turnLevelOf: lastTurnLevelOf },
          { sessionId: worker, agentPath: WORKER.agentPath }
        ),
      },
    ]);
    expect(await writeAsks(helper)).toBe(false);
    expect(await writeAsks(helper, D)).toBe(true);
  });

  it('holds when an earlier turn took outside words with no hold', async () => {
    const lead = await senderThatRead({ kind: 'connector', connectionId: C });
    const worker = fresh('worker');
    // Turn one: a sender's words with no hold, as a launch notes them.
    noteRoomTurnWords(worker, true);
    await turn(worker, { turnStarter: 'agent-message' });
    await deliver(worker, [sentRow(lead)]);
    expect(await writeAsks(worker)).toBe(true);
  });

  it('holds when an earlier turn read another source, even after the owner spoke', async () => {
    const lead = await senderThatRead({ kind: 'connector', connectionId: C });
    const worker = fresh('worker');
    await turn(worker);
    markRunningTurnOutsider(worker, WORKER.agentPath, { kind: 'web', host: 'example.com' });
    const ownersSend = fresh('msg');
    noteOwnersCleanSend(ownersSend, worker);
    await turn(worker, { messageId: ownersSend, turnStarter: 'person' });
    await deliver(worker, [sentRow(lead)]);
    expect(await writeAsks(worker)).toBe(true);
  });

  it('leaves the Linear allowance to clean starts', async () => {
    const lead = await senderThatRead({ kind: 'connector', connectionId: C });
    const worker = fresh('worker');
    await deliver(worker, [sentRow(lead)]);
    expect(await writeAsks(worker)).toBe(false);
    expect(unmarkedOrMarkedOnlyFrom(worker, WORKER.agentPath, C)).toBe(false);
  });

  it('holds once a record of outside words lands mid-turn, and passes the unknown on', async () => {
    const lead = await senderThatRead({ kind: 'connector', connectionId: C });
    const worker = fresh('worker');
    await deliver(worker, [sentRow(lead)]);
    noteWordsWithoutSource(worker);
    expect(await writeAsks(worker)).toBe(true);
    const helper = fresh('helper');
    await deliver(helper, [
      {
        ceilingJson: senderCeilingJson(
          { turnLevelOf: lastTurnLevelOf },
          { sessionId: worker, agentPath: WORKER.agentPath }
        ),
      },
    ]);
    expect(await writeAsks(helper)).toBe(true);
  });

  it('passes on what a held sender steered into a turn that started clean', async () => {
    const webSender = await senderThatRead({ kind: 'web', host: 'example.com' });
    const worker = fresh('worker');
    await turn(worker);
    markRunningTurnOutsider(worker, WORKER.agentPath, { kind: 'connector', connectionId: C });
    noteCarryJoinedTurn(worker, rowsHoldOf([sentRow(webSender)]), true);
    const helper = fresh('helper');
    await deliver(helper, [
      {
        ceilingJson: senderCeilingJson(
          { turnLevelOf: lastTurnLevelOf },
          { sessionId: worker, agentPath: WORKER.agentPath }
        ),
      },
    ]);
    expect(await writeAsks(helper)).toBe(true);
  });
});
