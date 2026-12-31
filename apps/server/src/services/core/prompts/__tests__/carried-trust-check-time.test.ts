/**
 * Trust is judged when a hold is checked, against the owner's list at that moment (spec
 * `fewer-asks` §8.2 part c, §8.2.1 option 1): a carried source the owner trusts stops blocking a
 * write back, a sender that read only trusted sources gives no hold, and removing a source makes
 * it block again. Driven end to end like `carried-sources-write-back.test.ts`: the sender's row as
 * `chat_send` stores it, the receiving turn through the level seam, and the gate.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { resolveCallPermission } from '../../capabilities/permission-enforcement.js';
import { resetChosenTurns } from '../../turn-power/full-autonomy.js';
import { resetLiveOutsiderTurns } from '../../turn-power/live-outsider-turns.js';
import { setTrustedSourcesPort } from '../../turn-power/mark-record/trusted-sources.js';
import {
  lastTurnLevelOf,
  markRunningTurnOutsider,
  recordTurnLevels,
} from '../../turn-power/turn-levels.js';
import { noteCarriedLaunch, resetCarriedSources } from '../../turn-power/carried-sources.js';
import {
  resetMarkRecord,
  setTurnMarkedSink,
  type TurnMarkedRow,
} from '../../turn-power/mark-record/mark-record.js';
import {
  carriedLaunchNoteFrom,
  parseCarriedHold,
  rowCarriedSources,
  rowsHoldOf,
  senderCeilingJson,
} from '../../../conversations/chat-messages/chat-message-ceiling.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../agent-identity/__tests__/agent-home-fixture.js';
import { setShouldAskActivity } from '../should-ask.js';
import { seatCarryOf } from '../../../rooms/handoff/seat-message-prompt.js';
import type { NewChatMessage } from '../../../conversations/chat-messages/chat-message-store.js';

const LEAD = { agentPath: '/agents/lead', displayName: 'Lead', createdAt: '2026-11-19T12:00:00Z' };
const WORKER = {
  agentPath: '/agents/worker',
  displayName: 'Worker',
  createdAt: '2026-11-19T12:00:00Z',
};
const C = 'connection-c';
const H_ID = 'ts_aaaaaaaa01';
const WRITE = { id: 'connectors.execute_write', tier: 'act', area: null } as const;
/** A shell read that reached the trusted host H alone. */
const H_READ = {
  kind: 'shell-network',
  tool: 'Bash',
  verb: 'git clone',
  host: 'docs.example.com',
  soleHost: true,
} as const;
const C_READ = { kind: 'connector', connectionId: C } as const;
/** H as a row stores it: what trust matches on, and nothing else. */
const H_READ_STORED = { kind: 'shell-network', host: 'docs.example.com', soleHost: true };
let counter = 0;
const fresh = (what: string) => `trust-${what}-${(counter += 1)}`;
const rows: TurnMarkedRow[] = [];

/** The owner's list, which a test edits as the owner would. */
let list: unknown[] = [];
/** The agents the owner made. */
let ownerMade = new Set<string>();

function trustH() {
  list = [{ kind: 'host', host: 'docs.example.com', id: H_ID, addedAt: '2026-12-21T12:00:00Z' }];
}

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
    fromAgentPath: LEAD.agentPath,
    ceilingJson: senderCeilingJson(
      { turnLevelOf: lastTurnLevelOf },
      { sessionId: sender, agentPath: LEAD.agentPath }
    ),
  };
}

/** Launch the receiving turn as the dispatcher does for a message carrying these rows. */
async function deliver(receiver: string, carriedRows: { ceilingJson: string }[]) {
  const messageId = fresh('msg');
  noteCarriedLaunch(messageId, receiver, rowsHoldOf(carriedRows), false, WORKER.agentPath);
  await turn(receiver, {
    messageId,
    cwd: WORKER.agentPath,
    turnStarter: 'agent-message',
    carriedMarks: { outsider: true },
  });
}

