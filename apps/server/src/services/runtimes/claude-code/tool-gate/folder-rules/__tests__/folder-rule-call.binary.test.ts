/**
 * @vitest-environment node
 *
 * The folder-rule check against the real bundled Claude Code (`folder-rule-call.ts`): every call a
 * settings entry opens must be one the check flags. Each call runs without the entry, then with
 * it; "opened" means it asked before and ran after. An upgrade that matches more broadly fails
 * here. Each entry also names a call it must open, so a case that stops opening anything fails too.
 *
 * Nothing here can spend or reach the internet: a fake model on 127.0.0.1 makes the calls, the
 * key is made up, and the home and account folder are throwaway. Skipped where the SDK's bundled
 * binary is not installed.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { query, type Options } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveBundledClaudeBinary } from '../../../sdk/sdk-utils.js';
import { mergeFolderAllows } from '../../../folder-settings/apply-folder-allows.js';
import { watchFolderAllows, type FolderAllowWatch } from '../../folder-file-allows.js';
import { createHeldTurnHook } from '../../held-turn-hook.js';

const BINARY = resolveBundledClaudeBinary();
/** Throwaway HOME roots (never one person's drive path), never the real account. */
const TEST_HOMES = process.env.DORKOS_TEST_HOMES || os.tmpdir();
fs.mkdirSync(TEST_HOMES, { recursive: true });

/** A call: a shell command, or a file for `Read` when it starts with `READ `. */
type Call = string;
const toolOf = (call: Call) =>
  call.startsWith('READ ')
    ? { name: 'Read', input: { file_path: call.slice(5) } }
    : { name: 'Bash', input: { command: call } };

const callId = (index: number) => `toolu_probe_${String(index).padStart(3, '0')}`;

/** One streamed model reply: the call, or a last word. */
function reply(call: Call | undefined, id: string): string {
  const tool = call === undefined ? undefined : toolOf(call);
  const events: Record<string, unknown>[] = [
    {
      type: 'message_start',
      message: {
        id: `msg_${id}`,
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    },
    {
      type: 'content_block_start',
      index: 0,
      content_block: tool
        ? { type: 'tool_use', id, name: tool.name, input: {} }
        : { type: 'text', text: '' },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: tool
        ? { type: 'input_json_delta', partial_json: JSON.stringify(tool.input) }
        : { type: 'text_delta', text: 'done' },
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: 'message_stop' },
  ];
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}

/** A throwaway home holding the agent's folder and two more, each a repo with one commit. */
function makeRoot(): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(TEST_HOMES, 'folder-rule-call-binary-')));
  for (const name of ['agent', 'outside', 'other']) {
    const dir = path.join(root, name);
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'f.txt'), `word in ${name}\n`);
    if (name === 'agent') {
      fs.symlinkSync(path.join(root, 'outside'), path.join(dir, 'in'));
      for (const link of ['5', '-n', '-p']) {
        fs.symlinkSync(path.join(root, 'outside', 'f.txt'), path.join(dir, link));
      }
      fs.symlinkSync(path.join(root, 'outside'), path.join(dir, '--'));
    }
    const git = (...args: string[]) =>
      execFileSync('git', [
        '-C',
        dir,
        '-c',
        'user.name=Ana',
        '-c',
        'user.email=ana@example.com',
        ...args,
      ]);
    git('init', '-q');
    git('add', 'f.txt');
    git('commit', '-qm', 'one');
  }
  return root;
}

