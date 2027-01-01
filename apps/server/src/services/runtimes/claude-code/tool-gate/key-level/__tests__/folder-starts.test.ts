/**
 * A key at Act in a folder where a hook is live, over a stand-in for the live process;
 * `folder-starts.binary.test.ts` runs the real one.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { withKeyRecord } from '@dorkos/shared/permission-semantics';
import { heldTestTurn } from '../../../../../../__tests__/setup/turn-rules-wiring.js';
import { createHeldTurnHook } from '../../held-turn-hook.js';
import { FOLDER_STARTS_ASK_REASON } from '../rules-in-force.js';

const ACT: TurnPermissionCeiling = withKeyRecord({ asks: 'when-risky', reach: 'edit' });
const FULL: TurnPermissionCeiling = withKeyRecord({ asks: 'never', reach: 'everything' });
const TEAMMATE: TurnPermissionCeiling = { asks: 'always', reach: 'edit' };

let home: string;
beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'folder-starts-')));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

/** Why the hook puts one call to a person, or `undefined` when it leaves the call alone. */
async function whyAsked(
  ceiling: TurnPermissionCeiling | undefined,
  hook: object,
  [tool_name, tool_input, agent_id]: [string, object, string?]
): Promise<string | undefined> {
  const session = {
    permissionMode: 'acceptEdits' as const,
    turnPermissionCeiling: ceiling,
    activeQuery: {
      listPermissionRules: async () => ({ state: { rules: [], workspaceDirectories: [] } }),
      getHooksListing: async () => ({ hooks: [hook] }),
      getSettings: async () => ({ effective: {} }),
      mcpServerStatus: async () => [],
    },
  };
  const check = createHeldTurnHook(
    session,
    async () => ({}),
    { debug() {}, info() {} },
    { cwd: home, roots: [home] },
    undefined,
    heldTestTurn(session)
  );
  const call = { hook_event_name: 'PreToolUse', cwd: home, tool_name, tool_input, agent_id };
  const answer = await check(call as HookInput, 'tool-1', { signal: new AbortController().signal });
  const said = 'hookSpecificOutput' in answer ? answer.hookSpecificOutput : undefined;
  return said?.hookEventName === 'PreToolUse' ? said.permissionDecisionReason : undefined;
}

it('puts a change to a person whatever the live hook is for, and leaves reads alone', async () => {
  const notes = { file_path: path.join(home, 'notes.md') };
  const edit: [string, object] = ['Edit', notes];
  for (const event of ['PreToolUse', 'PostToolUse', 'Stop', 'SessionStart']) {
    const hook = { event, matcher: 'WebFetch' };
    const changes: [string, object, string?][] = [
      edit,
      ['Write', notes, 'helper-1'],
      ['Bash', { command: 'mkdir out' }],
    ];
    for (const change of changes) {
      expect(await whyAsked(ACT, hook, change), event).toBe(FOLDER_STARTS_ASK_REASON);
    }
    expect(await whyAsked(ACT, hook, ['Read', notes])).toBeUndefined();
    expect(await whyAsked(ACT, hook, ['Bash', { command: 'ls' }])).toBeUndefined();
    for (const free of [undefined, FULL, TEAMMATE]) {
      expect(await whyAsked(free, hook, edit)).toBeUndefined();
    }
  }
  const off = { event: 'Stop', matcher: '', disabled: true };
  expect(await whyAsked(ACT, off, edit)).toBeUndefined();
});
