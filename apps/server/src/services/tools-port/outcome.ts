/**
 * A tool's MCP answer as the port's plain outcome (spec
 * `computer-side-starts-alone` §5.1, step C10-3).
 *
 * The registry answers in the MCP envelope every MCP door shares. The port
 * hands back plain data instead:
 *
 * - a successful answer's output is its structured content when it has some,
 *   else its text, with any pictures beside it;
 * - a tool's error is `ok: false`, its `message` the error text exactly as
 *   the agent reads it today, at most 1,000 characters. A longer one is cut at
 *   a character boundary and ends with {@link CUT_MARK}. Its `code` is the
 *   tool's own code when the tool gave one the wire can carry and it is not
 *   one of the port's own three refusals (so no tool, a mini app's included,
 *   can pass for a port refusal), else `tool_error`. The message is never parsed again after this.
 * - an answer that cannot fit one `tools.call` (past the 512 KiB output
 *   bound, or a picture type the wire does not carry) is `output_unfit`.
 *
 * A gate refusal or an ask is an ordinary answer on every MCP door, so it is
 * an `ok` output here too.
 *
 * @module services/tools-port/outcome
 */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  TOOLS_PORT_REFUSALS,
  ToolsPortOutcomeSchema,
  type ToolsPortOutcome,
} from '@dorkos/shared/tools-port';

/**
 * The most characters a failed outcome's message holds.
 *
 * @internal Exported for testing.
 */
export const MESSAGE_MAX = 1_000;

/**
 * Ends a message that was cut to {@link MESSAGE_MAX}.
 *
 * @internal Exported for testing.
 */
export const CUT_MARK = ' [cut: the full text was longer]';

/** A tool's own code, when it fits the wire. */
const CODE = /^[\w.:-]{1,64}$/;

/** The answer for an answer that cannot fit one call. */
const UNFIT: ToolsPortOutcome = {
  ok: false,
  code: 'output_unfit',
  message: 'The tool answered, but its answer is too large to return in one call.',
};

/** The text blocks of a result, joined as the agent reads them. */
function textOf(result: CallToolResult): string {
  return result.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
}

/**
 * Cut text to {@link MESSAGE_MAX} characters, never inside a character.
 *
 * @param text - The tool's error text.
 */
export function boundMessage(text: string): string {
  if (text.length <= MESSAGE_MAX) return text;
  let kept = text.slice(0, MESSAGE_MAX - CUT_MARK.length);
  const last = kept.charCodeAt(kept.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) kept = kept.slice(0, -1);
  return kept + CUT_MARK;
}

/**
 * The tool's own code, read once from the error payload the registry wrote
 * (`CapabilityToolError`'s `{ code?, error }`), here where the outcome is
 * made and nowhere after.
 */
function codeOf(text: string): string {
  try {
    const payload: unknown = JSON.parse(text);
    if (payload !== null && typeof payload === 'object' && 'code' in payload) {
      const { code } = payload;
      if (typeof code === 'string' && CODE.test(code) && !(code in TOOLS_PORT_REFUSALS))
        return code;
    }
  } catch {
    // Plain text: no code of its own.
  }
  return 'tool_error';
}

/**
 * An inner call's outcome (§5.11): the same as {@link outcomeOf}, but its output
 * is not held to the wire's bound, because it never leaves this process.
 *
 * @param result - What the registry answered.
 */
export function innerOutcomeOf(result: CallToolResult): ToolsPortOutcome {
  if (result.isError) return outcomeOf(result);
  return { ok: true, output: (result.structuredContent ?? textOf(result)) as never };
}

/**
 * The port's outcome for one MCP answer.
 *
 * @param result - What the registry answered.
 */
export function outcomeOf(result: CallToolResult): ToolsPortOutcome {
  if (result.isError) {
    const text = textOf(result);
    return { ok: false, code: codeOf(text), message: boundMessage(text) };
  }
  const images = result.content.flatMap((block) =>
    block.type === 'image' ? [{ mimeType: block.mimeType, data: block.data }] : []
  );
  const output = result.structuredContent ?? textOf(result);
  const parsed = ToolsPortOutcomeSchema.safeParse(
    images.length > 0 ? { ok: true, output, images } : { ok: true, output }
  );
  return parsed.success ? parsed.data : UNFIT;
}
