/**
 * Reading each chat's tokens from an account's transcripts (DOR-3590). Every
 * case writes a made-up account folder under a temp dir, so nothing here reads
 * a real transcript.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readAccountTranscriptTokens } from '../transcript-tokens.js';

const CHAT_A = '11111111-1111-4111-8111-111111111111';
const CHAT_B = '22222222-2222-4222-8222-222222222222';
const FROM = new Date('2026-12-01T10:00:00.000Z');
const TO = new Date('2026-12-01T15:00:00.000Z');

let account: string;

/** One assistant line, as Claude Code writes it. */
function assistant(id: string, at: string, usage: Record<string, number>): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: at,
    message: { id, role: 'assistant', content: [{ type: 'text', text: 'ok' }], usage },
  });
}

/** Write a transcript under the account's made-up project folder. */
function transcript(relative: string, lines: string[], mtime = TO): string {
  const file = path.join(account, 'projects', '-work-sample-app', relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.join('\n') + '\n');
  fs.utimesSync(file, mtime, mtime);
  return file;
}

beforeEach(() => {
  account = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-breakdown-'));
});
afterEach(() => fs.rmSync(account, { recursive: true, force: true }));

describe('readAccountTranscriptTokens', () => {
  it('counts a message once, though Claude writes it as several lines', async () => {
    const usage = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 300 };
    transcript(`${CHAT_A}.jsonl`, [
      assistant('msg_1', '2026-12-01T11:00:00.000Z', usage),
      assistant('msg_1', '2026-12-01T11:00:00.000Z', usage),
      JSON.stringify({
        type: 'user',
        timestamp: '2026-12-01T11:00:01.000Z',
        message: { content: 'hi' },
      }),
      assistant('msg_2', '2026-12-01T11:05:00.000Z', {
        input_tokens: 1,
        cache_creation_input_tokens: 4,
      }),
    ]);

    const tokens = await readAccountTranscriptTokens(account, FROM, TO);

    expect(tokens.get(CHAT_A)).toEqual({ input: 11, output: 20, cacheRead: 300, cacheWrite: 4 });
  });

  it('leaves out lines from before the window, and files not written since it began', async () => {
    transcript(`${CHAT_A}.jsonl`, [
      assistant('msg_old', '2026-12-01T09:59:59.000Z', { input_tokens: 500 }),
      assistant('msg_new', '2026-12-01T12:00:00.000Z', { input_tokens: 7 }),
    ]);
    // Written in the window's span but last touched before it: holds nothing from inside it.
    transcript(
      `${CHAT_B}.jsonl`,
      [assistant('msg_b', '2026-12-01T12:00:00.000Z', { input_tokens: 9 })],
      new Date('2026-12-01T09:00:00.000Z')
    );

    const tokens = await readAccountTranscriptTokens(account, FROM, TO);

    expect(tokens.get(CHAT_A)?.input).toBe(7);
    expect(tokens.has(CHAT_B)).toBe(false);
  });

  it("counts a subagent's transcript toward the chat whose folder holds it", async () => {
    transcript(`${CHAT_A}.jsonl`, [
      assistant('msg_1', '2026-12-01T11:00:00.000Z', { output_tokens: 5 }),
    ]);
    transcript(`${CHAT_A}/subagents/agent-a1b2c3.jsonl`, [
      assistant('msg_sub', '2026-12-01T11:01:00.000Z', { output_tokens: 6 }),
    ]);

    const tokens = await readAccountTranscriptTokens(account, FROM, TO);

    expect(tokens.get(CHAT_A)?.output).toBe(11);
    expect([...tokens.keys()]).toEqual([CHAT_A]);
  });

  it("counts a forked chat's copied lines once across the account", async () => {
    const line = assistant('msg_shared', '2026-12-01T11:00:00.000Z', { input_tokens: 40 });
    transcript(`${CHAT_A}.jsonl`, [line]);
    transcript(`${CHAT_B}.jsonl`, [
      line,
      assistant('msg_fork', '2026-12-01T11:30:00.000Z', { input_tokens: 2 }),
    ]);

    const tokens = await readAccountTranscriptTokens(account, FROM, TO);
    const inputs = [...tokens.values()].reduce((sum, t) => sum + t.input, 0);

    expect(inputs).toBe(42);
  });

  it('skips a broken line and a file that is not a chat, and answers empty with no projects folder', async () => {
    transcript(`${CHAT_A}.jsonl`, [
      '{"type":"assistant","usage" not json',
      assistant('msg_1', '2026-12-01T11:00:00.000Z', { input_tokens: 3 }),
    ]);
    transcript('notes.jsonl', [
      assistant('msg_x', '2026-12-01T11:00:00.000Z', { input_tokens: 99 }),
    ]);

    expect((await readAccountTranscriptTokens(account, FROM, TO)).get(CHAT_A)?.input).toBe(3);
    expect((await readAccountTranscriptTokens(account, FROM, TO)).size).toBe(1);
    expect((await readAccountTranscriptTokens(path.join(account, 'none'), FROM, TO)).size).toBe(0);
  });
});
