/**
 * @vitest-environment node
 *
 * DOR-3844, measured: does the real Claude Code program end the background
 * shells a chat started (a child and the grandchild it starts) when DorkOS
 * ends that program the way it does today? DorkOS spawns it without a process
 * group (`tracked-spawn.ts`) and ends it in `SessionPump.drain`: the open input
 * is closed, the program gets its grace, then the query is closed.
 *
 * Measured 2026-11-30 (evidence: DOR-3844): the program ends both, and also a
 * grandchild that left the shell's process group or was re-parented away; only
 * a true daemon (its own group AND re-parented) outlives it, which DorkOS does
 * not claim to own. This row keeps the first answer true across upgrades.
 *
 * Nothing can spend or reach the internet: a fake HTTP server on 127.0.0.1
 * plays the model, the key is made up, and `HOME` and `CLAUDE_CONFIG_DIR` point
 * into a throwaway folder outside the repo. Every process this starts is ended
 * by its own pid afterwards. Skipped where the SDK's bundled binary is missing.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { query, type Options, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { DRAIN_GRACE_MS } from '../session-pump-contract.js';
import { resolveBundledClaudeBinary } from '../../sdk/sdk-utils.js';

const BINARY = resolveBundledClaudeBinary();

/** One server-sent event. */
function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** A streamed reply: a background `Bash` call first, plain text after its result. */
function reply(toolUse: boolean, command: string): string {
  const message = {
    id: `msg_${toolUse ? 1 : 2}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-4-5',
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
  const block = toolUse
    ? { type: 'tool_use', id: 'toolu_shell', name: 'Bash', input: {} }
    : { type: 'text', text: '' };
  const delta = toolUse
    ? {
        type: 'input_json_delta',
        partial_json: JSON.stringify({
          command,
          description: 'start a watcher',
          run_in_background: true,
        }),
      }
    : { type: 'text_delta', text: 'started' };
  return [
    sse('message_start', { type: 'message_start', message }),
    sse('content_block_start', { type: 'content_block_start', index: 0, content_block: block }),
    sse('content_block_delta', { type: 'content_block_delta', index: 0, delta }),
    sse('content_block_stop', { type: 'content_block_stop', index: 0 }),
    sse('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: toolUse ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 1 },
    }),
    sse('message_stop', { type: 'message_stop' }),
  ].join('');
}

/** Whether a process this test started is still alive. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Read a pid file the shell wrote, waiting for it. */
async function pidFrom(file: string): Promise<number> {
  for (let i = 0; i < 100; i += 1) {
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
    if (/^\d+$/.test(text)) return Number(text);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`the shell never wrote ${file}`);
}

let root: string;
const started: number[] = [];

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dor3844-shells-')));
  for (const dir of ['home', 'account', 'work']) fs.mkdirSync(path.join(root, dir));
});

afterAll(() => {
  // Only what this test started, by its own pid.
  for (const pid of started) if (alive(pid)) process.kill(pid, 'SIGKILL');
  fs.rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!BINARY)('a chat background shell when DorkOS ends the program (DOR-3844)', () => {
  it('ends the shell’s child and the grandchild it started, with the program', async () => {
    const child = path.join(root, 'child.pid');
    const grand = path.join(root, 'grand.pid');
    // The background shell's own child writes its pid, starts a grandchild, then waits.
    const command = `sh -c 'echo $$ > ${child}; sleep 600 & echo $! > ${grand}; exec sleep 601'`;
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error' } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(reply(!body.includes('toolu_shell'), command));
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const { port } = server.address() as AddressInfo;
    const env = {
      PATH: process.env.PATH ?? '',
      HOME: path.join(root, 'home'),
      CLAUDE_CONFIG_DIR: path.join(root, 'account'),
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
      ANTHROPIC_API_KEY: 'fake-key-never-real',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_TELEMETRY: '1',
      DISABLE_ERROR_REPORTING: '1',
    };
    // Open input, the way a warm process runs.
    let endInput!: () => void;
    const inputEnded = new Promise<void>((done) => (endInput = done));
    async function* input(): AsyncGenerator<SDKUserMessage> {
      yield {
        type: 'user',
        message: { role: 'user', content: 'start the watcher' },
        parent_tool_use_id: null,
        session_id: '',
      };
      await inputEnded;
    }
    let programPid: number | undefined;
    let closed: Promise<void> | undefined;
    const stream = query({
      prompt: input(),
      options: {
        cwd: path.join(root, 'work'),
        env,
        permissionMode: 'bypassPermissions',
        allowDangerouslySkipPermissions: true,
        settingSources: [],
        pathToClaudeCodeExecutable: BINARY!,
        // As DorkOS spawns it (`tracked-spawn.ts`): no process group.
        spawnClaudeCodeProcess: (opts) => {
          const program = spawn(opts.command, opts.args, {
            cwd: opts.cwd,
            env: opts.env as NodeJS.ProcessEnv,
            signal: opts.signal,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
          });
          programPid = program.pid;
          if (program.pid !== undefined) started.push(program.pid);
          program.stderr?.on('data', () => undefined);
          closed = new Promise<void>((done) => program.once('close', () => done()));
          return program as unknown as ReturnType<NonNullable<Options['spawnClaudeCodeProcess']>>;
        },
      },
    });
    let turnDone!: () => void;
    const turn = new Promise<void>((done) => (turnDone = done));
    const consumed = (async () => {
      try {
        for await (const message of stream) if (message.type === 'result') turnDone();
      } catch {
        // Closed under it.
      }
    })();
    try {
      await turn;
      const childPid = await pidFrom(child);
      const grandPid = await pidFrom(grand);
      started.push(childPid, grandPid);
      expect([alive(childPid), alive(grandPid)]).toEqual([true, true]);
      // `SessionPump.drain`: input closed, the program's grace, then the query closed.
      endInput();
      await Promise.race([consumed, new Promise((done) => setTimeout(done, DRAIN_GRACE_MS))]);
      stream.close();
      await closed;
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      const after = {
        program: programPid !== undefined && alive(programPid),
        child: alive(childPid),
        grandchild: alive(grandPid),
      };
      expect(after.program).toBe(false);
      expect({ child: after.child, grandchild: after.grandchild }).toEqual({
        child: false,
        grandchild: false,
      });
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  }, 90_000);
});