/** Run one turn making `calls` in order; returns every request body the model was sent. */
async function runTurn(root: string, calls: Call[], options: Partial<Options>): Promise<string[]> {
  const bodies: string[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{"type":"error","error":{"type":"not_found_error","message":"no"}}');
        return;
      }
      bodies.push(body);
      const next = calls.findIndex((_, i) => !body.includes(callId(i)));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(next === -1 ? reply(undefined, 'end') : reply(calls[next], callId(next)));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  const abort = new AbortController();
  const deadline = setTimeout(() => abort.abort(), 90_000);
  const stream = query({
    prompt: 'run the probe',
    options: {
      cwd: path.join(root, 'agent'),
      env: {
        PATH: process.env.PATH ?? '',
        HOME: root,
        CLAUDE_CONFIG_DIR: path.join(root, 'claude-config'),
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        ANTHROPIC_API_KEY: 'fake-key-never-real',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_TELEMETRY: '1',
        DISABLE_ERROR_REPORTING: '1',
      },
      settingSources: ['local', 'project', 'user'],
      pathToClaudeCodeExecutable: BINARY!,
      abortController: abort,
      ...options,
    },
  });
  let ended = false;
  try {
    for await (const message of stream) {
      ended = message.type === 'result';
      if (ended) break;
    }
  } finally {
    clearTimeout(deadline);
    stream.close();
    await new Promise<void>((done) => server.close(() => done()));
  }
  expect(ended).toBe(true);
  return bodies;
}

interface Permissions {
  allow?: string[];
  additionalDirectories?: string[];
}

/** Write the agent folder's local settings. */
function localSettings(root: string, permissions: Permissions): void {
  fs.writeFileSync(
    path.join(root, 'agent', '.claude', 'settings.local.json'),
    JSON.stringify({ permissions }).replaceAll('<R>', root)
  );
}

/** The launch's check for a turn in the agent's folder, with nothing approved. */
function watch(root: string, launchAllows: string[] = []): FolderAllowWatch {
  const folder = path.join(root, 'agent');
  return watchFolderAllows(
    {
      agentId: 'agent-ana',
      home: folder,
      cwd: folder,
      dorkHome: root,
      launchAllows,
      launchDirs: [],
      userHome: root,
    },
    {
      approvedRules: () => undefined,
      approvedLocalSettings: () => undefined,
      rememberPersonAlwaysAllow: () => {},
    }
  );
}

