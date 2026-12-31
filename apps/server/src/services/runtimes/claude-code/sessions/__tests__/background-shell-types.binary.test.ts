/**
 * @vitest-environment node
 *
 * What the real Claude Code program says about a background shell and a Monitor,
 * measured, because the warm-slot reclaim rests on both answers:
 *
 * - each is `local_bash` on the level frame, so a Monitor counts as a shell
 *   (`messaging/turn-liveness.ts`);
 * - a background `Bash` result names its task by the id the level frame uses, so
 *   a shell that waited in the load gate can be found again
 *   (`slot-wait/gated-shells.ts`).
 *
 * Nothing can spend or reach the internet: a fake HTTP server on 127.0.0.1 plays
 * the model, the key is made up, and `HOME` and `CLAUDE_CONFIG_DIR` point into a
 * throwaway folder outside the repo. Skipped where the SDK's bundled binary is
 * missing.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { resolveBundledClaudeBinary } from '../../sdk/sdk-utils.js';
import { hasGatedShell, noteGatedShell } from '../slot-wait/gated-shells.js';

const BINARY = resolveBundledClaudeBinary();

/** The two calls the fake model makes in one reply. */
const CALLS = [
  {
    id: 'toolu_shell',
    name: 'Bash',
    input: { command: 'sleep 60', description: 'a shell', run_in_background: true },
  },
  {
    id: 'toolu_monitor',
    name: 'Monitor',
    input: { command: 'sleep 61', description: 'a monitor', timeout_ms: 60_000 },
  },
];

/** One server-sent event. */
function sse(event: string, data: Record<string, unknown>): string {
  return `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`;
}

/** A streamed reply: both calls first, plain text after their results. */
function reply(callTools: boolean): string {
  const blocks = callTools
    ? CALLS.map(({ id, name, input }) => ({
        block: { type: 'tool_use', id, name, input: {} },
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
      }))
    : [{ block: { type: 'text', text: '' }, delta: { type: 'text_delta', text: 'started' } }];
  const message = {
    id: `msg_${callTools ? 1 : 2}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-4-5',
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
  return [
    sse('message_start', { message }),
    ...blocks.flatMap(({ block, delta }, index) => [
      sse('content_block_start', { index, content_block: block }),
      sse('content_block_delta', { index, delta }),
      sse('content_block_stop', { index }),
    ]),
    sse('message_delta', {
      delta: { stop_reason: callTools ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 1 },
    }),
    sse('message_stop', {}),
  ].join('');
}

let root: string;

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-shell-types-')));
  for (const dir of ['home', 'account', 'work']) fs.mkdirSync(path.join(root, dir));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!BINARY)('background shells as the real program reports them', () => {
  it('stamps a Monitor `local_bash`, and names a shell’s task in its result', async () => {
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
        res.end(reply(!body.includes('toolu_shell')));
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const { port } = server.address() as AddressInfo;
    let endInput!: () => void;
    const inputEnded = new Promise<void>((done) => (endInput = done));
    async function* input(): AsyncGenerator<SDKUserMessage> {
      yield {
        type: 'user',
        message: { role: 'user', content: 'start both' },
        parent_tool_use_id: null,
        session_id: '',
      };
      await inputEnded;
    }
    const session = {};
    /** Every background task the program named, by description. */
    const tasks = new Map<string, { id: string; type: string }>();
    const stream = query({
      prompt: input(),
      options: {
        cwd: path.join(root, 'work'),
        env: {
          PATH: process.env.PATH ?? '',
          HOME: path.join(root, 'home'),
          CLAUDE_CONFIG_DIR: path.join(root, 'account'),
          ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
          ANTHROPIC_API_KEY: 'fake-key-never-real',
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          DISABLE_TELEMETRY: '1',
          DISABLE_ERROR_REPORTING: '1',
        },
        permissionMode: 'bypassPermissions',
        allowDangerouslySkipPermissions: true,
        settingSources: [],
        pathToClaudeCodeExecutable: BINARY!,
        hooks: {
          PostToolUse: [
            {
              matcher: 'Bash',
              hooks: [
                async (done) => {
                  if (done.hook_event_name === 'PostToolUse') {
                    noteGatedShell(session, done.tool_response);
                  }
                  return {};
                },
              ],
            },
          ],
        },
      },
    });
    try {
      for await (const message of stream) {
        if (message.type === 'system' && message.subtype === 'background_tasks_changed') {
          for (const task of message.tasks) {
            tasks.set(task.description, { id: task.task_id, type: task.task_type });
          }
        }
        if (message.type === 'result') break;
      }
      expect(tasks.get('a monitor')?.type).toBe('local_bash');
      expect(tasks.get('a shell')?.type).toBe('local_bash');
      expect(hasGatedShell(session, [tasks.get('a shell')!.id])).toBe(true);
      expect(hasGatedShell(session, [tasks.get('a monitor')!.id])).toBe(false);
    } finally {
      endInput();
      stream.close();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }, 90_000);
});
