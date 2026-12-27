/**
 * `session_start` and Claude Code's "Never ask" mode (DOR-2838). An agent may not pick Never ask
 * for another chat, and a chat in it may only start chats that cannot ask either, so a refused
 * call can never come back to a person as an approval card through a chat it started. Each case
 * fails if the matching rule in `grantMode` is removed.
 */
import { describe, expect, it, vi } from 'vitest';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import { CODEX_CAPABILITIES } from '../../../../runtimes/codex/runtime-constants.js';
import { OPENCODE_CAPABILITIES } from '../../../../runtimes/opencode/runtime-constants.js';

const CAPS = {
  'claude-code': CLAUDE_CODE_CAPABILITIES,
  codex: CODEX_CAPABILITIES,
  opencode: OPENCODE_CAPABILITIES,
} as const;

vi.mock('../../../../core/runtime-registry.js', () => ({
  runtimeRegistry: {
    computerRuntimeForAgentPath: () => undefined,
    has: (type: string) => type in CAPS,
    get: (type: keyof typeof CAPS) => ({ getCapabilities: () => CAPS[type] }),
    getSessionSettings: async () => null,
  },
}));

const { resolveStartPermission: resolvePermission } =
  await import('../../../../conversations/chat-messages/spin-off/session-start-permission.js');
const { runtimeRegistry: startRegistry } = await import('../../../../core/runtime-registry.js');
const resolveStartPermission = resolvePermission.bind(null, startRegistry);

/** A start from a Claude Code chat running at `mode`. */
const start = (mode: string, requested: string | undefined, runtime = 'claude-code') =>
  resolveStartPermission(
    requested,
    { sessionId: 'caller', permissionMode: mode, runtime: 'claude-code' },
    runtime
  );

describe('an agent cannot pick Never ask', () => {
  it.each(['default', 'acceptEdits', 'bypassPermissions'])(
    'refuses it by name from a chat at %s',
    async (mode) => {
      expect(await start(mode, 'dontAsk')).toMatchObject({ ok: false, code: 'PERSON_ONLY_MODE' });
    }
  );

  it('refuses it by name from a caller with no chat', async () => {
    expect(await resolveStartPermission('dontAsk', null, 'claude-code')).toMatchObject({
      ok: false,
      code: 'PERSON_ONLY_MODE',
    });
  });
});

describe('an agent with no chat and no level set', () => {
  it('starts OpenCode, which has no read-only mode, at its strictest mode and no higher', async () => {
    const fromNoStop = (requested?: string) =>
      resolveStartPermission(requested, null, 'opencode', null);
    expect(await fromNoStop()).toMatchObject({ ok: true, permission: { mode: 'default' } });
    expect(await fromNoStop('acceptEdits')).toMatchObject({ ok: false, code: 'ABOVE_YOUR_LEVEL' });
  });
});

describe('a chat set to Never ask only starts chats that cannot ask', () => {
  it('passes Never ask on when no mode is named, or when it is named', async () => {
    expect(await start('dontAsk', undefined)).toMatchObject({
      ok: true,
      permission: { mode: 'dontAsk' },
    });
    expect(await start('dontAsk', 'dontAsk')).toMatchObject({
      ok: true,
      permission: { mode: 'dontAsk', sameAsCaller: true },
    });
  });

  it.each(['default', 'acceptEdits', 'auto', 'bypassPermissions'])(
    'refuses a chat at %s, which could ask',
    async (mode) => {
      expect(await start('dontAsk', mode)).toMatchObject({ ok: false });
    }
  );

  it('refuses Plan, which asks a person to approve its plan', async () => {
    expect(await start('dontAsk', 'plan')).toMatchObject({ ok: false });
  });

  it('starts Codex at its read-only sandbox, which has nothing to ask about', async () => {
    expect(await start('dontAsk', undefined, 'codex')).toMatchObject({
      ok: true,
      permission: { mode: 'default' },
    });
    expect(await start('dontAsk', 'acceptEdits', 'codex')).toMatchObject({ ok: false });
  });

  it('refuses OpenCode, whose every mode can ask', async () => {
    expect(await start('dontAsk', undefined, 'opencode')).toMatchObject({
      ok: false,
      code: 'NO_MODE_FITS',
    });
    expect(await start('dontAsk', 'default', 'opencode')).toMatchObject({ ok: false });
  });

  it('holds on a stranger’s turn too: the running mode stays Never ask', async () => {
    const { runningPermissionMode } =
      await import('../../../../runtimes/claude-code/turn-permission.js');
    const running = runningPermissionMode({
      permissionMode: 'dontAsk',
      turnPermissionCeiling: 'runtime-default',
    } as never);
    expect(running).toBe('dontAsk');
    expect(await start(running!, 'default')).toMatchObject({ ok: false });
  });
});

describe('a chat set to Never ask whose turn a stricter ceiling holds to Plan', () => {
  const heldToPlan = (requested: string | undefined) =>
    resolveStartPermission(
      requested,
      { sessionId: 'caller', permissionMode: 'plan', runtime: 'claude-code', neverAsks: true },
      'claude-code'
    );

  it('still starts nothing that can ask, Plan included', async () => {
    expect(await heldToPlan(undefined)).toMatchObject({ ok: false });
    expect(await heldToPlan('plan')).toMatchObject({ ok: false });
    expect(await heldToPlan('default')).toMatchObject({ ok: false });
  });

  it('cannot reach past Plan by naming Never ask', async () => {
    expect(await heldToPlan('dontAsk')).toMatchObject({ ok: false, code: 'ABOVE_YOUR_LEVEL' });
  });
});

describe('other chats are unchanged', () => {
  it('still start at their own level and inherit it', async () => {
    expect(await start('default', undefined)).toMatchObject({
      ok: true,
      permission: { mode: 'default' },
    });
    expect(await start('acceptEdits', 'default')).toMatchObject({
      ok: true,
      permission: { mode: 'default' },
    });
  });
});

describe('a mode carried to another runtime goes by a closed table (Security S2)', () => {
  const codexMode = (id: string) =>
    CODEX_CAPABILITIES.permissionModes!.values.find((m) => m.id === id)!;

  it.each(['plan', 'auto', 'bypassPermissions', 'someNewMode'])(
    'a Claude chat at %s, with no row, starts a Codex chat at its strictest mode, never Full',
    async (mode) => {
      const granted = await start(mode, undefined, 'codex');
      if (!granted.ok) return expect(granted.code).not.toBe('NAME_FULL_AUTONOMY');
      expect(codexMode(granted.permission.mode)).toMatchObject({ reach: 'read' });
    }
  );
});
