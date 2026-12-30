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

/** The shared operator reads answer through the runtime transport. */
export async function expectOperatorTools(call: OperatorCall) {
  const pong = toolAnswer(await call('ping', {}));
  expect(pong.isError).not.toBe(true);
  expect(pong.payload).toMatchObject({ status: 'pong' });
  const reference = textOf(await call('get_extension_api', {}));
  expect(reference.isError).not.toBe(true);
  expect(reference.text).toBe(EXTENSION_API_REFERENCE);
}
