import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { creditsClaudeRoot } from '../../credits-root.js';
import { createClaudeOneShot, type ClaudeOneShotDeps } from '../one-shot-completion.js';

/** What the SDK's query hands back, as the one-shot reads it. */
type OneShotQuery = ReturnType<NonNullable<ClaudeOneShotDeps['queryFactory']>>;

/** A one-shot refusal, read by shape as its callers read it (`tidy-run.ts`). */
type OneShotRefusal = Error & { code: string };

let scratch: string;
let tmpRoot: string;
let accountRoot: string;
let agentPath: string;

beforeEach(async () => {
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'one-shot-test-'));
  tmpRoot = path.join(scratch, 'tmp');
  accountRoot = path.join(scratch, 'claude-account');
  agentPath = path.join(scratch, 'agent');
  for (const dir of [tmpRoot, accountRoot, agentPath]) await fs.mkdir(dir, { recursive: true });
});

afterEach(async () => {
  await fs.rm(scratch, { recursive: true, force: true });
});

const successResult = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: '{"keep":[]}',
  usage: {
    input_tokens: 100,
    cache_creation_input_tokens: 20,
    cache_read_input_tokens: 5,
    output_tokens: 7,
  },
} as unknown as SDKMessage;

const initMessage = {
  type: 'system',
  subtype: 'init',
  model: 'claude-test-model',
} as unknown as SDKMessage;

/** A fake SDK query that yields the given messages, or hangs until closed when given none. */
function fakeQuery(messages: SDKMessage[] | 'hang') {
  const calls: { prompt: string; options: Options }[] = [];
  const close = vi.fn();
  const queryFactory: NonNullable<ClaudeOneShotDeps['queryFactory']> = (params) => {
    calls.push(params);
    async function* run(): AsyncGenerator<SDKMessage> {
      if (messages === 'hang') await new Promise(() => undefined);
      else yield* messages;
    }
    const iterable = run();
    return Object.assign(iterable, { close }) as unknown as OneShotQuery;
  };
  return { queryFactory, calls, close };
}

function oneShotWith(fake: ReturnType<typeof fakeQuery>, root = accountRoot) {
  return createClaudeOneShot({
    queryFactory: fake.queryFactory,
    resolveAccountRoot: async () => root,
    binaryPath: '/fake/bin/claude',
    credentialEnv: async () => ({}),
    tmpRoot,
  });
}

describe('createClaudeOneShot', () => {
  it('runs with no tools, servers or settings in a fresh empty folder, and returns the answer', async () => {
    const fake = fakeQuery([initMessage, successResult]);
    const result = await oneShotWith(fake)({
      system: 'You tidy notes.',
      prompt: 'notes as data',
      account: 'claude3',
      agentPath,
      model: 'claude-test-model',
    });

    expect(result).toEqual({
      text: '{"keep":[]}',
      model: 'claude-test-model',
      inputTokens: 125,
      outputTokens: 7,
    });
    expect(fake.calls).toHaveLength(1);
    const { prompt, options } = fake.calls[0]!;
    expect(prompt).toBe('notes as data');
    expect(options).toMatchObject({
      systemPrompt: 'You tidy notes.',
      tools: [],
      mcpServers: {},
      strictMcpConfig: true,
      settingSources: [],
      plugins: [],
      skills: [],
      maxTurns: 1,
      persistSession: false,
      model: 'claude-test-model',
      pathToClaudeCodeExecutable: '/fake/bin/claude',
    });
    // The working folder was a new one under the temp root, never the agent's.
    expect(path.dirname(options.cwd!)).toBe(tmpRoot);
    expect(options.cwd).not.toBe(agentPath);
    expect(options.env).toMatchObject({
      CLAUDE_CONFIG_DIR: accountRoot,
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    });
    expect(fake.close).toHaveBeenCalledTimes(1);
    expect(await fs.readdir(tmpRoot)).toEqual([]);
  });

  it('sends the whole message as words', async () => {
    const fake = fakeQuery([successResult]);
    await oneShotWith(fake)({
      system: 's',
      prompt: '/notes: see @docs/plan.md\nask ana@example.com',
    });
    expect(fake.calls[0]!.prompt).toBe(
      '\u200b/notes: see \u200b@docs/plan.md\nask ana\u200b@example.com'
    );
  });

  it('stops at the timeout: aborts, closes the query and removes the folder', async () => {
    const fake = fakeQuery('hang');
    const call = oneShotWith(fake)({ system: 's', prompt: 'p', timeoutMs: 20 });

    const error = await call.catch((err: unknown) => err);
    expect(error).toMatchObject({ name: 'OneShotError', code: 'timeout' });
    expect(fake.calls[0]!.options.abortController!.signal.aborted).toBe(true);
    expect(fake.close).toHaveBeenCalledTimes(1);
    expect(await fs.readdir(tmpRoot)).toEqual([]);
  });

  it('refuses an agent on DorkOS credits before starting anything', async () => {
    const fake = fakeQuery([successResult]);
    const error = await oneShotWith(
      fake,
      creditsClaudeRoot()
    )({ system: 's', prompt: 'p' }).catch((err: unknown) => err);

    expect(error).toMatchObject({ name: 'OneShotError', code: 'credits-skipped' });
    expect(fake.calls).toHaveLength(0);
    expect(await fs.readdir(tmpRoot)).toEqual([]);
  });

  it('reports a failed model call in plain words and keeps the SDK detail on cause', async () => {
    const failed = {
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      errors: ['raw sdk failure text'],
    } as unknown as SDKMessage;
    const fake = fakeQuery([failed]);
    const error = (await oneShotWith(fake)({ system: 's', prompt: 'p' }).catch(
      (err: unknown) => err
    )) as OneShotRefusal;

    expect(error.code).toBe('failed');
    expect(error.message).toBe('The model call failed.');
    expect(error.message).not.toContain('raw sdk');
    expect(error.cause).toBe(failed);
    expect(fake.close).toHaveBeenCalledTimes(1);
  });
});
