import { expect } from 'vitest';
import { EXTENSION_API_REFERENCE } from '../../../extensions/builder-tools/extension-api-reference.js';
import {
  ACCOUNT_TOOL_NAMES,
  CORE_AGENT_TOOL_NAMES,
  CREATE_AGENT_TOOL_NAMES,
  EXTENSION_BUILDER_TOOL_NAMES,
  START_SPIN_OFF_TOOL_NAMES,
  USAGE_BREAKDOWN_TOOL_NAMES,
} from '../../../core/tool-names/tool-names.js';
import { toolAnswer } from './relay-tool-answers.fixture.js';

/** The groups C12a, C12b, C12c, C12j and C12k show to Codex, OpenCode and Doe. */
export const OPERATOR_TOOL_NAMES: readonly string[] = [
  ...CORE_AGENT_TOOL_NAMES,
  ...ACCOUNT_TOOL_NAMES,
  ...USAGE_BREAKDOWN_TOOL_NAMES,
  ...START_SPIN_OFF_TOOL_NAMES,
  ...CREATE_AGENT_TOOL_NAMES,
  ...EXTENSION_BUILDER_TOOL_NAMES,
];

/** Call one tool through the runtime's own transport. */
export type OperatorCall = (name: string, args: Record<string, string>) => Promise<unknown>;

function textOf(result: unknown): { isError?: boolean; text: string } {
  const answer = result as { isError?: boolean; content: Array<{ text: string }> };
  return { isError: answer.isError, text: answer.content[0]!.text };
}

/**
 * The shown groups answer through the one gate: the reads that need nothing wired
 * answer, and a write whose helpers the witness leaves unwired is refused as a
 * listed tool, never as an unknown one (D12).
 */
export async function expectOperatorTools(call: OperatorCall) {
  const pong = toolAnswer(await call('ping', {}));
  expect(pong.isError).not.toBe(true);
  expect(pong.payload).toMatchObject({ status: 'pong' });
  const reference = textOf(await call('get_extension_api', {}));
  expect(reference.isError).not.toBe(true);
  expect(reference.text).toBe(EXTENSION_API_REFERENCE);
  // Unwired here, so it refuses; the point is that it is a listed tool, not an unknown one.
  const spinOff = textOf(await call('session_start', { prompt: 'Made-up spin-off.' }));
  expect(spinOff.isError).toBe(true);
  expect(spinOff.text).not.toMatch(/not found|unknown tool|no in-session tool/i);
}
