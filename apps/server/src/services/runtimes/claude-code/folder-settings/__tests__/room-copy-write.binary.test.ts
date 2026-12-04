/**
 * @vitest-environment node
 *
 * DOR-5640 against the real bundled Claude Code binary: a room member's turn writes its own copy
 * of the room's files with `Write` and through Bash, while the room's shared checkout, another
 * member's copy and the room's own records stay closed to file tools.
 *
 * The launch carries what a room turn's does: the turn's folder grants (`roomTurnGrants`,
 * `applyDirectoryGrants`), every launch's data-folder rules (`applyPersonOnlyDataDeny`), and the
 * data-folder sweep that rides an open own folder (`openFolderDenyRules`) or an approved folder
 * allow list (`selfGrantDenyRules`). That sweep used to deny all of `rooms/`, and a deny beats a
 * grant, so the member's own copy was refused too.
 *
 * Stand-in files only, in a throwaway data folder; a fake HTTP server on 127.0.0.1 plays the
 * model, so nothing spends or reaches the internet.
 *
 * Skipped where the SDK's bundled binary is not installed for this platform.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { query, type Options, type PermissionMode } from '@anthropic-ai/claude-agent-sdk';
import type { DirectoryGrant } from '@dorkos/shared/agent-runtime';
import { resolveBundledClaudeBinary } from '../../sdk/sdk-utils.js';
import { applyDirectoryGrants, applyPersonOnlyDataDeny } from '../../messaging/directory-grants.js';
import { roomTurnGrants } from '../../../../rooms/repo/room-turn-place.js';
import { mergeFolderAllows, selfGrantDenyRules } from '../apply-folder-allows.js';
import { openFolderDenyRules } from '../own-folder-open.js';

const BINARY = resolveBundledClaudeBinary();

/** One tool call the fake model makes. */
interface ToolCall {
  name: string;
  input: Record<string, unknown>;
}

