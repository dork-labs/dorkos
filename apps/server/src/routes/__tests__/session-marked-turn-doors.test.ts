/**
 * What an agent's turn that read words from outside the team may start in a chat or change about an
 * agent, against the tools it has for the same: a chat command beside `compact_my_session`, a
 * message and a widget press beside `chat_send`, an agent's details beside `update_agent`. Each asks
 * a person exactly when its tool does.
 *
 * What the turn it starts carries is `session-command-intent-launch.test.ts`; changing a waiting
 * message, which such a turn is refused, is `session-queue-callers.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  initPermissionGate,
  resetPermissionGate,
  resolveCallPermission,
  type PermissionGatedAction,
} from '../../services/core/capabilities/permission-enforcement.js';
import { composeCapabilityRegistryForDocs } from '../../services/core/self-description/dorkos-registry.js';
import {
  noteChosenTurn,
  resetChosenTurns,
  setMarkedFullActivity,
} from '../../services/core/turn-power/full-autonomy.js';
import {
  countWhileRunning,
  resetLiveOutsiderTurns,
} from '../../services/core/turn-power/live-outsider-turns.js';
import {
  forgetRoomTurnWords,
  noteRoomTurnWords,
} from '../../services/core/turn-power/outside-words.js';

const HOME = '/agents/juno';
const identity = { agentPath: HOME, displayName: 'Juno', createdAt: '2026-12-01T00:00:00.000Z' };
const FULL_CHAT = 'made-up-full-chat';
const actions = composeCapabilityRegistryForDocs().capabilities;

/** Whether this action asks a person, for a call by the agent whose marked turn is running. */
async function asks(id: string, sessionId?: string): Promise<boolean> {
  const action = actions.find((capability) => capability.id === id);
  if (!action) throw new Error(`No action ${id}.`);
  const permission = await resolveCallPermission({
    action: action as unknown as PermissionGatedAction,
    identity,
    input: {},
    ...(sessionId ? { sessionId } : {}),
  });
  return permission !== null && permission.state !== 'allowed';
}

beforeEach(() => {
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  void countWhileRunning(
    { forAgent: HOME },
    { outsider: true },
    (async function* () {
      await new Promise(() => undefined);
    })()
  ).next();
});
afterEach(() => {
  resetChosenTurns();
  forgetRoomTurnWords(FULL_CHAT);
  setMarkedFullActivity(undefined);
  resetLiveOutsiderTurns();
  resetPermissionGate();
});

describe('a turn that read outside words', () => {
  it('is seen as one: a settings change asks', async () => {
    expect(await asks('operator.config_patch')).toBe(true);
  });

  it.each([
    ['sessions.run_command_intent', 'session.compact'],
    ['sessions.send_message', 'chat.send'],
    ['sessions.send_widget_action', 'chat.send'],
    ['mesh.update_agent', 'operator.update_agent'],
  ])('%s asks exactly when %s does', async (route, tool) => {
    expect(await asks(route)).toBe(await asks(tool));
  });
});

describe('a turn that read outside words, in a chat at Full', () => {
  const emit = vi.fn(async () => undefined);
  beforeEach(() => {
    emit.mockClear();
    noteRoomTurnWords(FULL_CHAT, true);
    noteChosenTurn(FULL_CHAT, { asks: 'never', reach: 'everything' } as never, false);
    setMarkedFullActivity({ emit } as never);
  });

  it.each(['mesh.update_agent', 'operator.update_agent'])(
    '%s asks nobody and leaves one Activity line',
    async (id) => {
      expect(await asks(id, FULL_CHAT)).toBe(false);
      expect(emit).toHaveBeenCalledTimes(1);
    }
  );

  it('still asks about a call that may reach people outside the team', async () => {
    expect(await asks('connectors.execute_write', FULL_CHAT)).toBe(true);
    expect(emit).not.toHaveBeenCalled();
  });
});
