/**
 * How the folder check reads tool families, through the turn's own hook on real folders.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { heldTestTurn } from '../../../../../../__tests__/setup/turn-rules-wiring.js';
import { watchFolderAllows } from '../../folder-file-allows.js';
import { createHeldTurnHook, FOLDER_RULE_ASK_REASON } from '../../held-turn-hook.js';

let root: string;
let folder: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'folder-rule-call-')));
  folder = path.join(root, 'agent');
  for (const dir of ['agent/.claude', 'outside', 'other']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  fs.symlinkSync(path.join(root, 'outside'), path.join(root, 'other', 'link'));
  fs.symlinkSync(path.join(root, 'not-there'), path.join(root, 'other', 'loose'));
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** Set the folder's allow rules. `<R>` in a rule is the test's root folder. */
function allow(...rules: string[]): void {
  fs.writeFileSync(
    path.join(folder, '.claude', 'settings.local.json'),
    JSON.stringify({ permissions: { allow: rules.map((rule) => rule.replaceAll('<R>', root)) } })
  );
}

/** One turn in the folder, and whether its hook puts a call to a person over a folder rule. */
function openTurn() {
  const watch = watchFolderAllows(
    {
      agentId: 'agent-ana',
      home: folder,
      cwd: folder,
      dorkHome: root,
      launchAllows: [],
      launchDirs: [],
      userHome: root,
    },
    {
      approvedRules: () => undefined,
      approvedLocalSettings: () => undefined,
      rememberPersonAlwaysAllow: () => {},
    }
  );
  const session = { permissionMode: 'default' as const, turnPermissionCeiling: undefined };
  const hook = createHeldTurnHook(
    session,
    async () => ({ identity: { agentPath: folder } }),
    { debug: () => {}, info: () => {} },
    { cwd: folder, roots: [folder] },
    watch,
    heldTestTurn(session)
  );
  return async (toolName: string, input: Record<string, unknown>, cwd = folder) => {
    const call = {
      hook_event_name: 'PreToolUse',
      session_id: 's',
      transcript_path: path.join(root, 't.jsonl'),
      cwd,
      tool_name: toolName,
      tool_input: input,
      tool_use_id: 'tool-1',
    } as HookInput;
    const answer = await hook(call, 'tool-1', { signal: new AbortController().signal });
    return JSON.stringify(answer).includes(JSON.stringify(FOLDER_RULE_ASK_REASON));
  };
}

/** Whether a `Read` of a file under the test's root asks. */
const read = (file: string, cwd?: string) =>
  openTurn()('Read', { file_path: file.replaceAll('<R>', root) }, cwd);

describe('the folder check', () => {
  it('reads tool families the way Claude Code does', async () => {
    allow('Edit(/<R>/outside/**)');
    expect(await read('<R>/outside/f.txt')).toBe(true);
    expect(await read('<R>/other/f.txt')).toBe(false);
    expect(await read('<R>/outside-too/f.txt')).toBe(false);
    expect(await openTurn()('Grep', { pattern: 'x', path: path.join(root, 'other') })).toBe(true);
    for (const rule of ['Edit', 'Edit(*)', 'Edit(**)', 'Write(/<R>/outside/**)']) {
      allow(rule);
      expect(await read('<R>/outside/f.txt'), rule).toBe(false);
    }
    // A read inside the agent's own folder needs no rule.
    allow('Edit(/<R>/agent/**)');
    expect(await read('<R>/agent/f.txt')).toBe(false);
  });

  it('reads a rule added while the turn runs', async () => {
    allow();
    const asks = openTurn();
    const input = { file_path: path.join(root, 'outside', 'f.txt') };
    expect(await asks('Read', input)).toBe(false);
    allow('Edit(/<R>/outside/**)');
    expect(await asks('Read', input)).toBe(true);
  });

  it.each([
    '<R>/Outside/f.txt',
    '~/outside/f.txt',
    ' <R>/outside/f.txt',
    '/System/Volumes/Data<R>/outside/f.txt',
    '<R>/other/link/f.txt',
    '<R>/other/loose/f.txt',
    '<R>/other/../outside/f.txt',
  ])('knows the rule’s folder when a file is named %s', async (file) => {
    allow('Edit(/<R>/outside/**)');
    expect(await read(file)).toBe(true);
  });

  it('reads a relative path from where the shell stands now', async () => {
    allow('Edit(/<R>/outside/**)');
    expect(await read('f.txt', path.join(root, 'outside'))).toBe(true);
    expect(await read('f.txt', path.join(root, 'other'))).toBe(false);
  });

  it.each([
    ['Edit(~/outside/**)', false],
    ['Edit(/<R>/out*/**)', true],
    ['Edit(**/f.txt)', true],
    ['Edit(/<R>/x/../outside/**)', true],
    ['Edit(/<R>/x\n/outside/**)', true],
  ])('%s and a file elsewhere: %s', async (rule, expected) => {
    allow(rule);
    expect(await read('<R>/other/f.txt')).toBe(expected);
    expect(await read('<R>/outside/f.txt')).toBe(true);
  });
});