/** Whether the receiver's write back to C raises a card. */
async function writeAsks(receiver: string) {
  const answer = await resolveCallPermission({
    action: WRITE,
    identity: WORKER,
    sessionId: receiver,
    sameSource: {
      connectionId: C,
      toolkit: 'linear',
      classification: 'write',
      writesBackUnasked: true,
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

/** A row carrying a hold with these stored sources, as some build may have written it. */
function storedRow(sources: unknown[]) {
  return { ceilingJson: JSON.stringify([{ carriedOutsider: true, sources }]) };
}

function reset() {
  rows.length = 0;
  list = [];
  ownerMade = new Set([LEAD.agentPath, WORKER.agentPath]);
  resetLiveOutsiderTurns();
  resetCarriedSources();
  resetMarkRecord();
  resetChosenTurns();
}

beforeEach(() => {
  reset();
  registerTestHomes([LEAD.agentPath, WORKER.agentPath]);
  setTrustedSourcesPort({
    appOf: () => undefined,
    unaskedWritesIn: () => false,
    list: () => list,
    ownerMadeAt: (agent) => ownerMade.has(agent),
  });
  setTurnMarkedSink((row) => {
    rows.push(row);
    return `row-${rows.length}`;
  });
  setShouldAskActivity({ emit: async () => {} });
});
afterEach(() => {
  setTrustedSourcesPort(undefined);
  setTurnMarkedSink(undefined);
  setShouldAskActivity(undefined);
  reset();
  clearTestHomes();
});

describe('a carried source is judged against the list at check time', () => {
  it('skips the card while H is trusted, and shows it once the owner removes H', async () => {
    trustH();
    const sender = await senderThatRead(H_READ, C_READ);
    const worker = fresh('worker');
    await deliver(worker, [sentRow(sender)]);
    expect(await writeAsks(worker)).toBe(false);
    list = [];
    expect(await writeAsks(worker)).toBe(true);
  });

  it('still asks when the carried host is not on the list', async () => {
    trustH();
    const sender = await senderThatRead({ ...H_READ, host: 'other.example.com' }, C_READ);
    const worker = fresh('worker');
    await deliver(worker, [sentRow(sender)]);
    expect(await writeAsks(worker)).toBe(true);
  });

  it('never hides an untrusted host behind a trusted one of the same kind', async () => {
    trustH();
    const sender = await senderThatRead(H_READ, { ...H_READ, host: 'other.example.com' }, C_READ);
    const worker = fresh('worker');
    await deliver(worker, [sentRow(sender)]);
    expect(await writeAsks(worker)).toBe(true);
  });

  it('ignores the list for a receiver the owner did not make', async () => {
    trustH();
    const sender = await senderThatRead(H_READ, C_READ);
    ownerMade = new Set([LEAD.agentPath]);
    const worker = fresh('worker');
    await deliver(worker, [sentRow(sender)]);
    expect(await writeAsks(worker)).toBe(true);
  });

  it('holds on an old row that stored the kind alone', async () => {
    trustH();
    const worker = fresh('worker');
    await deliver(worker, [storedRow([{ kind: 'shell-network' }, C_READ])]);
    expect(await writeAsks(worker)).toBe(true);
  });

  it('holds on a stored source that does not parse', async () => {
    trustH();
    const malformed = [
      { ...H_READ, host: 'docs.example.com/../x' },
      { ...H_READ, soleHost: 'yes' },
      { ...H_READ, repo: 'not a repo' },
      { kind: 'file-place', place: 'temp', path: 'relative/path' },
      { ...H_READ, extra: 'field' },
    ];
    for (const bad of malformed) {
      const worker = fresh('worker');
      await deliver(worker, [storedRow([bad, C_READ])]);
      expect(await writeAsks(worker), JSON.stringify(bad)).toBe(true);
    }
  });

  it('lets the Off hook pass a source, and blocks by default', async () => {
    const sender = await senderThatRead(H_READ, C_READ);
    const worker = fresh('worker');
    await deliver(worker, [sentRow(sender)]);
    expect(await writeAsks(worker)).toBe(true);
    setTrustedSourcesPort({
      appOf: () => undefined,
      unaskedWritesIn: () => false,
      list: () => list,
      ownerMadeAt: (agent) => ownerMade.has(agent),
      outsideTextOff: (agentPath) => agentPath === WORKER.agentPath,
    });
    expect(await writeAsks(worker)).toBe(false);
  });

  it("names each carried source's trust on the carried row, by entry id", async () => {
    trustH();
    const sender = await senderThatRead(H_READ, C_READ);
    const worker = fresh('worker');
    await deliver(worker, [sentRow(sender)]);
    const carried = rows.find(
      (row) => row.sessionId === worker && row.markSource.kind === 'carried'
    );
    expect(carried?.markSource.sources).toEqual([
      'shell-network:docs.example.com',
      `connector:${C}`,
    ]);
    expect(carried?.markSource.trusted).toEqual([`shell-network:docs.example.com=${H_ID}`]);
    expect(JSON.stringify(carried)).not.toContain('git clone');
  });
});

describe('a sender that read only trusted sources', () => {
  it('gives no hold, and holds again once the owner removes the source', async () => {
    trustH();
    const sender = await senderThatRead(H_READ);
    expect(parseCarriedHold(sentRow(sender).ceilingJson)).toBe(false);
    list = [];
    expect(parseCarriedHold(sentRow(sender).ceilingJson)).toBe(true);
  });

  it('still holds when it also read an untrusted source', async () => {
    trustH();
    const sender = await senderThatRead(H_READ);
    markRunningTurnOutsider(sender, LEAD.agentPath, { ...H_READ, host: 'other.example.com' });
    expect(parseCarriedHold(sentRow(sender).ceilingJson)).toBe(true);
  });

  it('still holds for a sender whose set was not recorded', async () => {
    trustH();
    const sender = await senderThatRead(H_READ);
    resetLiveOutsiderTurns();
    markRunningTurnOutsider(sender, LEAD.agentPath, H_READ);
    expect(parseCarriedHold(sentRow(sender).ceilingJson)).toBe(true);
  });
});

describe('sources a trusted-only sender passes on', () => {
  /**
   * Launch the receiver as the dispatcher does: read the rows behind the message (`rowsHoldOf`),
   * note the launch, start the turn. The receiving chat belongs to `agent` by the server's record;
   * its turn stands in `cwd`. `launchId` says whether the turn starts with the id the note was
   * made for, none, or another one.
   */
  async function deliverThroughNote(
    receiver: string,
    sent: { ceilingJson: string; fromAgentPath?: string }[],
    agent = WORKER.agentPath,
    cwd = WORKER.agentPath,
    launchId: 'match' | 'none' | 'wrong' = 'match'
  ) {
    const messageId = fresh('msg');
    const carriedRows = sent.map((row) => ({ ...row, toSessionId: receiver }));
    const note = carriedLaunchNoteFrom((chat) => (chat === receiver ? agent : undefined));
    const read = rowsHoldOf(carriedRows);
    note(messageId, receiver, read, false);
    const started = launchId === 'match' ? messageId : launchId === 'wrong' ? fresh('msg') : null;
    await turn(receiver, {
      ...(started === null ? {} : { messageId: started }),
      cwd,
      turnStarter: 'agent-message',
      ...(read === false ? {} : { carriedMarks: { outsider: true } }),
    });
  }

  /** The row the receiver's own `chat_send` stores now. */
  function workerRow(worker: string) {
    return senderCeilingJson(
      { turnLevelOf: lastTurnLevelOf },
      { sessionId: worker, agentPath: WORKER.agentPath }
    );
  }

  it('reach the receiver, so removing H makes the receiver hold too', async () => {
    trustH();
    const sender = await senderThatRead(H_READ);
    const worker = fresh('worker');
    await deliverThroughNote(worker, [sentRow(sender)]);
    expect(parseCarriedHold(workerRow(worker))).toBe(false);
    list = [];
    expect(parseCarriedHold(workerRow(worker))).toBe(true);
  });

  it('hold for a receiver the owner did not make', async () => {
    trustH();
    const sender = await senderThatRead(H_READ);
    ownerMade = new Set([LEAD.agentPath]);
    const worker = fresh('worker');
    await deliverThroughNote(worker, [sentRow(sender)]);
    expect(parseCarriedHold(workerRow(worker))).toBe(true);
  });

  it('hold at launch when the owner removed a source after the message was sent', async () => {
    trustH();
    const row = sentRow(await senderThatRead(H_READ));
    expect(parseCarriedHold(row.ceilingJson)).toBe(false);
    list = [];
    expect(rowsHoldOf([row])).toEqual({ sources: [H_READ_STORED] });
    const worker = fresh('worker');
    await deliverThroughNote(worker, [row]);
    expect(lastTurnLevelOf(worker)?.outsider).toBe(true);
  });

  it('hold on a room seat, which cannot take them into its history', () => {
    trustH();
    return senderThatRead(H_READ).then((sender) => {
      const row = { ...sentRow(sender), fromSessionId: sender } as unknown as NewChatMessage;
      expect(seatCarryOf(row).outsider).toBe(true);
    });
  });

  // §7.3 (the lead's M1): the no-hold verdict must pass for the receiving agent too.
  it('mark the turn of a receiver the owner did not make', async () => {
    trustH();
    const row = sentRow(await senderThatRead(H_READ));
    expect(parseCarriedHold(row.ceilingJson)).toBe(false);
    ownerMade = new Set([LEAD.agentPath]);
    const worker = fresh('worker');
    await deliverThroughNote(worker, [row]);
    expect(lastTurnLevelOf(worker)?.outsider).toBe(true);
  });

  it('leave the turn of an owner-made receiver clean', async () => {
    trustH();
    const row = sentRow(await senderThatRead(H_READ));
    const worker = fresh('worker');
    await deliverThroughNote(worker, [row]);
    expect(lastTurnLevelOf(worker)?.outsider).not.toBe(true);
  });

  it("judge the receiver by its chat's agent, never the folder its turn stands in", async () => {
    trustH();
    const row = sentRow(await senderThatRead(H_READ));
    const worker = fresh('worker');
    await deliverThroughNote(worker, [row], '/agents/stranger', WORKER.agentPath);
    expect(lastTurnLevelOf(worker)?.outsider).toBe(true);
  });

  // The lead's and Security's M2: the sources reach the receiver whatever id its turn starts with.
  it('reach the receiver even when its turn starts with no id or another one', async () => {
    for (const launchId of ['none', 'wrong'] as const) {
      trustH();
      const row = sentRow(await senderThatRead(H_READ));
      const worker = fresh('worker');
      await deliverThroughNote(worker, [row], WORKER.agentPath, WORKER.agentPath, launchId);
      expect(lastTurnLevelOf(worker)?.outsider, launchId).not.toBe(true);
      expect(parseCarriedHold(workerRow(worker)), launchId).toBe(false);
      list = [];
      expect(parseCarriedHold(workerRow(worker)), launchId).toBe(true);
    }
  });

  it('hold a receiver H is not trusted for, and card its write back, when the note misses', async () => {
    trustH();
    const row = sentRow(await senderThatRead(H_READ));
    ownerMade = new Set([LEAD.agentPath]);
    const worker = fresh('worker');
    await deliverThroughNote(worker, [row], WORKER.agentPath, WORKER.agentPath, 'none');
    expect(lastTurnLevelOf(worker)?.outsider).toBe(true);
    expect(await writeAsks(worker)).toBe(true);
  });

  it('pass on to a reader of the message, or an unknown source when they do not read back', async () => {
    trustH();
    const row = sentRow(await senderThatRead(H_READ));
    expect(rowCarriedSources(row.ceilingJson)).toEqual([H_READ_STORED]);
    const broken = JSON.stringify([{ carriedTrusted: true, sources: [{ kind: 'secret' }] }]);
    expect(rowCarriedSources(broken)).toEqual([{ kind: 'unknown' }]);
  });

  it('pass on an unknown source when the stored set does not read back', async () => {
    trustH();
    const worker = fresh('worker');
    await deliverThroughNote(worker, [
      { ceilingJson: JSON.stringify([{ carriedTrusted: true, sources: [{ kind: 'secret' }] }]) },
    ]);
    expect(parseCarriedHold(workerRow(worker))).toBe(true);
  });
});
