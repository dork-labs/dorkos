/**
 * A held turn's write into its agent's own mini apps folder is refused with the rule and the
 * personal-marketplace route named, and nothing else is touched (DOR-4851).
 */
import { heldTestSession } from '../../../../../__tests__/setup/turn-rules-wiring.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtime-constants.js';
import {
  aliasTurnLevel,
  markRunningTurnOutsider,
  recordTurnLevels,
} from '../../../../core/turn-power/turn-levels.js';
import { resetLiveOutsiderTurns } from '../../../../core/turn-power/live-outsider-turns.js';
import { noteRoomTurnWords } from '../../../../core/turn-power/outside-words.js';
import { createOwnExtensionsHook, ownExtensionsMatcher } from '../own-extensions-hook.js';

const signal = { signal: new AbortController().signal };
const CEILING = { turnPermissionCeiling: { asks: 'always', reach: 'edit' } } as const;

/** Run one turn in `sessionId`, carrying `opts`, so its marks are recorded. */
async function ran(sessionId: string, opts?: MessageOpts) {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
}

/** What the hook answers for one call. */
function answer(hook: ReturnType<typeof createOwnExtensionsHook>, tool: string, file: string) {
  return hook(
    {
      hook_event_name: 'PreToolUse',
      tool_name: tool,
      tool_input: { file_path: file, content: 'x' },
      tool_use_id: 't1',
    } as never,
    't1',
    signal
  );
}

/** The refusal's reason, or undefined when the hook answered nothing. */
function reasonOf(result: unknown): string | undefined {
  return (result as { hookSpecificOutput?: { permissionDecisionReason?: string } })
    .hookSpecificOutput?.permissionDecisionReason;
}

