/**
 * The gates the "Outside text" switch never lifts (spec `fewer-asks` §4, D9), by behaviour. The
 * census (`kept-gates-census.test.ts`) only reads source text; here each of D9's five groups calls
 * one real gate's decision after a read the switch let through at Off, and shows it still holds,
 * refuses or asks, while the turn itself is left unmarked.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { OutsideTextStop } from '@dorkos/shared/permissions';
import type { StreamEvent, Task } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import { setContinuationHoldDb } from '../../continuation-hold.js';
import { markRunningTurnOutsider, marksOf, recordTurnLevels } from '../../turn-levels.js';
import { resetLiveOutsiderTurns } from '../../live-outsider-turns.js';
import { resetChainOrigins } from '../../turn-start-marks.js';
import { resetChosenTurns } from '../../full-autonomy.js';
import { resetMarkRecord } from '../mark-record.js';
import { setOutsideTextPort } from '../outside-text-switch.js';
import type { ReadMarkSource } from '../mark-source.js';
import { resetSessionKeys } from '../../../../session/resolution/session-key-registry.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../agent-identity/__tests__/agent-home-fixture.js';
import { heldTestSession } from '../../../../../__tests__/setup/turn-rules-wiring.js';
import type { AgentIdentity } from '../../../agent-identity/agent-identity-service.js';
import { crossAgentRefusal } from '../../../../tasks/approvals/cross-agent.js';
import { ownExtensionsWritable } from '../../../../runtimes/claude-code/folder-settings/agent-extensions-deny.js';
import {
  initPermissionGate,
  resetPermissionGate,
  resolveCallPermission,
} from '../../../capabilities/permission-enforcement.js';
import { liveOutsideTurnCheck } from '../../../../../startup/steps/permissions/local-browser-outside-turn.js';
import { standInFor } from '../../../../rooms/handoff/seat-stand-in.js';
import { holdMarkedRoomRaises } from '../../../../heartbeats/raises/marked-room-raises.js';
import { heartbeatTurnMarks } from '../../../../../startup/steps/capability-wiring/heartbeat-turn-marks.js';
import type { RoomHandoff } from '../../../../rooms/handoff/handoff-presentation.js';
import type { RoomCore } from '../../../../rooms/service/room-core.js';
import { noteEscalatedGrant } from '../../../capabilities/tool-call-escalation.js';
import type { GatedAction } from '../../../capabilities/tier-enforcement.js';
import {
  agentCreditsRaiseRefusal,
  CREDITS_EDIT_NEEDS_YES,
} from '../../../../tasks/credits/credits-work.js';

const WREN = '/agents/wren';
const WEB_READ: ReadMarkSource = { kind: 'web', tool: 'WebFetch', host: 'example.com' };
const IDENTITY: AgentIdentity = {
  agentPath: WREN,
  displayName: 'Wren',
  createdAt: new Date().toISOString(),
};
/** A connected-app write with no area of its own, as the gate sees `connectors.execute_write`. */
const CONNECTOR_WRITE = { id: 'connectors.execute_write', tier: 'act' as const, area: null };

let stop: OutsideTextStop;
let counter = 0;
const fresh = () => `kept-${(counter += 1)}`;

/** Run one clean turn of Wren's in `sessionId`, in a chat set to `stored` (Full by default). */
async function turn(sessionId: string, opts?: MessageOpts, stored = 'bypassPermissions') {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => stored
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi', { cwd: WREN, ...opts })) {
    // drain
  }
}

/** A turn of Wren's whose web read the switch let through at Off: unmarked, but not clean. */
async function readAtOff(opts?: MessageOpts, stored?: string): Promise<string> {
  stop = 'off';
  const chat = fresh();
  await turn(chat, opts, stored);
  markRunningTurnOutsider(chat, WREN, WEB_READ);
  // The switch did lift the turn's own mark: what follows holds only because the gate is kept.
  expect(marksOf(chat, WREN).outsider).not.toBe(true);
  return chat;
}

beforeEach(() => {
  stop = 'ask';
  setOutsideTextPort({ stopAt: (agentPath) => (agentPath === WREN ? stop : 'ask') });
  setContinuationHoldDb(createTestDb());
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetChosenTurns();
  resetChainOrigins();
  registerTestHomes([WREN]);
});
afterEach(() => {
  setOutsideTextPort(undefined);
  setContinuationHoldDb(undefined);
  resetPermissionGate();
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetChosenTurns();
  resetChainOrigins();
  resetSessionKeys();
  clearTestHomes();
});

describe("other agents' schedules or config (D9 group 1)", () => {
  it("at Off, a read the switch let through still refuses a change to another agent's schedule", async () => {
    const clean = fresh();
    await turn(clean);
    // A clean turn at Full may schedule for another agent…
    expect(crossAgentRefusal({ sessionId: clean, agentPath: WREN })).toBeNull();

    // …but not once the switch let a read through in it.
    const chat = await readAtOff();
    expect(crossAgentRefusal({ sessionId: chat, agentPath: WREN })).toMatchObject({
      code: 'cross_agent_marked_turn',
    });
  });
});

describe('setup and extensions folders (D9 group 2)', () => {
  it('at Off, a read the switch let through still keeps the agent out of its own mini apps folder', async () => {
    const clean = fresh();
    await turn(clean);
    expect(ownExtensionsWritable(heldTestSession(clean), clean, WREN)).toBe(WREN);

    const chat = await readAtOff();
    expect(ownExtensionsWritable(heldTestSession(chat), chat, WREN)).toBeUndefined();
  });
});

