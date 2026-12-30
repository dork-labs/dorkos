/**
 * The events OpenCode sends before a tool call's ask: the assistant message, then the call itself,
 * pending with no input and then running with all of it. The shell guard reads a `bash` call's folder from that input, so a harness that
 * raises an ask should send these first, as the live wire does (`live-capture-replay.test.ts`).
 */
import {
  assistantMessage,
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
