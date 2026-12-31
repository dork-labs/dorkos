/**
 * A chat that opens with a helper skill (`context: fork`, run as `/name`).
 *
 * Claude Code holds `system/init` back until the skill's helper finishes, so a slow one used to
 * run out the start timer, and a card its helper raised had no open turn to show it. The frames
 * below are the ones the real program writes; `command-helper.binary.test.ts` pins them.
 *
 * @module services/runtimes/claude-code/sessions/__tests__/command-helper-start
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { logger } from '../../../../../lib/logger.js';
import { crashResult } from '../diagnostics/session-crash-result.js';
import { SessionPump } from '../session-pump.js';
import type { SessionPumpOptions } from '../session-pump-contract.js';
import { FakeQuery, initMessage, taskStartedMessage } from './fake-pump-query.js';
import { CWD, resultMessage } from './session-turn-windows/session-turn-windows.fixtures.js';
import { SESSION_ID, warmSession } from './session-turn-windows/asks.fixtures.js';
import { HELPER_AGENT } from './session-turn-windows/helper-frames.fixtures.js';

/** Short enough to wait out for real. */
const START_LIMIT_MS = 40;
const pastTheLimit = () => new Promise((done) => setTimeout(done, START_LIMIT_MS * 3));

/** What the program writes when `/name` starts the skill's helper: no tool call to name. */
const commandHelperStarted = taskStartedMessage(HELPER_AGENT, false);

/** The skill's answer: one complete message, marked as a command's. */
const commandAnswer = {
  type: 'assistant',
  message: {
    role: 'assistant',
    model: '<synthetic>',
    content: [{ type: 'text', text: 'all done' }],
  },
  local_command_source: '<local-command-stdout>all done</local-command-stdout>',
  parent_tool_use_id: null,
  uuid: 'answer-1',
  session_id: 'sess-1',
} as unknown as SDKMessage;

afterEach(() => vi.restoreAllMocks());

/**
 * A pump on a stand-in program, with a short start limit.
 *
 * @param firstFrames - What each launch writes first, in launch order. Written as it launches, so
 *   the short limit never races the test.
 * @param opts - Pump options to change
 */
function startedPump(
  firstFrames: readonly (SDKMessage | undefined)[],
  opts: Partial<SessionPumpOptions> = {}
) {
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const queries: FakeQuery[] = [];
  const launch = vi.fn(() => {
    const query = new FakeQuery();
    const first = firstFrames[queries.length];
    if (first) query.emit(first);
    queries.push(query);
    return query;
  });
  const onCrash = vi.fn();
  const pump = new SessionPump({
    sessionId: 'helper-skill',
    launch,
    onCrash,
    initTimeoutMs: START_LIMIT_MS,
    drainGraceMs: 5,
    ...opts,
  });
  return { pump, live: () => queries.at(-1)!, launch, onCrash };
}

describe('the start timer and a helper skill', () => {
  it('counts the skill’s helper starting as a start, and launches once', async () => {
    const { pump, live, launch, onCrash } = startedPump([commandHelperStarted]);
    await pump.dispatch([{ content: '/slow', messageId: 'm1' }]);
    expect(pump.state).toBe('running');
    await pastTheLimit();
    expect(onCrash).not.toHaveBeenCalled();
    // `init` comes at the end, and still brings what the program can do.
    live().emit(initMessage(['interrupt_receipt_v1']));
    await vi.waitFor(() => expect(pump.supports('interrupt_receipt_v1')).toBe(true));
    expect(pump.state).toBe('running');
    expect(launch).toHaveBeenCalledTimes(1);
    await pump.teardown('stop');
  });

  it('counts it again after the chat’s program restarted', async () => {
    const { pump, live, launch, onCrash } = startedPump([initMessage(), commandHelperStarted]);
    await pump.dispatch([{ content: 'hello', messageId: 'm1' }]);
    live().failStream(new Error('gone'));
    await vi.waitFor(() => expect(pump.state).toBe('crashed'));

    await pump.dispatch([{ content: '/slow', messageId: 'm2' }]);
    await pastTheLimit();
    expect(pump.state).toBe('running');
    expect(onCrash).toHaveBeenCalledTimes(1);
    expect(launch).toHaveBeenCalledTimes(2);
    await pump.teardown('stop');
  });

  it.each([
    ['nothing at all', undefined],
    [
      'only a helper the model started',
      { ...taskStartedMessage('task-1', false), tool_use_id: 'toolu_1' } as unknown as SDKMessage,
    ],
    ['only a background task', taskStartedMessage('task-1', true)],
  ])('still ends a start that writes %s, and promises no retry', async (_what, frame) => {
    const { pump, live, onCrash } = startedPump([frame]);
    const sent = pump.dispatch([{ content: '/slow', messageId: 'm1' }]);
    await expect(sent).rejects.toThrow('The agent took too long to start. Try again.');
    expect(live().closed).toBe(1);
    expect(crashResult(onCrash.mock.calls[0]![0])).toMatchObject({
      errors: ['The agent took too long to start. Try again.'],
    });
  });

  it('says the agent needed an OK when a start ends with one waiting', async () => {
    let waiting = false;
    const { pump } = startedPump([], { hasPendingInteraction: () => waiting });
    const sent = pump.dispatch([{ content: '/slow', messageId: 'm1' }]);
    waiting = true;
    await expect(sent).rejects.toThrow(
      'The agent needed your OK, but DorkOS couldn’t ask. Try again.'
    );
  });
});

describe('a card a helper skill raises in a new chat', () => {
  it('shows before the program reports itself, and a yes runs the command', async () => {
    const chat = warmSession();
    const sent = chat.windows.dispatch([{ content: '/slow', messageId: 'm1' }], CWD);
    await vi.waitFor(() => expect(chat.live()).toBeDefined());
    chat.live().emit(commandHelperStarted);
    const ask = chat.helperAsks();
    await chat.cardShown(ask.toolUseId);
    expect(chat.projector.hasPendingInteractions()).toBe(true);

    expect(chat.store.approveTool(SESSION_ID, ask.toolUseId, true)).toBe(true);
    await expect(ask.answer).resolves.toMatchObject({ behavior: 'allow' });

    await sent;
    await chat.emitAll([initMessage(), commandAnswer, resultMessage('m1')]);
    await vi.waitFor(() => expect(chat.windows.openWindow).toBeUndefined());
    await Promise.all(chat.projected);
    const events = chat.streamEvents[0]!;
    expect(events).toContainEqual({ type: 'text_delta', data: { text: 'all done' } });
    expect(events.filter((event) => event.type === 'error')).toEqual([]);
  });

  it('goes away when the turn is stopped before the program reports itself', async () => {
    const chat = warmSession();
    const sent = chat.windows.dispatch([{ content: '/slow', messageId: 'm1' }], CWD);
    await vi.waitFor(() => expect(chat.live()).toBeDefined());
    chat.live().emit(commandHelperStarted);
    await sent;
    const stop = new AbortController();
    const answer = chat.canUseTool(
      'Bash',
      { command: 'touch made-up' },
      {
        signal: stop.signal,
        toolUseID: 'toolu-card',
        agentID: HELPER_AGENT,
      }
    );
    await chat.cardShown('toolu-card');
    stop.abort();
    await expect(answer).resolves.toMatchObject({ behavior: 'deny' });
    expect(chat.session.pendingInteractions.size).toBe(0);
    expect(chat.store.approveTool(SESSION_ID, 'toolu-card', true)).toBe(false);
    await chat.pump.teardown('stop');
  });
});