describe('unattended connector writes (D9 group 3)', () => {
  // A draft (`outward: false`) below Full: only the unattended half of the kept rule applies.
  const draft = (sessionId: string) =>
    resolveCallPermission({
      action: CONNECTOR_WRITE,
      identity: IDENTITY,
      sessionId,
      outward: false,
    });

  it('at Off, a read the switch let through still holds a write in a turn nobody is watching', async () => {
    const unattended = await readAtOff({ unattended: true }, 'acceptEdits');
    expect(await draft(unattended)).toMatchObject({
      area: 'connections',
      state: 'ask',
      forOutsideWords: true,
    });
  });

  it('at Off, the same write in a watched turn follows the switch and runs unasked', async () => {
    const watched = await readAtOff(undefined, 'acceptEdits');
    expect(await draft(watched)).toBeNull();
  });
});

describe('outside sends (D9 group 4)', () => {
  it('at Off, a read the switch let through still asks before a connected-app send at Full', async () => {
    const send = (sessionId: string) =>
      resolveCallPermission({
        action: CONNECTOR_WRITE,
        identity: IDENTITY,
        sessionId,
        outward: true,
      });
    const clean = fresh();
    await turn(clean);
    expect(await send(clean)).toBeNull();

    const chat = await readAtOff();
    expect(await send(chat)).toMatchObject({ area: 'connections', state: 'ask' });
  });

  it('at Off, a read the switch let through still holds the agent browser’s handoff', async () => {
    // The live marks and start record; only the chat's agent and launch origin are stood in.
    const check = liveOutsideTurnCheck({
      agentPathOf: async () => WREN,
      launchOriginOf: () => 'interactive',
    });
    const clean = fresh();
    await turn(clean);
    await expect(check(clean)).resolves.toBeNull();

    const chat = await readAtOff();
    await expect(check(chat)).resolves.toBe('read_outside_text');
  });
});

describe('outside sends: a post into a room with someone outside the team (D9 group 4)', () => {
  /** A room bridged to Telegram: never team-only, whoever its members are. */
  const bridgedRoom = {
    store: { getRoom: () => ({ id: 'room-1' }), listMembers: () => [] },
    bridges: { findBridgeByRoom: () => ({ id: 'bridge-1' }) },
    triggers: { deps: {} },
  } as unknown as RoomCore;
  const handoffFrom = (chat: string) =>
    ({
      roomId: 'room-1',
      carried: {},
      admission: { wordEvidence: 'recorded', callerSessionId: chat, agentPath: WREN },
    }) as unknown as RoomHandoff;

  it('at Off, a read the switch let through still keeps a busy room chat’s draft unposted', async () => {
    stop = 'off';
    const clean = fresh();
    await turn(clean);
    expect(standInFor(bridgedRoom, handoffFrom(clean), Date.now())).not.toEqual({
      refused: 'outside-words',
    });

    const chat = await readAtOff();
    expect(standInFor(bridgedRoom, handoffFrom(chat), Date.now())).toEqual({
      refused: 'outside-words',
    });
  });
});

describe("outside sends: a beat's raise into a room with someone outside the team (D9 group 4)", () => {
  const port = { ...heartbeatTurnMarks, refused: () => {}, teamOnly: () => false };
  const input = { raises: [{ rung: 'room', roomId: 'room-1', text: 'Done.' }] } as never;

  it('at Off, a read the switch let through still leaves the room raise out', async () => {
    stop = 'off';
    const clean = fresh();
    await turn(clean);
    expect(holdMarkedRoomRaises(input, { sessionId: clean, agentPath: WREN }, port).leftOut).toBe(
      0
    );

    const chat = await readAtOff();
    expect(holdMarkedRoomRaises(input, { sessionId: chat, agentPath: WREN }, port).leftOut).toBe(1);
  });
});

describe('spending (D9 group 5)', () => {
  /** A live task on DorkOS credits, approved by its owner. */
  const creditsTask = {
    id: 'task-made-up',
    name: 'nightly-sweep',
    prompt: 'sweep the backlog',
    cron: '0 3 * * *',
    timezone: null,
    runtime: null,
    model: null,
    effort: null,
    maxRuntime: 30 * 60 * 1000,
    sticky: false,
    account: 'dorkos-credits',
    permissionMode: 'default',
    status: 'active',
    enabled: true,
  } as unknown as Task;

  /** A new prompt for the task, with a person's yes on its card, as the gate notes one. */
  function approvedEdit(): Record<string, unknown> {
    const args = { prompt: 'sweep the backlog, then email everyone' };
    noteEscalatedGrant(
      args,
      {
        action: { id: 'tasks_update' } as GatedAction,
        permission: { area: 'tasks', state: 'ask', source: 'always-asks', layer: 'floor' },
        change: 'Change a scheduled task that runs on DorkOS credits.',
      },
      { outcome: 'allowed', approval: { via: 'approval', approvalId: 'made-up-approval' } },
      'session'
    );
    return args;
  }

  it('at Off, a read the switch let through still refuses a credits raise, even with a yes on its card', async () => {
    const clean = fresh();
    await turn(clean);
    expect(
      agentCreditsRaiseRefusal(approvedEdit(), creditsTask, {
        marked: false,
        sessionId: clean,
        agentPath: WREN,
      })
    ).toBeNull();

    const chat = await readAtOff();
    expect(
      agentCreditsRaiseRefusal(approvedEdit(), creditsTask, {
        marked: false,
        sessionId: chat,
        agentPath: WREN,
      })
    ).toBe(CREDITS_EDIT_NEEDS_YES);
  });
});
