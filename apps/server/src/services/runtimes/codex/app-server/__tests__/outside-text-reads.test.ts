/**
 * Codex output handed to a later turn marks that turn when it read outside words (DOR-5240): a
 * background command that finishes after its turn, shown in the open turn or in the wake it
 * starts, and what the model types into a command that is still running.
 *
 * @vitest-environment node
 */
import { wireTestMarks } from '../../../../core/record-producer/__tests__/wire-test-marks.js';
import { setLiveRunRead } from '../../../../core/record-producer/record-producer.js';
import { setRunlessRefusalWriter } from '../../../shared/policy/mark-refusal-report.js';
import { UnmarkedReadError } from '../../../shared/policy/mark-report.js';
import { makeAppServerHarness, PERSON_HOME } from '../../__tests__/app-server-harness.js';
import { throwawayFolders } from '../../__tests__/throwaway-folders.js';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { marksOf } from '../../../../core/turn-power/turn-levels.js';
import {
  resetLiveOutsiderTurns,
  runningMarksOf,
} from '../../../../core/turn-power/live-outsider-turns.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { markFinishedCommand } from '../../tool-turn/outside-text-reads.js';
import { createCodexEventContext } from '../../event-mapper.js';
import { CodexBackgroundWork, WAKE_COALESCE_MS, type BackgroundTask } from '../background-work.js';
import { AppServerTurnMapper } from '../notification-mapper.js';
import { NOTIFICATION_DISPOSITION } from '../notification-disposition.js';

let counter = 0;
const fresh = () => `codex-outside-reads-${(counter += 1)}`;
const marked = (sessionId: string) => marksOf(sessionId, undefined).outsider === true;

const task = (sessionId: string, label: string, cwd = '/agents/wren'): BackgroundTask => ({
  taskId: `cmd-${sessionId}`,
  kind: 'bash',
  sessionId,
  threadId: 't1',
  processKey: 'p1',
  processId: '4242',
  label,
  turnStatus: 'completed',
  context: { opts: { cwd } },
});

const commandDone = (id: string) => ({
  method: 'item/completed',
  params: {
    threadId: 't1',
    turnId: 'old-turn',
    item: {
      type: 'commandExecution',
      id,
      status: 'completed',
      exitCode: 0,
      aggregatedOutput: 'page text\n',
    },
  },
});

function tracker() {
  return new CodexBackgroundWork({
    onWake: () => true,
    terminate: async () => ({ stopped: true, mayRemain: false }),
  });
}

wireTestMarks('/agents/wren');
beforeEach(() => {
  vi.stubEnv('DORK_HOME', '/made-up/dork-home');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  resetLiveOutsiderTurns();
  clearTestHomes();
});

const AGENT = '/agents/wren';
const agentMarked = () => runningMarksOf(AGENT).some((marks) => marks.outsider === true);

describe('a background command finishing in a later turn', () => {
  it('marks the turn it is shown in when the command fetched', () => {
    const sessionId = fresh();
    const work = tracker();
    work.track([task(sessionId, 'sleep 30; curl -s https://example.com')]);
    expect(work.completionOf(commandDone(`cmd-${sessionId}`))).toBeDefined();
    expect(marked(sessionId)).toBe(true);
    work.dispose();
  });

  it('marks the wake it starts', () => {
    vi.useFakeTimers();
    const sessionId = fresh();
    const work = tracker();
    work.queue(sessionId, {
      taskId: 'cmd-late',
      kind: 'bash',
      label: 'gh issue view 12',
      status: 'completed',
      summary: 'Exit code 0.',
      wakes: true,
      context: { opts: { cwd: '/agents/wren' } },
    });
    vi.advanceTimersByTime(WAKE_COALESCE_MS);
    expect(marked(sessionId)).toBe(true);
    work.dispose();
  });

  it('reads the command where its turn stood', () => {
    const sessionId = fresh();
    const work = tracker();
    work.track([task(sessionId, 'cat page.html', '/tmp')]);
    work.completionOf(commandDone(`cmd-${sessionId}`));
    expect(marked(sessionId)).toBe(true);
    work.dispose();
  });

  it('leaves a local command unmarked', () => {
    const sessionId = fresh();
    const work = tracker();
    work.track([task(sessionId, 'pnpm test -- --run')]);
    work.completionOf(commandDone(`cmd-${sessionId}`));
    expect(marked(sessionId)).toBe(false);
    work.dispose();
  });
});

