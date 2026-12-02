/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { TaskDetailPanel } from '../TaskDetailPanel';
import type { VisibleBackgroundTask } from '../../../model/use-background-tasks';
import { TASK_COLORS } from '../../../model/use-background-tasks';

afterEach(cleanup);

function makeTask(overrides: Partial<VisibleBackgroundTask> = {}): VisibleBackgroundTask {
  return {
    taskId: `task-${Math.random().toString(36).slice(2)}`,
    taskType: 'agent',
    ambient: false,
    status: 'running',
    color: TASK_COLORS[0],
    startedAt: Date.now() - 30_000,
    description: 'Background agent',
    toolUses: 5,
    durationMs: 30_000,
    ...overrides,
  };
}

describe('TaskDetailPanel', () => {
  it('renders a row for each task', () => {
    const tasks = [
      makeTask({ taskId: 'a-1', taskType: 'agent', description: 'Refactor auth module' }),
      makeTask({
        taskId: 'b-1',
        taskType: 'bash',
        command: 'npm run dev',
        description: undefined,
      }),
    ];

    render(<TaskDetailPanel tasks={tasks} onStopTask={vi.fn()} />);
    expect(screen.getByText('Refactor auth module')).toBeInTheDocument();
    expect(screen.getByText('npm run dev')).toBeInTheDocument();
  });

  it('shows type badges for agent and bash tasks', () => {
    const tasks = [
      makeTask({ taskId: 'a-1', taskType: 'agent' }),
      makeTask({ taskId: 'b-1', taskType: 'bash', command: 'ls' }),
    ];

    render(<TaskDetailPanel tasks={tasks} onStopTask={vi.fn()} />);
    expect(screen.getByText('agent')).toBeInTheDocument();
    expect(screen.getByText('bash')).toBeInTheDocument();
  });

  // Spec warm-process-lifecycle D8 (T30): a Monitor or Workflow shows its own
  // label and can be stopped, with the same confirm an agent asks for.
  it('shows an other task by its label and stops it after a confirm', async () => {
    const onStopTask = vi.fn();
    const tasks = [
      makeTask({
        taskId: 'mon-1',
        taskType: 'other',
        description: 'Watch the deploy',
        toolUses: undefined,
      }),
    ];

    render(<TaskDetailPanel tasks={tasks} onStopTask={onStopTask} />);
    expect(screen.getByText('Watch the deploy')).toBeInTheDocument();
    expect(screen.getByText('task')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Stop task' }));
    expect(onStopTask).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Press again to stop task' }));
    expect(onStopTask).toHaveBeenCalledWith('mon-1');
  });

  it('renders kill button only for running tasks', () => {
    const tasks = [
      makeTask({ taskId: 'running-1', status: 'running' }),
      makeTask({ taskId: 'complete-1', status: 'complete' }),
    ];

    render(<TaskDetailPanel tasks={tasks} onStopTask={vi.fn()} />);
    const killButtons = screen.getAllByLabelText('Stop task');
    expect(killButtons).toHaveLength(1);
  });

  it('does not render kill button for completed tasks', () => {
    const tasks = [makeTask({ taskId: 'done-1', status: 'complete' })];

    render(<TaskDetailPanel tasks={tasks} onStopTask={vi.fn()} />);
    expect(screen.queryByLabelText('Stop task')).not.toBeInTheDocument();
  });

  it('does not render kill button for error tasks', () => {
    const tasks = [makeTask({ taskId: 'err-1', status: 'error' })];

    render(<TaskDetailPanel tasks={tasks} onStopTask={vi.fn()} />);
    expect(screen.queryByLabelText('Stop task')).not.toBeInTheDocument();
  });

  it('calls onStopTask with correct taskId when bash kill button clicked', async () => {
    const user = userEvent.setup();
    const onStopTask = vi.fn();
    const tasks = [
      makeTask({ taskId: 'bash-1', taskType: 'bash', command: 'npm test', status: 'running' }),
    ];

    render(<TaskDetailPanel tasks={tasks} onStopTask={onStopTask} />);

    await user.click(screen.getByLabelText('Stop task'));
    expect(onStopTask).toHaveBeenCalledWith('bash-1');
  });

  it('renders completed tasks with reduced opacity', () => {
    const tasks = [makeTask({ taskId: 'done-1', status: 'complete', description: 'Done task' })];

    const { container } = render(<TaskDetailPanel tasks={tasks} onStopTask={vi.fn()} />);
    const row = container.querySelector('.opacity-60');
    expect(row).toBeInTheDocument();
  });

  it('renders running tasks without reduced opacity', () => {
    const tasks = [makeTask({ taskId: 'active-1', status: 'running', description: 'Active task' })];

    const { container } = render(<TaskDetailPanel tasks={tasks} onStopTask={vi.fn()} />);
    expect(container.querySelector('.opacity-60')).not.toBeInTheDocument();
  });

  it('shows tool count for agent tasks', () => {
    const tasks = [makeTask({ taskId: 'a-1', taskType: 'agent', toolUses: 12 })];

    render(<TaskDetailPanel tasks={tasks} onStopTask={vi.fn()} />);
    expect(screen.getByText('12 tools')).toBeInTheDocument();
  });

  it('shows duration for tasks with elapsed time', () => {
    const tasks = [makeTask({ taskId: 'a-1', durationMs: 45_000 })];

    render(<TaskDetailPanel tasks={tasks} onStopTask={vi.fn()} />);
    expect(screen.getByText('45s')).toBeInTheDocument();
  });

  // DOR-1753: shown from `md` up. Below `md` it is hidden rather than
  // truncating the row's only flexible element, the description (adversarial
  // review finding I5) — so it is a `md`-and-up companion to the desktop
  // hover tooltip, not a touch replacement for it.
  it('shows the last tool an agent ran, from `md` up', () => {
    const tasks = [makeTask({ taskId: 'a-1', taskType: 'agent', lastToolName: 'Read' })];

    render(<TaskDetailPanel tasks={tasks} onStopTask={vi.fn()} />);
    const chip = screen.getByText('Last: Read');
    expect(chip).toBeInTheDocument();
    expect(chip).toHaveClass('hidden', 'md:inline');
  });

  it('says nothing about a last tool for a bash task or an agent that has not run one yet', () => {
    const tasks = [
      makeTask({ taskId: 'a-1', taskType: 'agent', lastToolName: undefined }),
      makeTask({ taskId: 'b-1', taskType: 'bash', command: 'ls', lastToolName: 'Read' }),
    ];

    render(<TaskDetailPanel tasks={tasks} onStopTask={vi.fn()} />);
    expect(screen.queryByText(/^Last:/)).not.toBeInTheDocument();
  });

  // Spec `ambient-background-tasks`: this panel is the only place housekeeping
  // tasks are named, and the only place their number is ever stated.
  it('lists housekeeping tasks under a line saying how many there are', () => {
    render(
      <TaskDetailPanel
        tasks={[makeTask({ taskId: 'work', description: 'Refactoring auth' })]}
        ambientTasks={[
          makeTask({ taskId: 'amb-1', ambient: true, description: 'Watching the docs folder' }),
          makeTask({ taskId: 'amb-2', ambient: true, description: 'Refreshing the file index' }),
        ]}
        onStopTask={vi.fn()}
      />
    );

    expect(screen.getByText('2 housekeeping tasks the agent runs for itself')).toBeInTheDocument();
    expect(screen.getByText('Watching the docs folder')).toBeInTheDocument();
    expect(screen.getByText('Refreshing the file index')).toBeInTheDocument();
  });

  it('says "task" when exactly one housekeeping task is hidden', () => {
    render(
      <TaskDetailPanel
        tasks={[]}
        ambientTasks={[makeTask({ taskId: 'amb-1', ambient: true })]}
        onStopTask={vi.fn()}
      />
    );

    expect(screen.getByText('1 housekeeping task the agent runs for itself')).toBeInTheDocument();
  });

  it('says nothing about housekeeping when there is none', () => {
    render(<TaskDetailPanel tasks={[makeTask({ taskId: 'work' })]} onStopTask={vi.fn()} />);

    expect(screen.queryByText(/housekeeping/)).not.toBeInTheDocument();
  });

  it('offers Stop all with what it reaches, and the runtime’s note beside it', async () => {
    const onStopAll = vi.fn();
    render(
      <TaskDetailPanel
        tasks={[makeTask()]}
        onStopTask={vi.fn()}
        onStopAll={onStopAll}
        stopAllNote="Work started in a reply that is still open is reached by that reply’s own Stop."
      />
    );
    expect(screen.getByText(/Stops what it can see was started by this chat\./)).toHaveTextContent(
      'reached by that reply’s own Stop.'
    );
    await userEvent.click(screen.getByRole('button', { name: 'Stop all' }));
    expect(onStopAll).toHaveBeenCalledOnce();
  });

  it('offers no Stop all where the composer gives none', () => {
    render(<TaskDetailPanel tasks={[makeTask()]} onStopTask={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Stop all' })).toBeNull();
  });
});
