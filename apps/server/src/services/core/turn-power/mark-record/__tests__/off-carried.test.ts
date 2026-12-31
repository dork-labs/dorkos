/**
 * The "Outside text" switch on carried sources (spec `fewer-asks` §7.1, §8.2, D9): startup answers
 * `TrustedSourcesPort.outsideTextOff` from the agent's stop, so the one carried-hold check
 * (`source-blocks.ts`) passes a receiver's carried source while its switch is Off and holds it
 * again at Ask. A source that passed only because the receiver is Off still counts for the
 * checks the switch never lifts: the receiver's outside send asks.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { OutsideTextStop } from '@dorkos/shared/permissions';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import {
  initPermissionGate,
  resetPermissionGate,
  resolveCallPermission,
} from '../../../capabilities/permission-enforcement.js';
import { setShouldAskActivity } from '../../../prompts/should-ask.js';
import { resetChosenTurns } from '../../full-autonomy.js';
import { resetLiveOutsiderTurns } from '../../live-outsider-turns.js';
import { resetChainOrigins } from '../../turn-start-marks.js';
import { resetCarriedSources } from '../../carried-sources.js';
import {
  lastTurnLevelOf,
  markRunningTurnOutsider,
  marksOf,
  recordTurnLevels,
} from '../../turn-levels.js';
import { resetMarkRecord } from '../mark-record.js';
import { outsideTextStopFor, setOutsideTextPort } from '../outside-text-switch.js';
import { setTrustedSourcesPort } from '../trusted-sources.js';
import type { ReadMarkSource } from '../mark-source.js';
import {
  carriedLaunchNoteFrom,
  rowsHoldOf,
  senderCeilingJson,
} from '../../../../conversations/chat-messages/chat-message-ceiling.js';
import { resetSessionKeys } from '../../../../session/resolution/session-key-registry.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../agent-identity/__tests__/agent-home-fixture.js';

const LEAD = { agentPath: '/agents/lead', displayName: 'Lead', createdAt: '2026-12-22T12:00:00Z' };
const WORKER = {
  agentPath: '/agents/worker',
  displayName: 'Worker',
  createdAt: '2026-12-22T12:00:00Z',
};
const WEB_READ: ReadMarkSource = { kind: 'web', tool: 'WebFetch', host: 'example.com' };
const SEND = { id: 'connectors.execute_write', tier: 'act', area: null } as const;

const stops = new Map<string, OutsideTextStop>();
let counter = 0;
const fresh = (what: string) => `off-carried-${what}-${(counter += 1)}`;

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

/** A Lead chat whose one turn read a web page. */
async function leadThatReadAPage(): Promise<string> {
  const sender = fresh('lead');
  await turn(sender, { cwd: LEAD.agentPath });
  markRunningTurnOutsider(sender, LEAD.agentPath, WEB_READ);
  return sender;
}

/** Deliver Lead's message to a Worker chat, as the dispatcher launches it. */
async function deliver(sender: string): Promise<string> {
  const worker = fresh('worker');
  const rows = [rowTo(worker, sender)];
  const messageId = fresh('msg');
  // The launch note wires how a receiving chat's agent is read, before the rows are.
  const note = carriedLaunchNoteFrom((chat) => (chat === worker ? WORKER.agentPath : undefined));
  const read = rowsHoldOf(rows);
  note(messageId, worker, read, false);
  await turn(worker, {
    messageId,
    cwd: WORKER.agentPath,
    turnStarter: 'agent-message',
    ...(read === false ? {} : { carriedMarks: { outsider: true } }),
  });
  return worker;
}

/** The row Lead's `chat_send` stores now, to a Worker chat. */
function rowTo(worker: string, sender: string) {
  return {
    fromAgentPath: LEAD.agentPath,
    toSessionId: worker,
    ceilingJson: senderCeilingJson(
      { turnLevelOf: lastTurnLevelOf },
      { sessionId: sender, agentPath: LEAD.agentPath }
    ),
  };
}

beforeEach(() => {
  stops.clear();
  setOutsideTextPort({ stopAt: (agentPath) => stops.get(agentPath) ?? 'ask' });
  // As startup wires it: the stop already applies §7.3.
  setTrustedSourcesPort({
    appOf: () => undefined,
    unaskedWritesIn: () => false,
    list: () => [],
    ownerMadeAt: () => true,
    outsideTextOff: (agentPath) => outsideTextStopFor(agentPath) === 'off',
  });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  setShouldAskActivity({ emit: async () => {} });
  registerTestHomes([LEAD.agentPath, WORKER.agentPath]);
});
afterEach(() => {
  setOutsideTextPort(undefined);
  setTrustedSourcesPort(undefined);
  setShouldAskActivity(undefined);
  resetPermissionGate();
  resetLiveOutsiderTurns();
  resetCarriedSources();
  resetMarkRecord();
  resetChosenTurns();
  resetChainOrigins();
  resetSessionKeys();
  clearTestHomes();
});

describe('a receiver whose switch is Off', () => {
  it('passes a carried source, and holds it again once its switch is back at Ask', async () => {
    stops.set(LEAD.agentPath, 'off');
    const sender = await leadThatReadAPage();
    const worker = fresh('worker');
    carriedLaunchNoteFrom((chat) => (chat === worker ? WORKER.agentPath : undefined));
    stops.set(WORKER.agentPath, 'off');
    expect(rowsHoldOf([rowTo(worker, sender)])).toBe(false);
    stops.set(WORKER.agentPath, 'ask');
    expect(rowsHoldOf([rowTo(worker, sender)])).not.toBe(false);
  });

  it('still asks before an outside send, when both agents are Off and the page is untrusted', async () => {
    stops.set(LEAD.agentPath, 'off');
    stops.set(WORKER.agentPath, 'off');
    const worker = await deliver(await leadThatReadAPage());
    // The page passed only because Worker is Off: its turn is unmarked, and still not clean.
    expect(marksOf(worker, WORKER.agentPath).outsider).not.toBe(true);
    const send = await resolveCallPermission({
      action: SEND,
      identity: WORKER,
      sessionId: worker,
      outward: true,
    });
    expect(send).toMatchObject({ area: 'connections', state: 'ask' });
  });
});
