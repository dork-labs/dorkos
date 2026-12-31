/**
 * The events OpenCode sends before a tool call's ask: the assistant message, then the call itself,
 * pending with no input and then running with all of it. The shell guard reads a `bash` call's folder from that input, so a harness that
 * raises an ask should send these first, as the live wire does (`live-capture-replay.test.ts`).
 */
import {
  assistantMessage,
  DIRECTORY,
  OTHER_DIRECTORY,
  OC_SESSION_A,
  OC_SESSION_B,
  OC_CHILD_SESSION,
  taskToolPart,
  taskToolMetadata,
  taskToolInput,
  textPart,
  toolStateCompleted,
  toolStateError,
  globalEvent,
  messageUpdated,
  partUpdated,
  toolPart,
  toolStatePending,
  toolStateRunning,
} from './opencode-sse-fixtures.js';

/**
 * Push the message and tool-call events for one call.
 *
 * @param connection - Where the harness pushes wire events.
 * @param directory - The sidecar's folder.
 * @param sessionID - The OpenCode session the call runs in.
 * @param callID - The call's id, which its ask names.
 * @param tool - The tool's name.
 * @param messageID - The assistant message the call belongs to.
 */
export function pushToolCall(
  connection: { push: (event: ReturnType<typeof globalEvent>) => void },
  directory: string,
  sessionID: string,
  callID: string,
  tool: string,
  messageID = 'msg_0001'
): void {
  connection.push(
    globalEvent(directory, messageUpdated(assistantMessage(sessionID, { id: messageID })))
  );
  for (const state of [toolStatePending({}), toolStateRunning({ command: 'rm -rf dist' })]) {
    connection.push(
      globalEvent(directory, partUpdated(toolPart(sessionID, callID, tool, state, { messageID })))
    );
  }
}

/** Push two helpers using the same call ID, plus competing, late and unrelated snapshots. */
export function pushHelperCalls(
  connection: { push: (event: ReturnType<typeof globalEvent>) => void },
  outcome: 'ok' | 'failed'
): void {
  const push = (part: Parameters<typeof partUpdated>[0], directory = DIRECTORY) =>
    connection.push(globalEvent(directory, partUpdated(part)));
  const input = taskToolInput();
  const running = toolStateRunning(input);
  const done = toolStateCompleted(input, 'ok');
  const task = (id: string, child: string, state = running, parent = OC_SESSION_A) =>
    push(taskToolPart(OC_SESSION_A, id, state, taskToolMetadata(child, parent)));
  const finish = outcome === 'ok' ? toolStateCompleted : toolStateError;
  const file = { filePath: 'notes.md' };
  const read = (id: string) =>
    toolPart(OC_CHILD_SESSION, id, 'read', finish(file, 'helper-confidential output'));
  const write = { filePath: 'draft.md', content: 'helper-confidential input' };

  // A task on an unknown message cannot admit even a well-shaped child.
  // Its tool part shares the parent's message ID to expose any fallthrough.
  push({
    ...taskToolPart(OC_SESSION_A, 'unknown', running, taskToolMetadata()),
    messageID: 'msg_unknown',
  });
  push(read('unrelated'));
  task('wrong', OC_SESSION_B, running, 'ses_elsewhere');
  push(toolPart(OC_SESSION_B, 'unrelated', 'read', finish(file, 'helper-confidential output')));
  push(taskToolPart(OC_SESSION_A, 'task_a', running));
  push(read('early'));
  task('task_a', OC_CHILD_SESSION);
  push(read('intruder'), OTHER_DIRECTORY);
  push(toolPart(OC_CHILD_SESSION, 'pending', 'read', toolStatePending(file)));
  push(toolPart(OC_CHILD_SESSION, 'shared', 'read', toolStateRunning(file)));
  push(textPart(OC_CHILD_SESSION, 'prt_c', 'helper-confidential text'));
  task('task_b', OC_SESSION_B);
  task('other', OC_CHILD_SESSION);
  push(read('shared'));
  push(toolPart(OC_SESSION_B, 'shared', 'write', finish(write, 'helper-confidential output')));
  push(read('shared'));
  task('task_a', OC_CHILD_SESSION, done);
  task('task_a', OC_CHILD_SESSION);
  push(read('late'));
  task('task_b', OC_SESSION_B, done);
}