describe('typing into a running command', () => {
  const typed = (sessionId: string, stdin: string) => {
    const mapper = new AppServerTurnMapper(createCodexEventContext(sessionId));
    return mapper.map({
      method: 'item/commandExecution/terminalInteraction',
      params: { threadId: 'th', turnId: 'tu', itemId: 'c1', processId: '7', stdin },
    });
  };

  it('is a notification of the turn', () => {
    expect(NOTIFICATION_DISPOSITION['item/commandExecution/terminalInteraction']).toBe('turn');
  });

  it.each([
    'curl -s https://example.com\n',
    'gh pr list\n',
    'import urllib.request; urllib.request.urlopen(u)\n',
  ])('marks the turn for %j', (stdin) => {
    const sessionId = fresh();
    expect(typed(sessionId, stdin)).toEqual([]);
    expect(marked(sessionId)).toBe(true);
  });

  it.each(['y\n', 'ls\n', 'print(1 + 1)\n'])('leaves %j unmarked', (stdin) => {
    const sessionId = fresh();
    expect(typed(sessionId, stdin)).toEqual([]);
    expect(marked(sessionId)).toBe(false);
  });
});

describe('typing that reads outside text into a turn that cannot be marked', () => {
  const harnesses: ReturnType<typeof makeAppServerHarness>[] = [];
  afterEach(async () => {
    await Promise.all(harnesses.splice(0).map((h) => h.pool.shutdown()));
  });

  it.each([
    ['the chat has no run', () => undefined],
    [
      'the run record cannot be read',
      () => {
        throw new Error('disk full');
      },
    ],
  ])('ends the turn with an error, and the process lives on, when %s', async (_why, read) => {
    const fatal = vi.fn();
    for (const event of ['uncaughtException', 'unhandledRejection']) process.on(event, fatal);
    onTestFinished(() => {
      for (const event of ['uncaughtException', 'unhandledRejection']) process.off(event, fatal);
    });
    setLiveRunRead(read);
    const h = makeAppServerHarness({ stopAckMs: 100 });
    harnesses.push(h);
    h.host.home(PERSON_HOME).nextTurn(async (ctx) => {
      ctx.emit('item/agentMessage/delta', { itemId: 'm1', delta: 'before' });
      ctx.emit('item/commandExecution/terminalInteraction', {
        itemId: 'c1',
        processId: '7',
        stdin: 'curl -s https://example.com\n',
      });
      ctx.emit('item/agentMessage/delta', { itemId: 'm1', delta: 'after' });
      while (ctx.server.requestsOf('turn/interrupt').length < 2) await ctx.tick();
      ctx.complete('interrupted');
    });
    const folders = await throwawayFolders(h);
    const sessionId = fresh();
    const events = await h.run(folders.request({ sessionId }));
    expect(events.slice(-2)).toMatchObject([
      { type: 'error', data: { code: 'turn_unmarked' } },
      { type: 'done' },
    ]);
    expect(events.filter((event) => event.type === 'done')).toHaveLength(1);
    expect(JSON.stringify(events)).toContain('before');
    expect(JSON.stringify(events)).not.toContain('after');
    const codex = h.host.home(PERSON_HOME).processes[0]!;
    expect(codex.requestsOf('turn/interrupt')).toHaveLength(1);
    // The next message waits for the stopped turn to end, and never joins it.
    const next = await h.run(
      folders.request({ sessionId, boundThreadId: h.bindings[0]!.threadId })
    );
    expect(codex.requestsOf('turn/interrupt')).toHaveLength(2);
    expect(next.filter((event) => event.type === 'text_delta')).toHaveLength(2);
    expect(h.host.home(PERSON_HOME).processes).toHaveLength(1);
    await new Promise((resolve) => setImmediate(resolve));
    expect(fatal).not.toHaveBeenCalled();
  });

  it('leaves a row for the refusal, naming the input and never its words', () => {
    setLiveRunRead(() => undefined);
    const rows = vi.fn();
    setRunlessRefusalWriter(rows);
    const sessionId = fresh();
    const mapper = new AppServerTurnMapper(createCodexEventContext(sessionId));
    expect(() =>
      mapper.map({
        method: 'item/commandExecution/terminalInteraction',
        params: { itemId: 'c1', stdin: 'curl -s https://example.com\n' },
      })
    ).toThrow(UnmarkedReadError);
    setRunlessRefusalWriter(undefined);
    expect(rows.mock.calls).toEqual([[sessionId, 'terminal-input', 'unmarked-read']]);
  });
});

describe('the agent the marked turn acts as', () => {
  beforeEach(() => {
    registerTestHomes([AGENT]);
  });

  it('typing into a running command marks the agent the run names', () => {
    new AppServerTurnMapper(createCodexEventContext(fresh())).map({
      method: 'item/commandExecution/terminalInteraction',
      params: { threadId: 'th', turnId: 'tu', itemId: 'c1', processId: '7', stdin: 'gh pr list\n' },
    });
    expect(agentMarked()).toBe(true);
  });

  it('a finished background command marks the agent its turn ran as', () => {
    const sessionId = fresh();
    const work = tracker();
    work.track([task(sessionId, 'curl -s https://example.com', AGENT)]);
    work.completionOf(commandDone(`cmd-${sessionId}`));
    expect(agentMarked()).toBe(true);
    work.dispose();
  });

  it('a command that cannot be judged marks', () => {
    const sessionId = fresh();
    markFinishedCommand(sessionId, { kind: 'bash', label: undefined as unknown as string });
    expect(marked(sessionId)).toBe(true);
  });
});