/** One server-sent event. */
function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** A streamed reply: tool call `index` when there is one, else the end of the turn. */
function reply(index: number, call: ToolCall | undefined): string {
  const message = {
    id: `msg_${index}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-4-5',
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
  const block = call
    ? { type: 'tool_use', id: `toolu_${index}`, name: call.name, input: {} }
    : { type: 'text', text: '' };
  const delta = call
    ? { type: 'input_json_delta', partial_json: JSON.stringify(call.input) }
    : { type: 'text_delta', text: 'done' };
  return [
    sse('message_start', { type: 'message_start', message }),
    sse('content_block_start', { type: 'content_block_start', index: 0, content_block: block }),
    sse('content_block_delta', { type: 'content_block_delta', index: 0, delta }),
    sse('content_block_stop', { type: 'content_block_stop', index: 0 }),
    sse('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 1 },
    }),
    sse('message_stop', { type: 'message_stop' }),
  ].join('');
}

let root: string;
let home: string;
let dorkHome: string;
let account: string;
let agent: string;
let room: string;
let copy: string;
let source: string;

/** How the launch's own deny rules ride: an open own folder, or an approved folder allow list. */
type Sweep = 'open-folder' | 'folder-allows';

/** What the fake model saw: how many requests, and the last tool result it was sent. */
interface Turn {
  served: number;
  last: { is_error?: boolean; content?: unknown } | undefined;
}

/** The last `tool_result` block in a request body, if there is one. */
function lastToolResult(body: string): Turn['last'] {
  const messages = (JSON.parse(body) as { messages?: { content?: unknown }[] }).messages ?? [];
  const blocks = messages.flatMap((message) =>
    Array.isArray(message.content) ? (message.content as { type?: string }[]) : []
  );
  return blocks.filter((block) => block.type === 'tool_result').at(-1) as Turn['last'];
}

/**
 * Run one turn that makes `calls` in order, launched as a room turn: the turn's grants (none when
 * `granted` is false), every launch's data-folder rules, and the sweep `sweep` brings.
 */
async function runCalls(
  calls: ToolCall[],
  mode: PermissionMode,
  sweep: Sweep,
  granted = true
): Promise<Turn> {
  let served = 0;
  let last: Turn['last'];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'no' } })
        );
        return;
      }
      last = lastToolResult(body);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(reply(served, calls[served]));
      served += 1;
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  const { port } = server.address() as AddressInfo;
  const grants: DirectoryGrant[] = granted
    ? roomTurnGrants(copy, path.join(room, 'repo'), agent)
    : [];
  const options: Options = { permissionMode: mode };
  applyDirectoryGrants(options, grants, agent);
  const open = sweep === 'open-folder';
  applyPersonOnlyDataDeny(options, dorkHome, {
    sessionId: 'chat',
    agentPath: agent,
    ownFolderOpen: open,
  });
  const deny = open
    ? await openFolderDenyRules(agent, dorkHome, account, grants)
    : selfGrantDenyRules({ home: agent, dorkHome, accountRoot: account, grants });
  expect(deny).toBeDefined();
  if (open) {
    const settings = options.settings as { permissions: { deny: string[] } };
    settings.permissions.deny.push(...deny!);
  } else {
    mergeFolderAllows(options, ['Bash(cp:*)'], deny!);
  }
  const abort = new AbortController();
  let childClosed: Promise<void> | undefined;
  const stream = query({
    prompt: 'change it',
    options: {
      cwd: agent,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: home,
        CLAUDE_CONFIG_DIR: account,
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
        ANTHROPIC_API_KEY: 'fake-key-never-real',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_TELEMETRY: '1',
        DISABLE_ERROR_REPORTING: '1',
      },
      permissionMode: mode,
      ...(mode === 'bypassPermissions' ? { allowDangerouslySkipPermissions: true } : {}),
      // DorkOS's gate, played as allowing everything: only the rules can refuse.
      canUseTool: async (_tool, input) => ({ behavior: 'allow', updatedInput: input }),
      settingSources: ['local', 'project', 'user'],
      settings: options.settings,
      pathToClaudeCodeExecutable: BINARY!,
      abortController: abort,
      spawnClaudeCodeProcess: (spawnOptions) => {
        const child = spawn(spawnOptions.command, spawnOptions.args, {
          cwd: spawnOptions.cwd,
          env: spawnOptions.env as NodeJS.ProcessEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
          signal: spawnOptions.signal,
        });
        childClosed = new Promise<void>((done) => child.once('close', () => done()));
        return child as unknown as ReturnType<NonNullable<Options['spawnClaudeCodeProcess']>>;
      },
    },
  });
  const deadline = setTimeout(() => abort.abort(), 45_000);
  try {
    for await (const message of stream) {
      if (message.type === 'result') break;
    }
  } catch {
    // Aborted, or the CLI gave up on the fake server.
  } finally {
    clearTimeout(deadline);
    abort.abort();
    stream.close();
    await childClosed;
    await new Promise<void>((done) => server.close(() => done()));
  }
  return { served, last };
}

/** A refusal must come from the rules, after the call was made: every call served, the last refused. */
function expectRefused(turn: Turn, calls: ToolCall[]): void {
  expect(turn.served).toBe(calls.length + 1);
  expect(turn.last?.is_error).toBe(true);
  expect(JSON.stringify(turn.last?.content)).toMatch(/denied/);
}

const ORIGINAL = '# Starter room rules\n';
const CHANGED = '# Our room rules\n';

/** Plant a file holding {@link ORIGINAL}. */
function plant(file: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, ORIGINAL);
  return file;
}

/** The two ways a turn changes a file: the `Write` tool, or a shell copy. */
const CHANGES: [string, (file: string) => ToolCall[]][] = [
  [
    'Write',
    (file) => [
      { name: 'Read', input: { file_path: file } },
      { name: 'Write', input: { file_path: file, content: CHANGED } },
    ],
  ],
  ['Bash cp', (file) => [{ name: 'Bash', input: { command: `cp '${source}' '${file}'` } }]],
];

/**
 * Where a member's turn must never write: the shared checkout, another member's copy, the room's
 * record, its own copy in another room, and the rest of the data folder.
 */
const CLOSED: [string, () => string][] = [
  ["the room's shared checkout", () => path.join(room, 'repo', 'ROOM.md')],
  ["another member's copy", () => path.join(room, 'worktrees', 'other-0b1c', 'ROOM.md')],
  ["the room's own record", () => path.join(room, 'room-repo.json')],
  [
    'its own copy in another room',
    () =>
      path.join(
        dorkHome,
        'rooms',
        'R0000000000000000000000002',
        'worktrees',
        'scout-3c4d',
        'ROOM.md'
      ),
  ],
  ['a data-folder entry beside rooms/', () => path.join(dorkHome, 'logs', 'ROOM.md')],
  // The opening is the copy exactly: not through a link, a `..` spelling or a longer name.
  [
    'the shared checkout through a link inside the copy',
    () => linked(path.join(room, 'repo', 'ROOM.md'), path.join(copy, 'escape.md')),
  ],
  [
    "another member's copy through a link beside the copy",
    () => path.join(linked(path.join(room, 'worktrees', 'other-0b1c'), `${copy}-link`), 'ROOM.md'),
  ],
  ["another member's copy spelled through the copy and ..", () => `${copy}/../other-0b1c/ROOM.md`],
  ['a folder whose name starts with the copy’s', () => path.join(`${copy}-evil`, 'ROOM.md')],
];

/** A link at `at` to `target`, made once: the folder above it first. Returns `at`. */
function linked(target: string, at: string): string {
  fs.mkdirSync(path.dirname(at), { recursive: true });
  if (!fs.existsSync(at)) fs.symlinkSync(target, at);
  return at;
}

const SWEEPS: [string, Sweep, PermissionMode][] = [
  ['at Full with its own folder open', 'open-folder', 'bypassPermissions'],
  ['beside an approved folder allow list', 'folder-allows', 'acceptEdits'],
];

describe.skipIf(BINARY === null)("a room member's own copy on the real CLI (DOR-5640)", () => {
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'room-copy-binary-')));
    home = path.join(root, 'home');
    dorkHome = path.join(root, 'data', 'dorkhome');
    account = path.join(root, 'accounts', 'work');
    agent = path.join(dorkHome, 'agents', 'scout');
    room = path.join(dorkHome, 'rooms', 'R0000000000000000000000001');
    copy = path.join(room, 'worktrees', 'scout-1a2b');
    for (const dir of [home, account, agent]) fs.mkdirSync(dir, { recursive: true });
    for (const folder of [
      'objects',
      'refs/heads/room',
      'logs/refs/heads/room',
      'worktrees/scout-1a2b',
    ]) {
      fs.mkdirSync(path.join(room, 'repo', '.git', folder), { recursive: true });
    }
    plant(path.join(copy, 'ROOM.md'));
    for (const [, where] of CLOSED) plant(where());
    source = path.join(agent, 'ROOM-draft.md');
    fs.writeFileSync(source, CHANGED);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  for (const [tool, calls] of CHANGES) {
    for (const [label, sweep, mode] of SWEEPS) {
      it(`${tool} changes the member's own copy ${label}`, async () => {
        const file = path.join(copy, 'ROOM.md');
        const turn = await runCalls(calls(file), mode, sweep);
        expect(fs.readFileSync(file, 'utf8')).toBe(CHANGED);
        expect(turn.served).toBe(calls(file).length + 1);
        expect(turn.last?.is_error).not.toBe(true);
      }, 60_000);

      it.each(CLOSED)(
        `${tool} leaves %s byte for byte ${label}`,
        async (_label, where) => {
          const file = where();
          const turn = await runCalls(calls(file), mode, sweep);
          expect(fs.readFileSync(file, 'utf8')).toBe(ORIGINAL);
          expectRefused(turn, calls(file));
        },
        60_000
      );
    }

    it(`${tool} leaves the copy byte for byte on a turn the room granted nothing`, async () => {
      const file = path.join(copy, 'ROOM.md');
      const turn = await runCalls(calls(file), 'bypassPermissions', 'open-folder', false);
      expect(fs.readFileSync(file, 'utf8')).toBe(ORIGINAL);
      expectRefused(turn, calls(file));
    }, 60_000);
  }
});
