/**
 * K56: a space-side file asks the computer, and never imports the resolver (spec
 * `turns-survive-restarts` §3.4.1, T17c). A search over the files the half page
 * names: none of them imports a module under `session/` or `runtimes/` any more
 * but the ones the ratchet still lets them hold for other steps.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const SERVICES = fileURLToPath(new URL('../../', import.meta.url));

/** The turn code a T17c file may no longer reach: the resolvers and the launch checks. */
const RESOLVER =
  /from '[^']*\/(session\/(resolution|launch)\/|runtimes\/shared\/resolve-agent-runtime-type)[^']*'/;

/** Each file the half page names, with the imports of turn code another step still owns. */
const T17C_FILES = [
  'relay/adapter-factory.ts',
  'relay/turn-execution-settings.ts',
  'tasks/execution/resolve-run-execution.ts',
  'todos/todo-direct-chat.ts',
  'extensions/pin/path-trust-edits.ts',
  'tasks/agent-mode/agent-mode-sources.ts',
  'tasks/approvals/cross-agent.ts',
  'tasks/sync/file-agent-level.ts',
  'tasks/scheduled-run-power.ts',
  'tasks/lifecycle/create-task.ts',
  'tasks/execution/run-place-guard.ts',
  'tasks/lifecycle/agent-schedule-target.ts',
  'work-queue/work-queue-wiring.ts',
  'extensions/agent-send/agent-send-defaults.ts',
  'rooms/repo/room-launch-step.ts',
  'tasks/approvals/agent-execution-watch.ts',
  'tasks/task-scheduler-service.ts',
];

it.each(T17C_FILES)('%s imports no resolver and no launch check', (file) => {
  const imports = readFileSync(`${SERVICES}${file}`, 'utf8')
    .split('\n')
    .filter((line) => RESOLVER.test(line));
  expect(imports).toEqual([]);
});

it('the agent’s saved defaults are read from the space-side home, never from the resolver', () => {
  const readers = [
    'extensions/pin/path-trust-edits.ts',
    'tasks/execution/resolve-run-execution.ts',
    'tasks/lifecycle/create-task.ts',
    'tasks/sync/file-agent-level.ts',
  ];
  for (const file of readers) {
    const text = readFileSync(`${SERVICES}${file}`, 'utf8');
    expect(text).toMatch(
      /readAgentExecutionDefaults[^;]*from '[^']*core\/agent-defaults\/agent-execution-defaults\.js'/s
    );
  }
});

it('the one type of the saved defaults and the agent check live in packages/shared', () => {
  for (const file of [
    'tasks/task-scheduler-service.ts',
    'tasks/approvals/agent-execution-watch.ts',
  ]) {
    expect(readFileSync(`${SERVICES}${file}`, 'utf8')).toContain(
      "from '@dorkos/shared/agent-execution-defaults'"
    );
  }
  expect(readFileSync(`${SERVICES}extensions/agent-send/agent-send-defaults.ts`, 'utf8')).toContain(
    "from '@dorkos/shared/verify-chat-agent'"
  );
});