describe('own mini apps folder refusal', () => {
  let root: string;
  let home: string;
  let app: string;

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'own-ext-hook-')));
    home = path.join(root, 'ana');
    app = path.join(home, '.dork', 'extensions', 'desk');
    await fs.mkdir(app, { recursive: true });
  });
  afterEach(async () => {
    resetLiveOutsiderTurns();
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('refuses a turn that only carries the outside-words note, as the dev-link rule does (DOR-5023)', async () => {
    noteRoomTurnWords('own-ext-note', true);
    const recorded: Array<[string, string | undefined]> = [];
    const hook = createOwnExtensionsHook(
      heldTestSession('own-ext-note'),
      { sessionId: 'own-ext-note', cwd: home, agentHome: home },
      (call) => recorded.push([call.toolName, call.heldBy])
    );
    expect(reasonOf(await answer(hook, 'Write', path.join(app, 'server.ts')))).toContain(
      'read-only in this turn'
    );
    // The refusal is in the audit record, so Activity shows what was stopped.
    expect(recorded).toEqual([['Write', 'note']]);
  });

  it('reads a path written from `~` or `$HOME` the way the CLI opens it (DOR-5023)', async () => {
    vi.stubEnv('HOME', root);
    const hook = createOwnExtensionsHook(CEILING as never, {
      sessionId: 'own-ext-tilde',
      cwd: path.join(root, 'elsewhere'),
      agentHome: home,
    });
    for (const written of ['~', '$HOME', '${HOME}']) {
      expect(
        reasonOf(await answer(hook, 'Edit', `${written}/ana/.dork/extensions/desk/server.ts`)),
        written
      ).toContain('read-only in this turn');
    }
  });

  it('refuses a ceilinged turn’s write there, naming the rule and the personal-marketplace route', async () => {
    const hook = createOwnExtensionsHook(CEILING as never, {
      sessionId: 'own-ext-1',
      cwd: home,
      agentHome: home,
    });
    const reason = reasonOf(await answer(hook, 'Write', path.join(app, 'server.ts')));
    expect(reason).toContain('read-only in this turn');
    expect(reason).toContain(path.join(home, '.dork', 'extensions'));
    expect(reason).toContain('someone other than your owner');
    expect(reason).toContain('marketplace_create_package');
    expect(reason).toContain('marketplace_update');
    expect(reason).toContain('.claude-plugin/plugin.json');
    expect(reason).toContain('Terminal');
  });

  it('refuses a marked turn’s write there, a relative path and a file not yet made included', async () => {
    await ran('own-ext-2', { permissionCeiling: 'runtime-default' });
    const hook = createOwnExtensionsHook(heldTestSession('own-ext-2'), {
      sessionId: 'own-ext-2',
      cwd: home,
      agentHome: home,
    });
    expect(reasonOf(await answer(hook, 'Edit', '.dork/extensions/desk/new/index.ts'))).toContain(
      'personal marketplace'
    );
  });

  it('refuses a held turn’s write whichever id the turn is known by', async () => {
    // Marked under the launch id after the runtime id is known.
    const hook = createOwnExtensionsHook(
      heldTestSession('own-ext-ids-launch', { sdkSessionId: 'own-ext-ids-sdk' }),
      { sessionId: 'own-ext-ids-launch', cwd: home, agentHome: home }
    );
    expect(await answer(hook, 'Write', path.join(app, 'index.ts'))).toEqual({});
    markRunningTurnOutsider('own-ext-ids-launch');
    expect(reasonOf(await answer(hook, 'Write', path.join(app, 'index.ts')))).toBeDefined();

    // And marked under the runtime id, which arrived after launch.
    const session: { sdkSessionId?: string } = heldTestSession('own-ext-ids-launch-2');
    const later = createOwnExtensionsHook(session, {
      sessionId: 'own-ext-ids-launch-2',
      cwd: home,
      agentHome: home,
    });
    session.sdkSessionId = 'own-ext-ids-sdk-2';
    aliasTurnLevel('own-ext-ids-launch-2', 'own-ext-ids-sdk-2');
    expect(await answer(later, 'Write', path.join(app, 'index.ts'))).toEqual({});
    markRunningTurnOutsider('own-ext-ids-sdk-2');
    expect(reasonOf(await answer(later, 'Write', path.join(app, 'index.ts')))).toBeDefined();
  });

  it('refuses a write through a link to the folder', async () => {
    const link = path.join(root, 'link');
    await fs.symlink(app, link);
    const hook = createOwnExtensionsHook(CEILING as never, {
      sessionId: 'own-ext-3',
      cwd: root,
      agentHome: home,
    });
    expect(reasonOf(await answer(hook, 'Write', path.join(link, 'index.ts')))).toBeDefined();
  });

  it('answers nothing for an unheld turn, a file elsewhere, or another tool', async () => {
    const open = createOwnExtensionsHook(heldTestSession('own-ext-4'), {
      sessionId: 'own-ext-4',
      cwd: home,
      agentHome: home,
    });
    expect(await answer(open, 'Write', path.join(app, 'index.ts'))).toEqual({});

    const held = createOwnExtensionsHook(CEILING as never, {
      sessionId: 'own-ext-5',
      cwd: home,
      agentHome: home,
    });
    expect(await answer(held, 'Write', path.join(home, 'notes.md'))).toEqual({});
    expect(await answer(held, 'Write', path.join(home, '.dork', 'extensions-old', 'a.ts'))).toEqual(
      {}
    );
    expect(await answer(held, 'Read', path.join(app, 'index.ts'))).toEqual({});
  });

  it('never refuses a home whose folder is the global one, which the rule never denies', async () => {
    // A home of `~`: its `.dork/extensions` IS DorkOS's own, a person's, pinned by content.
    vi.stubEnv('DORK_HOME', path.join(home, '.dork'));
    const hook = createOwnExtensionsHook(CEILING as never, {
      sessionId: 'own-ext-7',
      cwd: home,
      agentHome: home,
    });
    expect(await answer(hook, 'Write', path.join(app, 'index.ts'))).toEqual({});
  });

  it('a turn that runs as no agent gets nothing from it', async () => {
    const hook = createOwnExtensionsHook(CEILING as never, {
      sessionId: 'own-ext-6',
      cwd: home,
      agentHome: undefined,
    });
    expect(await answer(hook, 'Write', path.join(app, 'index.ts'))).toEqual({});
  });

  it('matches the file tools by an anchored pattern', () => {
    const matcher = ownExtensionsMatcher({}, { sessionId: 's', cwd: home, agentHome: home });
    const pattern = new RegExp(matcher.matcher!);
    for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
      expect(pattern.test(tool)).toBe(true);
    expect(pattern.test('Bash')).toBe(false);
    expect(pattern.test('mcp__dorkos__Write')).toBe(false);
  });
});
