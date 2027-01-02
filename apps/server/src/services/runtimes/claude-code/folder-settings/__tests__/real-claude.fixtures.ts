/**
 * The real bundled Claude Code, run against a fake model on 127.0.0.1 with a made-up key and
 * throwaway folders, for the tests that need its own permission decisions. Nothing here can spend
 * or reach the internet.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import {
  query,
  type Options,
  type Query,
  type SDKResultMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { resolveBundledClaudeBinary } from '../../sdk/sdk-utils.js';

/** The bundled binary, or `null` where this platform has none. */
export const BINARY = resolveBundledClaudeBinary();
/** Throwaway HOME roots (never one person's drive path), never the real account. */
export const TEST_HOMES = process.env.DORKOS_TEST_HOMES || os.tmpdir();
fs.mkdirSync(TEST_HOMES, { recursive: true });
export const PROBE = 'probe-file';
export const COMMAND = `touch ${PROBE}`;

/** One server-sent event. */
function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** The tool call the fake model makes: by default, the probe's `touch`. */
export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
}
export const PROBE_CALL: ToolCall = { name: 'Bash', input: { command: COMMAND } };
/** Every request body the fake model was sent, so a test can see what a tool result carried. */
export const MODEL_BODIES: string[] = [];

/** A streamed reply: these calls, or plain text when there are none. */
function reply(calls: readonly ToolCall[], id = 'toolu_probe'): string {
  const toolUse = calls.length > 0;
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
  const parts = toolUse
    ? calls.map(({ name, input }, i) => ({
        block: { type: 'tool_use', id: i === 0 ? id : `${id}_and_${i}`, name, input: {} },
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
      }))
    : [{ block: { type: 'text', text: '' }, delta: { type: 'text_delta', text: 'done' } }];
  return [
    sse('message_start', { type: 'message_start', message }),
    ...parts.flatMap(({ block, delta }, index) => [
      sse('content_block_start', { type: 'content_block_start', index, content_block: block }),
      sse('content_block_delta', { type: 'content_block_delta', index, delta }),
      sse('content_block_stop', { type: 'content_block_stop', index }),
    ]),
    sse('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: toolUse ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 1 },
    }),
    sse('message_stop', { type: 'message_stop' }),
  ].join('');
}

export interface FakeModel {
  url: string;
  close: () => Promise<void>;
}

/**
 * The fake model. It makes `calls` in order, one per reply (a list inside the list goes in one
 * reply), then ends the turn once every call's result is back. Non-message endpoints get 404.
 */
export function fakeModel(
  call: ToolCall | (ToolCall | ToolCall[])[] = PROBE_CALL
): Promise<FakeModel> {
  const calls = Array.isArray(call) ? call : [call];
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        MODEL_BODIES.push(body);
        if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'no' } })
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const next = calls.findIndex((_, i) => !body.includes(callId(i)));
        res.end(next === -1 ? reply([]) : reply([calls[next]!].flat(), callId(next)));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

/** The tool-use id of the fake model's `index`th call; the first is the probe's. */
function callId(index: number): string {
  return index === 0 ? 'toolu_probe' : `toolu_probe_${index}`;
}

/** Where one run stands. */
export interface ClaudeRun {
  cwd: string;
  home: string;
  configDir: string;
  modelUrl: string;
  /** What the person types. */
  prompt?: string;
  /** Handed the live process before it answers. */
  onQuery?: (live: Query) => void;
}

/** The options that keep a run on the fake model and in its throwaway folders. */
export function throwawayOptions(run: ClaudeRun): Options {
  return {
    cwd: run.cwd,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: run.home,
      CLAUDE_CONFIG_DIR: run.configDir,
      ANTHROPIC_BASE_URL: run.modelUrl,
      ANTHROPIC_API_KEY: 'fake-key-never-real',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_TELEMETRY: '1',
      DISABLE_ERROR_REPORTING: '1',
    },
    settingSources: ['local', 'project', 'user'],
    pathToClaudeCodeExecutable: BINARY!,
  };
}

/** Run one turn of the bundled Claude Code to its result, and wait for the process to end. */
export async function runClaude(
  run: ClaudeRun,
  extra: Partial<Options>
): Promise<SDKResultMessage | undefined> {
  let result: SDKResultMessage | undefined;
  const abort = new AbortController();
  let childClosed: Promise<void> | undefined;
  fs.mkdirSync(run.configDir, { recursive: true });
  const stream = query({
    prompt: run.prompt ?? 'run the probe',
    options: {
      ...throwawayOptions(run),
      ...extra,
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
  run.onQuery?.(stream);
  const deadline = setTimeout(() => abort.abort(), 45_000);
  try {
    for await (const message of stream) {
      if (message.type === 'result') {
        result = message;
        break;
      }
    }
  } catch {
    // Aborted, or the CLI gave up on the fake server.
  } finally {
    clearTimeout(deadline);
    abort.abort();
    stream.close();
    await childClosed;
  }
  return result;
}