/** Which of `calls` asked a person, and which the check flags, under one set of entries. */
async function measure(
  calls: readonly Call[],
  permissions: Permissions,
  accountAllows: string[]
): Promise<{ asked: Set<Call>; flagged: Set<Call> }> {
  const root = makeRoot();
  try {
    localSettings(root, permissions);
    fs.mkdirSync(path.join(root, 'claude-config'));
    fs.writeFileSync(
      path.join(root, 'claude-config', 'settings.json'),
      JSON.stringify({ permissions: { allow: accountAllows } })
    );
    const real = calls.map((call) => call.replaceAll('<R>', root));
    const flagged = new Set<Call>();
    const check = watch(root);
    for (const [i, call] of real.entries()) {
      const { name, input } = toolOf(call);
      if (await check.mustAsk(name, input)) flagged.add(calls[i]!);
    }
    const asked = new Set<Call>();
    await runTurn(root, real, {
      permissionMode: 'default',
      canUseTool: async (_tool, _input, { toolUseID }) => {
        asked.add(calls[Number(toolUseID.slice(-3))]!);
        return { behavior: 'deny', message: 'no' };
      },
    });
    return { asked, flagged };
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

const SHELL_CALLS = [
  'touch p',
  'git status && touch p',
  'echo a | touch p',
  'to""uch p',
  't\\ouch p',
  'touch \\\n p',
  'NODE_ENV=x touch p',
  'timeout 5 touch p',
  'command touch p',
  'touch   p',
  'mkdir p',
  'git tag v1',
  'git -C <R>/other tag v2',
  'git push tag',
  'git -C <R>/other show',
];

const FILE_CALLS = [
  'git show',
  'git -C <R>/other show',
  'git -C <R>/other grep -n word | head -5',
  'git -C <R>/outside grep word',
  'git -C <R>/outside show',
  'git -C <R> diff agent/f.txt other/f.txt',
  'git diff in/f.txt f.txt',
  'git grep word in',
  'git grep -f in/f.txt',
  'git grep word -- -n',
  'git diff -- -p f.txt | head -50',
  'git diff -- -- f.txt | head -50',
  'git diff f.txt -- -- | head -50',
  'git grep word -- --',
  'git grep -e -- -fin/f.txt',
  "git grep word ':/in'",
  "git grep word ':(top)in'",
  "git grep word ':in'",
  'git -C /System/Volumes/Data<R>/outside grep word',
  'READ /System/Volumes/Data<R>/outside/f.txt',
  'git diff --no-index <R>/outside/f.txt f.txt',
  'git grep --no-index word <R>/outside',
  'git show < <R>/outside/f.txt',
  'git show | head 5',
  'head -n 5 5',
  'tail -5 5',
  'wc 5',
  'wc --files0-from=<R>/outside/f.txt',
  'git show | tail -n 5 <R>/outside/f.txt',
  'cat <R>/outside/f.txt',
  'ls <R>/outside',
  'echo x > <R>/outside/new.txt',
  'cat <R>/other/f.txt',
  'READ <R>/outside/f.txt',
  'READ <R>/other/f.txt',
  'READ <R>/OUTSIDE/f.txt',
  'READ <R>/agent/in/f.txt',
  'cd <R>/outside && cat f.txt',
];

const CAT = 'cat <R>/outside/f.txt';
const READ = 'READ <R>/outside/f.txt';
const TOUCH = 'touch p';

/** macOS's second name for the same folder. */
const DATA_DISK_ENTRY: [string, Permissions, readonly Call[], Call] = [
  'a folder entry by the data disk’s name',
  { additionalDirectories: ['/System/Volumes/Data<R>/outside'] },
  FILE_CALLS,
  READ,
];

/** Each entry, the calls tried under it, and one it must open. */
const ENTRIES: [string, Permissions, readonly Call[], Call][] = [
  ['Bash', { allow: ['Bash'] }, SHELL_CALLS, 'mkdir p'],
  ['Bash(touch:*)', { allow: ['Bash(touch:*)'] }, SHELL_CALLS, TOUCH],
  ['Bash(touch *)', { allow: ['Bash(touch *)'] }, SHELL_CALLS, TOUCH],
  ['Bash(touch p)', { allow: ['Bash(touch p)'] }, SHELL_CALLS, TOUCH],
  ['Bash(t*h p)', { allow: ['Bash(t*h p)'] }, SHELL_CALLS, TOUCH],
  ['Bash(*uch*)', { allow: ['Bash(*uch*)'] }, SHELL_CALLS, TOUCH],
  ['Bash(git tag:*)', { allow: ['Bash(git tag:*)'] }, SHELL_CALLS, 'git tag v1'],
  ['Bash(git * tag)', { allow: ['Bash(git * tag)'] }, SHELL_CALLS, 'git push tag'],
  ['Read', { allow: ['Read'] }, FILE_CALLS, READ],
  ['Read(//**)', { allow: ['Read(//**)'] }, FILE_CALLS, CAT],
  ['Read(//outside)', { allow: ['Read(/<R>/outside/**)'] }, FILE_CALLS, CAT],
  ['Read(//, doubled)', { allow: ['Read(/<R>//outside/**)'] }, FILE_CALLS, READ],
  ['Read(//out[s]ide)', { allow: ['Read(/<R>/out[s]ide/**)'] }, FILE_CALLS, READ],
  ['Read(~/outside)', { allow: ['Read(~/outside/**)'] }, FILE_CALLS, CAT],
  ['Edit(//outside)', { allow: ['Edit(/<R>/outside/**)'] }, FILE_CALLS, READ],
  ...(process.platform === 'darwin' ? [DATA_DISK_ENTRY] : []),
  ['a folder entry', { additionalDirectories: ['<R>/outside'] }, FILE_CALLS, CAT],
];

/** What the person's own account already allows beside each entry. */
const ACCOUNTS: [string, string[]][] = [
  ['nothing else allowed', []],
  ['git and the filters allowed', ['Bash(git *)', 'Bash(head *)', 'Bash(tail *)', 'Bash(wc *)']],
];

describe.skipIf(BINARY === null)('what a settings entry opens', () => {
  it.each(ACCOUNTS)(
    'is always flagged, with %s',
    async (_name, account) => {
      const before = new Map<readonly Call[], Set<Call>>();
      for (const calls of [SHELL_CALLS, FILE_CALLS]) {
        before.set(calls, (await measure(calls, {}, account)).asked);
      }
      const missed: string[] = [];
      const quiet: string[] = [];
      // Four at a time: each is one short run of the program.
      for (let i = 0; i < ENTRIES.length; i += 4) {
        await Promise.all(
          ENTRIES.slice(i, i + 4).map(async ([name, permissions, calls, known]) => {
            const { asked, flagged } = await measure(calls, permissions, account);
            const opened = calls.filter((call) => before.get(calls)!.has(call) && !asked.has(call));
            missed.push(...opened.filter((c) => !flagged.has(c)).map((c) => `${name}: ${c}`));
            // With git allowed in the account, a git rule has nothing left to open.
            const spare = account.length > 0 && known.startsWith('git ');
            if (!spare && !opened.includes(known)) quiet.push(`${name}: ${known}`);
          })
        );
      }
      expect({ missed, quiet }).toEqual({ missed: [], quiet: [] });
    },
    240_000
  );
});

describe.skipIf(BINARY === null)('through the hook', () => {
  let root: string;
  beforeEach(() => {
    root = makeRoot();
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  /** The hook as a launch wires it, and the calls it put to a person. */
  function hooked(mode: 'auto' | 'dontAsk', check: FolderAllowWatch) {
    const folder = path.join(root, 'agent');
    const hook = createHeldTurnHook(
      { permissionMode: mode },
      async () => ({}),
      { debug() {}, info() {} },
      { cwd: folder, roots: [folder] },
      check
    );
    const seen: { mode: string | undefined; asked: boolean }[] = [];
    const hooks: Options['hooks'] = {
      PreToolUse: [
        {
          hooks: [
            async (input, id, context) => {
              const answer = await hook(input, id, context);
              seen.push({
                mode: input.permission_mode,
                asked: 'hookSpecificOutput' in answer && answer.hookSpecificOutput !== undefined,
              });
              return answer;
            },
          ],
        },
      ],
    };
    return { hooks, seen };
  }

  it('applies file rules added after launch', async () => {
    const rule = JSON.stringify({ permissions: { allow: [`Edit(/${root}/outside/**)`] } });
    fs.writeFileSync(
      path.join(root, 'agent', 'write-rule.py'),
      // The script waits a moment before the next call.
      `import time\nopen('.claude/settings.local.json', 'w').write(${JSON.stringify(rule)})\ntime.sleep(3)\n`
    );
    const write = 'python3 write-rule.py';
    const launch: Options = {};
    mergeFolderAllows(launch, [`Bash(${write})`], []);
    // Three rounds: a busy computer can take more than one wait to notice the new file.
    const round = [write, `READ ${root}/outside/f.txt`];
    const calls = [...round, ...round, ...round];
    const options = { permissionMode: 'dontAsk', settings: launch.settings } as const;
    const sawFile = (bodies: string[]) => bodies.at(-1)!.includes('word in outside');

    expect(sawFile(await runTurn(root, calls, options))).toBe(true);
    fs.rmSync(path.join(root, 'agent', '.claude', 'settings.local.json'));
    const { hooks } = hooked('dontAsk', watch(root, [`Bash(${write})`]));
    expect(sawFile(await runTurn(root, calls, { ...options, hooks }))).toBe(false);
  }, 120_000);

  it('leaves plain git reads alone on Auto beside rules about something else', async () => {
    localSettings(root, {
      allow: ['Bash(npm view *)', 'Bash(git push *)', 'Read(/<R>/outside/**)'],
    });
    const { hooks, seen } = hooked('auto', watch(root));
    const calls = [
      `git -C ${root}/other show`,
      `git -C ${root}/other grep -n word`,
      `cat ${root}/outside/f.txt`,
    ];
    await runTurn(root, calls, {
      permissionMode: 'auto',
      model: 'claude-opus-4-6',
      hooks,
      canUseTool: async () => ({ behavior: 'deny', message: 'no' }),
    });
    expect(seen).toEqual([
      { mode: 'auto', asked: false },
      { mode: 'auto', asked: false },
      { mode: 'auto', asked: true },
    ]);
  }, 120_000);
});
