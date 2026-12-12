import type { JsonValue, ModelMessage } from './contracts.js';

/**
 * The words a cut tool call's stand-in result carries. They match what the Claude Code CLI writes
 * for a call a restart cut (`turns-survive-restarts` §7.6), so the agent checks before re-running.
 *
 * @internal Exported for testing.
 */
export const INTERRUPTED_TOOL_RESULT_TEXT =
  "[Tool call interrupted: the session ended before this call's result was recorded, so its outcome is unknown. Check whether it took effect before relying on it or running it again.]";

interface Repair {
  /** Where the stand-in results go: after the call's message and the results that follow it. */
  at: number;
  results: ModelMessage[];
}

function object(value: JsonValue | undefined): value is { [key: string]: JsonValue } {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function interruptedResult(
  call: { [key: string]: JsonValue },
  message: ModelMessage
): ModelMessage {
  return {
    role: 'toolResult',
    toolCallId: call.id as string,
    toolName: typeof call.name === 'string' ? call.name : '',
    content: [{ type: 'text', text: INTERRUPTED_TOOL_RESULT_TEXT }],
    isError: true,
    // The call's own time keeps a repaired history byte-stable from one load to the next.
    timestamp: typeof message.timestamp === 'number' ? message.timestamp : 0,
  };
}

// Doe stores Pi's message shapes: calls are `toolCall` blocks, results are `toolResult` messages.
function repairs(messages: readonly ModelMessage[]): Repair[] {
  const found: Repair[] = [];
  const answeredLater = new Set<JsonValue>();
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === 'toolResult') answeredLater.add(message.toolCallId ?? null);
    // Pi drops an errored or aborted assistant message before sending, so its calls need no result.
    if (
      message.role !== 'assistant' ||
      message.stopReason === 'error' ||
      message.stopReason === 'aborted' ||
      !Array.isArray(message.content)
    )
      continue;
    const results = message.content
      .filter(object)
      .filter(
        (block) =>
          block.type === 'toolCall' && typeof block.id === 'string' && !answeredLater.has(block.id)
      )
      .map((block) => interruptedResult(block, message));
    if (!results.length) continue;
    let at = index + 1;
    while (at < messages.length && ['toolResult', 'system'].includes(messages[at]!.role)) at++;
    found.unshift({ at, results });
  }
  return found;
}

/**
 * Stand-in results for the tool calls a cut turn left at the end of a history, in call order.
 * Appending them makes the stored history valid again, so the repair is written once.
 */
export function interruptedToolResults(messages: readonly ModelMessage[]): ModelMessage[] {
  return repairs(messages)
    .filter((repair) => repair.at === messages.length)
    .flatMap((repair) => repair.results);
}

/**
 * The history with a stand-in result right after every tool call that has no result after it.
 * A call earlier in the history cannot be repaired by appending, so it is repaired here, each load.
 * Returns the same array when nothing is missing.
 */
export function withInterruptedToolResults(
  messages: readonly ModelMessage[]
): readonly ModelMessage[] {
  const found = repairs(messages);
  if (!found.length) return messages;
  const repaired: ModelMessage[] = [];
  let next = 0;
  for (const repair of found) {
    repaired.push(...messages.slice(next, repair.at), ...repair.results);
    next = repair.at;
  }
  repaired.push(...messages.slice(next));
  return repaired;
}
