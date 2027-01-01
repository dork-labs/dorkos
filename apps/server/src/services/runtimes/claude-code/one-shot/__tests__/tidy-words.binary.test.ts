/**
 * @vitest-environment node
 *
 * The memory tidy end to end: the real tidy and one-shot call on the bundled Claude Code, with a
 * fake model on 127.0.0.1, a made-up key and throwaway folders. The model gets the notes' words
 * and nothing else, and what is saved has no hidden mark in it.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { runMemoryTidy } from '../../../../memory/tidy/tidy-run.js';
import { BINARY, TEST_HOMES } from '../../folder-settings/__tests__/real-claude.fixtures.js';
import { createClaudeOneShot } from '../one-shot-completion.js';

const INSIDE = 'made-up-file-text';
const CLEAN = 'noted in a direct chat, 2026-12-01';
const OUTSIDE = "noted in a direct chat, while reading words DorkOS can't vouch for, 2026-12-01";

let root: string;
let server: http.Server;
let bodies: string[];
let answers: object[];

/** The model's answer as Claude Code streams it. */
function streamed(text: string): string {
  const event = (type: string, data: object) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const message = {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-4-5',
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
  return [
    event('message_start', { message }),
    event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
    event('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }),
    event('content_block_stop', { index: 0 }),
    event('message_delta', {
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 1 },
    }),
    event('message_stop', {}),
  ].join('');
}

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(TEST_HOMES, 'tidy-words-')));
  bodies = [];
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{"type":"error","error":{"type":"not_found_error","message":"no"}}');
        return;
      }
      const answer = answers[Math.min(bodies.length, answers.length - 1)];
      bodies.push(body);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(streamed(JSON.stringify(answer)));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  vi.stubEnv('DORK_HOME', path.join(root, 'dork'));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await new Promise((done) => server.close(done));
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** Tidy these notes and read back what was saved. */
async function tidy(lines: string[]) {
  const agent = { id: 'agent-wren', path: path.join(root, 'agents', 'wren') };
  const memory = path.join(agent.path, '.dork', 'MEMORY.md');
  fs.mkdirSync(path.dirname(memory), { recursive: true });
  fs.writeFileSync(memory, `## Notes\n\n${lines.join('\n')}\n`);
  const account = path.join(root, 'account');
  fs.mkdirSync(account);
  const { port } = server.address() as AddressInfo;
  const oneShot = createClaudeOneShot({
    resolveAccountRoot: async () => account,
    binaryPath: BINARY!,
    tmpRoot: root,
    // The app's own options; only where it calls, and with which made-up key, is replaced.
    queryFactory: ({ prompt, options }) =>
      query({
        prompt,
        options: {
          ...options,
          env: {
            PATH: process.env.PATH ?? '',
            HOME: root,
            CLAUDE_CONFIG_DIR: account,
            CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
            ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
            ANTHROPIC_API_KEY: 'fake-key-never-real',
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
            DISABLE_TELEMETRY: '1',
            DISABLE_ERROR_REPORTING: '1',
          },
        },
      }),
  });
  const run = await runMemoryTidy(agent, 'manual', false, async (req) => ({
    text: (await oneShot(req)).text,
  }));
  return { run, saved: fs.readFileSync(memory, 'utf8') };
}

/** A made-up file away from every folder the tidy uses. */
function madeUpFile(name: string): string {
  const file = path.join(root, 'elsewhere', name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${INSIDE}\n`);
  return file;
}

describe.skipIf(BINARY === null)('a tidy on the bundled Claude Code', () => {
  it.each([
    ['clean notes', CLEAN],
    ['notes saved beside outside words', OUTSIDE],
  ])(
    'sends only the words of %s, on both tries, and saves a plain @',
    async (_name, stamp) => {
      const file = madeUpFile('plan.md');
      // The first plan names one note twice, so the tidy asks again with what was wrong.
      answers = [
        { ops: [1, 2].map(() => ({ op: 'keep', id: 'm1' })) },
        { ops: [{ op: 'merge', ids: ['m1', 'm2'], text: `the plan in \u200b@${file} changes` }] },
      ];
      const { run, saved } = await tidy([
        `- the plan is in @${file} today (${stamp})`,
        `- the plan changes weekly (${stamp})`,
      ]);

      expect(run.outcome, run.summary).toBe('tidied');
      expect(bodies).toHaveLength(2);
      for (const body of bodies) {
        expect(body).toContain('the plan changes weekly');
        expect(body).not.toContain(INSIDE);
      }
      expect(saved).toBe(`## Notes\n\n- the plan in @${file} changes (${stamp})\n`);
    },
    60_000
  );

  it('sends only the words however a note writes the name', async () => {
    const spaced = madeUpFile('a plan.md');
    const file = madeUpFile('plan.md');
    answers = [{ ops: ['m1', 'm2', 'm3', 'm4'].map((id) => ({ op: 'keep', id })) }];
    const lines = [
      `- home: @~/elsewhere/plan.md (${CLEAN})`,
      `- quoted: @"${spaced}" (${CLEAN})`,
      `- after a full stop\u3002@${file} (${CLEAN})`,
      `- ask ana@example.com about @acme/kit (${CLEAN})`,
    ];
    const { saved } = await tidy(lines);

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('example.com about');
    expect(bodies[0]).not.toContain(INSIDE);
    expect(saved).toBe(`## Notes\n\n${lines.join('\n')}\n`);
  }, 60_000);
});
