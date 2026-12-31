/**
 * @vitest-environment node
 *
 * RT-MEDIA-01 and RT-PERM-04 at the CLI boundary. A loopback server plays
 * the model. The bundled binary gets an empty home and no personal sign-in.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { query, type Options } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import { resolveBundledClaudeBinary } from '../../sdk/sdk-utils.js';
import { reply } from './repo-config-switches.fixtures.js';

const binary = resolveBundledClaudeBinary();
// Same 16 × 16 PNG as the room attachment fixture.
const png =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAW0lEQVR42pXSyQkAIAxE0V9EDrZibTZrKR4C4hpHCGiEh2ShluxhlpSgA9FMQDGYpS+DH7qh30TDmCiGJX8a9qfYcPw3MNyKuxmCDh4N8Zh2w3MXFoOycN9gNA29RqJJa2JrJgAAAABJRU5ErkJggg==';
const relative = '.dork/.temp/uploads/aa11cc22-room-mark.png';
const upload = `Please read the following uploaded file(s):\n- ${relative}\n\nDescribe the image.`;

interface Block {
  type: string;
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
  text?: string;
}

/** Ask once for a tool, then inspect its result on the next model request. */
async function probe(mode: 'default' | 'plan' | 'acceptEdits') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cli-probe-')));
  const cwd = path.join(root, 'project');
  const home = path.join(root, 'home');
  const account = path.join(root, 'account');
  const file = path.join(cwd, relative);
  const target = path.join(cwd, 'result.txt');
  const prompt = mode === 'default' ? upload : 'Write a note.';
  const call =
    mode === 'default'
      ? { name: 'Read', input: { file_path: file } }
      : { name: 'Write', input: { file_path: target, content: 'sample' } };
  const requests: string[] = [];
  const approvals: string[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
        res.writeHead(404).end();
        return;
      }
      requests.push(body);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(reply(requests.length === 1, call));
    });
  });
  const abort = new AbortController();
  const deadline = setTimeout(() => abort.abort(), 45000);
  let closed: Promise<void> | undefined;
  let stream: ReturnType<typeof query> | undefined;
  try {
    for (const dir of [home, account, path.dirname(file)]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, Buffer.from(png, 'base64'));
    await new Promise<void>((done, fail) =>
      server.once('error', fail).listen(0, '127.0.0.1', done)
    );
    const env = {
      PATH: process.env.PATH ?? '',
      HOME: home,
      CLAUDE_CONFIG_DIR: account,
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      ANTHROPIC_API_KEY: 'loopback-only',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_TELEMETRY: '1',
      DISABLE_ERROR_REPORTING: '1',
    };
    stream = query({
      prompt,
      options: {
        cwd,
        permissionMode: mode,
        env,
        settingSources: [],
        pathToClaudeCodeExecutable: binary!,
        abortController: abort,
        canUseTool: async (tool, input) => {
          approvals.push(tool);
          return tool === 'Read' && input.file_path === file
            ? { behavior: 'allow', updatedInput: input }
            : { behavior: 'deny', message: 'No approval' };
        },
        spawnClaudeCodeProcess: (opts) => {
          const child = spawn(opts.command, opts.args, {
            cwd: opts.cwd,
            env,
            stdio: ['pipe', 'pipe', 'pipe'],
            signal: opts.signal,
          });
          closed = new Promise<void>((done) => child.once('close', () => done()));
          return child as unknown as ReturnType<NonNullable<Options['spawnClaudeCodeProcess']>>;
        },
      },
    });
    let completed = false;
    let init: { mode: string; source: string } | undefined;
    for await (const message of stream) {
      if (message.type === 'system' && message.subtype === 'init') {
        init = { mode: message.permissionMode, source: message.apiKeySource };
      }
      if (message.type === 'result') {
        completed = message.subtype === 'success';
        break;
      }
    }
    expect(init).toEqual({ mode, source: 'ANTHROPIC_API_KEY' });
    expect(completed).toBe(true);
    expect(requests).toHaveLength(2);
    type Request = { messages: { role: string; content: string | Block[] }[] };
    const first = JSON.parse(requests[0]!) as Request;
    const user = first.messages.filter((m) => m.role === 'user').at(-1)?.content;
    const words =
      typeof user === 'string'
        ? user
        : user
            ?.filter((b) => b.type === 'text')
            .map((b) => b.text)
            .join('\n');
    expect(words).toContain(mode === 'default' ? `- ${relative}\n` : 'Write a note.');
    const { messages } = JSON.parse(requests[1]!) as Request;
    const result = messages
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .find((b) => b.type === 'tool_result' && b.tool_use_id === 'toolu_probe');
    expect(result).toBeDefined();
    return {
      result,
      approvals,
      written: fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : undefined,
    };
  } finally {
    clearTimeout(deadline);
    abort.abort();
    stream?.close();
    await closed;
    await new Promise<void>((done) => server.close(() => done()));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

describe.skipIf(binary === null)('Claude Code with a scripted model', () => {
  it('sends the saved PNG back on the matching Read call', async () => {
    const { result } = await probe('default');
    expect(result?.is_error).not.toBe(true);
    expect(result?.content).toContainEqual(
      expect.objectContaining({
        type: 'image',
        source: expect.objectContaining({ type: 'base64', media_type: 'image/png', data: png }),
      })
    );
  }, 60000);
  it('asks before writing in Plan mode and honors a refusal', async () => {
    const plan = await probe('plan');
    expect(plan.approvals).toEqual(['Write']);
    expect(plan.result?.is_error).toBe(true);
    expect(plan.written).toBeUndefined();
    const edit = await probe('acceptEdits');
    expect(edit.approvals).toEqual([]);
    expect(edit.written).toBe('sample');
  }, 120000);
});
