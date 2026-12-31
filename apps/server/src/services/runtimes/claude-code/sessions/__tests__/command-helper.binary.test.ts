/**
 * @vitest-environment node
 *
 * A chat that opens with a helper skill (`context: fork`, run as `/name`), on the real bundled Claude
 * Code. It pins the frames DorkOS reads for one, which the SDK ships without describing, and runs one
 * past the start limit through the real pump, turn stream and card.
 *
 * Nothing here can spend or reach the internet: see `real-claude.fixtures.ts`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { query, type HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BINARY,
  fakeModel,
  PROBE,
  TEST_HOMES,
  throwawayOptions,
  type FakeModel,
} from '../../folder-settings/__tests__/real-claude.fixtures.js';
import { parseTranscript } from './parse-transcript.js';
import { SESSION_ID, warmSession } from './session-turn-windows/asks.fixtures.js';
import { CWD } from './session-turn-windows/session-turn-windows.fixtures.js';

/** Long enough for a busy computer to start the program, and short enough to wait out. */
const START_LIMIT_MS = 10_000;
/** Neither Default nor Accept edits runs this by itself. */
const COMMAND = `ln -s nowhere ${PROBE}`;

let root: string;
let folder: string;
let model: FakeModel;

beforeEach(async () => {
  model = await fakeModel({ name: 'Bash', input: { command: COMMAND } });
  root = fs.realpathSync(fs.mkdtempSync(path.join(TEST_HOMES, 'command-helper-binary-')));
  folder = path.join(root, 'work');
  const skill = path.join(folder, '.claude', 'skills', 'made-up');
  fs.mkdirSync(skill, { recursive: true });
  fs.mkdirSync(path.join(root, 'account'));
  const front = ['name: made-up', 'description: A made-up skill', 'context: fork'];
  fs.writeFileSync(path.join(skill, 'SKILL.md'), ['---', ...front, '---', 'Run it.'].join('\n'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await model.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** Whether the command ran; its link points nowhere. */
const linked = () => fs.readdirSync(folder).includes(PROBE);

/** The chat as DorkOS reads it back from the file the program wrote. */
function reloaded() {
  const projects = path.join(root, 'account', 'projects');
  const [file] = fs
    .readdirSync(projects, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.jsonl') && !name.includes('subagents'));
  const lines = fs.readFileSync(path.join(projects, file!), 'utf8').split('\n');
  return parseTranscript(lines.filter(Boolean));
}

/** A warm chat on the real program, whose tool calls go through `hook` first. */
function realChat(hook?: HookCallback) {
  const launch = vi.fn((input: { prompt: Parameters<typeof query>[0]['prompt'] }) =>
    query({
      prompt: input.prompt,
      options: {
        ...throwawayOptions({
          cwd: folder,
          home: root,
          configDir: path.join(root, 'account'),
          modelUrl: model.url,
        }),
        permissionMode: 'default',
        includePartialMessages: true,
        ...(hook ? { hooks: { PreToolUse: [{ hooks: [hook], timeout: 60 }] } } : {}),
      },
    })
  );
  const chat = warmSession({ launch: launch as never, initTimeoutMs: START_LIMIT_MS });
  return { chat, launch };
}

/** Send one message and wait for its turn to end. */
async function turn({ chat }: ReturnType<typeof realChat>, content: string, messageId: string) {
  const before = chat.streamEvents.length;
  await chat.windows.dispatch([{ content, messageId }], CWD);
  await vi.waitFor(() => expect(chat.windows.openWindow).toBeUndefined(), { timeout: 40_000 });
  await Promise.all(chat.projected);
  return chat.streamEvents.slice(before).flat();
}

/** Send the skill, with each of its calls held for a card as DorkOS holds one, until the card shows. */
async function heldCard() {
  const held: HookCallback = async (input, _id, { signal }) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const said = await run.chat.canUseTool(input.tool_name, input.tool_input as never, {
      signal,
      toolUseID: input.tool_use_id,
      agentID: input.agent_id,
    });
    const permissionDecision = said?.behavior === 'allow' ? 'allow' : 'deny';
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision } };
  };
  const run = realChat(held);
  const ended = turn(run, '/made-up', 'm1');
  await vi.waitFor(() => expect(run.chat.session.pendingInteractions.size).toBe(1), {
    timeout: START_LIMIT_MS,
  });
  const card = [...run.chat.session.pendingInteractions.keys()][0]!;
  await run.chat.cardShown(card);
  return { run, ended, card };
}

describe.skipIf(BINARY === null)('a helper skill, on the real Claude Code', () => {
  it('runs past the start limit when a person takes that long to say yes', async () => {
    const startedAt = Date.now();
    const { run, ended, card } = await heldCard();
    await new Promise((done) => setTimeout(done, START_LIMIT_MS + 500 - (Date.now() - startedAt)));
    expect(linked()).toBe(false);
    expect(run.chat.store.approveTool(SESSION_ID, card, true)).toBe(true);

    const events = await ended;
    expect(linked()).toBe(true);
    expect(events.filter((event) => event.type === 'error')).toEqual([]);
    expect(events).toContainEqual({ type: 'text_delta', data: { text: 'done' } });
    expect(run.launch).toHaveBeenCalledTimes(1);
    await run.chat.pump.teardown('stop');
  }, 90_000);

  it('takes its card away when the person presses Stop, and a late yes runs nothing', async () => {
    const { run, ended, card } = await heldCard();
    // The Stop every door ends in; the program has only said the helper started.
    const program = run.launch.mock.results[0]!.value as ReturnType<typeof query>;
    const stopped = await run.chat.store.interruptGivenQuery(SESSION_ID, program);
    expect(stopped.outcome).toBe('acked');
    await ended;
    expect(run.chat.session.pendingInteractions.size).toBe(0);
    expect(run.chat.projector.hasPendingInteractions()).toBe(false);
    expect(run.chat.store.approveTool(SESSION_ID, card, true)).toBe(false);
    await run.chat.pump.teardown('stop');
    expect(linked()).toBe(false);
  }, 90_000);

  it('ends with its answer and no error, twice in one chat', async () => {
    const run = realChat();
    for (const id of ['m1', 'm2']) {
      const events = await turn(run, '/made-up', id);
      expect(events).toContainEqual({ type: 'text_delta', data: { text: 'done' } });
      expect(events.filter((event) => event.type === 'error')).toEqual([]);
    }
    expect(run.launch).toHaveBeenCalledTimes(1);
    await run.chat.pump.teardown('stop');
    // Reopened later, the chat reads the same answer from the program's own file.
    const answers = reloaded().filter((said) => said.messageType === 'local_command_output');
    expect(answers.map((said) => said.content)).toEqual(['done', 'done']);
  }, 90_000);

  it.each(['/cost', '/context'])(
    'shows the answer to %s, with no error',
    async (command) => {
      const run = realChat();
      const events = await turn(run, command, 'm1');
      expect(events.filter((event) => event.type === 'text_delta')).toHaveLength(1);
      expect(events.filter((event) => event.type === 'error')).toEqual([]);
      await run.chat.pump.teardown('stop');
    },
    90_000
  );
});
