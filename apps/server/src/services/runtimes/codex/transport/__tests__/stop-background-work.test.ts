/**
 * "Stop all background work" on Codex, and the watcher rule both ways
 * (DOR-3844): a command an earlier reply left running is reached by Stop all,
 * one a person already stopped is not asked twice, and nothing stops a task
 * Stop all was not asked about.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodexBackgroundWork, type BackgroundTask } from '../../app-server/background-work.js';
import { stopSessionBackground } from '../stop-background-work.js';

const task = (taskId: string, over: Partial<BackgroundTask> = {}): BackgroundTask => ({
  taskId,
  kind: 'bash',
  sessionId: 'chat-a',
  threadId: 'thread-a',
  processKey: 'p',
  processId: `term-${taskId}`,
  label: 'sleep 600',
  turnStatus: 'completed',
  ...over,
});

const trackers: CodexBackgroundWork[] = [];
function tracker(tasks: BackgroundTask[]) {
  const background = new CodexBackgroundWork({
    onWake: () => true,
    terminate: async () => ({ stopped: true, mayRemain: false }),
  });
  trackers.push(background);
  background.track(tasks);
  return background;
}
afterEach(() => trackers.splice(0).forEach((t) => t.dispose()));

describe('stopSessionBackground', () => {
  it('answers none when the chat holds nothing', async () => {
    const commands = vi.fn();
    await expect(
      stopSessionBackground('chat-a', tracker([]), { commands, helper: vi.fn() })
    ).resolves.toBe('none');
    expect(commands).not.toHaveBeenCalled();
  });

  it('reaches an earlier reply’s watcher and a helper, and leaves another chat alone', async () => {
    const background = tracker([
      task('watcher'),
      task('helper', { kind: 'agent' }),
      task('other', { sessionId: 'chat-b' }),
    ]);
    const commands = vi.fn(async (tasks: readonly BackgroundTask[], onStopped) => {
      tasks.forEach((t) => onStopped(t));
      return 'ended' as const;
    });
    const helper = vi.fn(async (_task: BackgroundTask) => true);
    await expect(stopSessionBackground('chat-a', background, { commands, helper })).resolves.toBe(
      'ended'
    );
    expect(commands.mock.calls[0]![0].map((t: BackgroundTask) => t.taskId)).toEqual(['watcher']);
    expect(helper.mock.calls.map(([t]) => t.taskId)).toEqual(['helper']);
    // Marked stopped on a person's word: neither wakes the chat, and a second Stop all finds nothing.
    expect(background.holds('chat-a')).toBe(false);
    expect(background.runningTasks('chat-b').map((t) => t.taskId)).toEqual(['other']);
    await expect(stopSessionBackground('chat-a', background, { commands, helper })).resolves.toBe(
      'none'
    );
  });

  it('says some may still run when the walk bailed out', async () => {
    const commands = async () => 'may-remain' as const;
    await expect(
      stopSessionBackground('chat-a', tracker([task('a')]), { commands, helper: vi.fn() })
    ).resolves.toBe('may-remain');
  });

  it('says some may still run when a helper could not be interrupted', async () => {
    const background = tracker([task('h', { kind: 'agent' })]);
    const helper = () => Promise.reject(new Error('timed out'));
    await expect(
      stopSessionBackground('chat-a', background, { commands: async () => 'none', helper })
    ).resolves.toBe('may-remain');
  });

  it('says some may still run for a command with no terminal id', async () => {
    const background = tracker([task('a', { processId: undefined })]);
    await expect(
      stopSessionBackground('chat-a', background, { commands: async () => 'none', helper: vi.fn() })
    ).resolves.toBe('may-remain');
  });
});
