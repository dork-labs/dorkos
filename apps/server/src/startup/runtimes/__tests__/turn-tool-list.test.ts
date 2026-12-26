/**
 * The DorkOS tools a turn is shown come from its rules object, wired as boot wires it (C23b part 3,
 * Security's ruling C): the space computes the list as the turn starts, a turn with no list is shown
 * no tool, and a mark that lands while it runs adds the tools that hold it now.
 *
 * @vitest-environment node
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { AgentPermissions } from '@dorkos/shared/permissions';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  holdTestTurnRules,
  testRunOpts,
  throughTestSeam,
} from '../../../__tests__/setup/turn-rules-wiring.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../services/core/capabilities/index.js';
import { permissionActions } from '../../../services/core/permissions/index.js';
import { composeCapabilityRegistryForDocs } from '../../../services/core/self-description/dorkos-registry.js';
import { resetRunningTurnMarks } from '../../../services/core/turn-power/running-turn-marks.js';
import { markRunningTurnOutsider } from '../../../services/core/turn-power/turn-levels.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
import {
  turnShownTools,
  type ShownTools,
} from '../../../services/runtimes/shared/policy/turn-tools-held.js';
import {
  resetTurnRules,
  turnRulesOf,
} from '../../../services/session/turn-port/turn-rules/holder.js';
import { registerRoomWriteHolds } from '../../steps/capability-wiring/room-write-holds.js';

const WREN = '/agents/wren';
const ACTIONS = permissionActions(composeCapabilityRegistryForDocs());
/** Every gated tool an agent can be listed. */
const GATED = ACTIONS.flatMap((action) => (action.toolName ? [action.toolName] : []));

let permissions: AgentPermissions | undefined;
let configReads: () => void;

beforeEach(() => {
  permissions = undefined;
  configReads = () => {};
  registerTestHomes([WREN]);
  registerRoomWriteHolds();
  initPermissionGate({
    readConfig: () => ({ preset: 'full', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => permissions,
    listActions: () => {
      configReads();
      return ACTIONS;
    },
  });
});
afterEach(() => {
  resetPermissionGate();
  resetTurnRules();
  resetRunningTurnMarks();
  clearTestHomes();
});

/** Send one turn through the seam; what its runtime is shown as it starts. */
async function shownAtStart(): Promise<ShownTools> {
  let shown: ShownTools | undefined;
  const bare = {
    type: 'claude-code',
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
    async *sendMessage(id: string, _text: string, opts?: MessageOpts): AsyncGenerator<StreamEvent> {
      shown = turnShownTools({ ids: [id], runId: opts!.runId });
      yield { type: 'done', data: {} } as StreamEvent;
    },
  } as unknown as AgentRuntime;
  for await (const _event of throughTestSeam(bare).sendMessage(randomUUID(), 'hi', { cwd: WREN })) {
    // drain
  }
  return shown!;
}

describe('the tools a turn is shown', () => {
  it('leave out what its agent’s Blocked areas hide, and say so once', async () => {
    permissions = { areas: { rooms: 'blocked' } };
    const shown = await shownAtStart();
    expect(shown.hidden.has('merge_to_room_main')).toBe(true);
    expect(shown.hidden.has('tasks_create')).toBe(false);
    expect(shown.blockedAreas).toEqual(['rooms']);
    expect(shown.blockedNote).toContain('Rooms is blocked for you.');
  });

  it('are all of them when the list is computed and hides nothing', async () => {
    const shown = await shownAtStart();
    expect(GATED.length).toBeGreaterThan(20);
    expect(GATED.filter((name) => shown.hidden.has(name))).toEqual([]);
    expect(shown.blockedAreas).toEqual([]);
  });

  it('are none of them when the list could not be computed', async () => {
    let asked = 0;
    configReads = () => {
      asked += 1;
      if (asked === 1) throw new Error('disk I/O error');
    };
    const shown = await shownAtStart();
    expect(GATED.filter((name) => !shown.hidden.has(name))).toEqual([]);
    expect(shown.blockedAreas).toContain('rooms');
  });

  it('are none of them for a turn that holds no object, or one built with no list', () => {
    const chat = randomUUID();
    const runId = testRunOpts().runId!;
    const turn = { ids: [chat], runId };
    expect(GATED.filter((name) => !turnShownTools(turn).hidden.has(name))).toEqual([]);
    holdTestTurnRules({ sessionId: chat, runId, tools: undefined });
    expect(turnRulesOf(chat, runId)!.tools.built).toBe(false);
    expect(GATED.filter((name) => !turnShownTools(turn).hidden.has(name))).toEqual([]);
  });
});

describe('the tools that hold a turn', () => {
  it('are added when a mark lands while it runs, the holds by argument included', () => {
    const chat = randomUUID();
    const runId = testRunOpts().runId!;
    holdTestTurnRules({ sessionId: chat, runId, cwd: WREN });
    const before = turnRulesOf(chat, runId)!;
    expect(before.tools.held).toEqual([]);
    markRunningTurnOutsider(chat, WREN);
    const after = turnRulesOf(chat, runId)!;
    expect(after.version).toBe(before.version + 1);
    expect(after.tools.held).toEqual(
      expect.arrayContaining(['update_agent', 'merge_to_room_main', 'control_ui'])
    );
    // Holding a tool never hides it: the gate asks a person when it is called.
    expect(after.tools.hidden).toEqual(before.tools.hidden);
  });

  it('never keep a mark from landing, when their names cannot be read', () => {
    const chat = randomUUID();
    const runId = testRunOpts().runId!;
    holdTestTurnRules({ sessionId: chat, runId, cwd: WREN });
    configReads = () => {
      throw new Error('disk I/O error');
    };
    markRunningTurnOutsider(chat, WREN);
    expect(turnRulesOf(chat, runId)).toMatchObject({ marks: { outsider: true } });
    expect(turnRulesOf(chat, runId)!.tools.held).toContain('rooms.merge');
  });
});
