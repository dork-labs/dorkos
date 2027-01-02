/**
 * A chat that moves to a new chat keeps its own settings: the level a person chose for it, and, when
 * nobody chose one, its agent's.
 */
import { describe, expect, it } from 'vitest';
import { eq, sessionMetadata } from '@dorkos/db';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { runPersonModeUpdate } from '../../../services/core/runtime-seam/save-session-settings.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import { boundTurnOpts } from '../../../services/core/turn-power/agent-level-bound.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
import { turnPermissionMode } from '../../../services/runtimes/claude-code/turn-permission.js';
import { continueOnRuntime } from '../../../services/session/fleet/continue-on-runtime.js';
import { claude, db, home, MOVES, OLD } from './moved-chats.fixture.js';

const MODES = CLAUDE_CODE_CAPABILITIES.permissionModes;
const rowOf = (id: string) =>
  db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get();

/** A person sets the chat's level, as the session route does. */
async function personSets(mode: string): Promise<void> {
  await runPersonModeUpdate(
    OLD,
    mode,
    async () => {
      await runtimeRegistry.saveSessionSettings(OLD, { permissionMode: mode });
      return { updated: true, permissionModePendingUntilNextTurn: false };
    },
    () => undefined
  );
}

/** The mode a chat's next turn starts at, under an agent at Full autonomy. */
async function nextTurnMode(id: string, runtime = 'claude-code'): Promise<string> {
  const sent: MessageOpts | undefined = await boundTurnOpts(
    runtimeRegistry.get(runtime),
    id,
    { cwd: home, forAgent: home },
    {
      storedModeOf: (chat) => runtimeRegistry.storedPermissionModeOf(chat),
      levelOf: async () => ({ stop: 'autonomy', mode: 'bypassPermissions' }),
      readsOutsideText: async () => false,
    }
  );
  return turnPermissionMode({
    permissionMode: runtimeRegistry.storedPermissionModeOf(id) ?? MODES.default!,
    ...(sent?.levelPermissionMode !== undefined ? { turnLevelMode: sent.levelPermissionMode } : {}),
    ...(sent?.permissionCeiling !== undefined
      ? { turnPermissionCeiling: sent.permissionCeiling }
      : {}),
  });
}

describe.each(Object.entries(MOVES))('%s', (_name, move) => {
  it.each(['default', 'acceptEdits'])('keeps the level a person chose: %s', async (mode) => {
    await personSets(mode);
    const moved = await move();
    expect(moved).not.toBe(OLD);
    expect(rowOf(moved)?.permissionMode).toBe(mode);
    expect(await nextTurnMode(moved)).toBe(mode);
  });

  it('still follows its agent’s level when nobody chose one', async () => {
    const moved = await move();
    expect(moved).not.toBe(OLD);
    expect(rowOf(moved)?.permissionMode).toBe('default');
    expect(await nextTurnMode(moved)).toBe('bypassPermissions');
  });
});

it('a chat continued on another runtime keeps the level a person chose', async () => {
  await personSets('default');
  const { sessionId } = await continueOnRuntime(OLD, 'codex', 'user-ana');
  expect(await nextTurnMode(sessionId, 'codex')).toBe('default');
});

it.each(['a seat a person moves', 'a chat carried on when its account is out'])(
  '%s: a level picked while the summary is written goes along',
  async (name) => {
    claude.getMessageHistory.mockImplementation(async () => {
      await personSets('acceptEdits');
      return [{ id: 'm1', role: 'user', content: 'Ship the invoice page' }];
    });
    expect(await nextTurnMode(await MOVES[name]!())).toBe('acceptEdits');
  }
);

it('a chat a person set to Full autonomy follows its agent’s level on another runtime', async () => {
  await personSets('bypassPermissions');
  const { sessionId } = await continueOnRuntime(OLD, 'codex', 'user-ana');
  expect(rowOf(sessionId)?.permissionMode).toBe('acceptEdits');
  expect(await nextTurnMode(sessionId, 'codex')).toBe('bypassPermissions');
});
