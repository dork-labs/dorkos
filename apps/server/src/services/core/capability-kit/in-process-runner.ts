/**
 * The kit runner a Mac uses: the home's call goes straight into this process's
 * computer side, with the same plain shapes a reverse `tools.call` will carry
 * (spec `computer-side-starts-alone` §5.9, I7).
 *
 * - The input is validated again against the tool's own schema, as a computer
 *   that is called over the wire must.
 * - A handler's output, and its picture, become an `ok` outcome.
 * - A `KitToolError` becomes an `ok: false` outcome: its payload's own
 *   `code` when it has one the wire can carry, else `tool_error`, the payload
 *   as JSON text in `message`, and the payload itself, untouched, so the home's
 *   adapter throws exactly what the handler threw. Nothing is cut here: only
 *   the wire's edge (`kit-server.ts`) bounds the message to 1,000 characters.
 * - Any other throw is passed on as it is, so a Mac answers exactly as before.
 *
 * @module services/core/capability-kit/in-process-runner
 */
import type { KitCallContext } from '@dorkos/shared/computer-kit';
import type { ToolImage } from '@dorkos/shared/tools-port';
import { KitImageResult, KitToolError } from './kit-results.js';
import type { KitDeps, KitRunner, KitRunnerOutcome, KitToolDefinition } from './kit-tool.js';

/** A tool's own code, when it fits the wire. */
const CODE = /^[\w.:-]{1,64}$/;

/** The payload's own `code`, when the wire can carry it. */
function codeOf(payload: unknown): string {
  if (payload !== null && typeof payload === 'object' && 'code' in payload) {
    const { code } = payload;
    if (typeof code === 'string' && CODE.test(code)) return code;
  }
  return 'tool_error';
}

/**
 * Build the in-process runner for the kit tools this computer runs.
 *
 * @param tools - The kit tools.
 * @param deps - The computer's services, checked against each tool now.
 * @throws When two tools share an id, or a tool's `assertDeps` refuses.
 */
export function createInProcessKitRunner(
  tools: readonly KitToolDefinition[],
  deps: KitDeps
): KitRunner {
  const byId = new Map<string, KitToolDefinition>();
  for (const tool of tools) {
    if (byId.has(tool.id)) throw new Error(`Kit tool "${tool.id}" is declared twice.`);
    tool.assertDeps?.(deps);
    byId.set(tool.id, tool);
  }
  return {
    runs: (toolId) => byId.has(toolId),
    async call(
      toolId: string,
      input: unknown,
      context: KitCallContext,
      signal?: AbortSignal
    ): Promise<KitRunnerOutcome> {
      const tool = byId.get(toolId);
      if (!tool) return { ok: false, code: 'tool_not_found', message: 'No such kit tool here.' };
      const parsed = tool.input.safeParse(input);
      if (!parsed.success) {
        return { ok: false, code: 'invalid_input', message: parsed.error.message };
      }
      try {
        const result = await tool.run(deps, parsed.data, context, signal);
        if (result instanceof KitImageResult) {
          return {
            ok: true,
            output: result.payload as never,
            images: [{ ...result.image } as ToolImage],
          };
        }
        return { ok: true, output: result as never };
      } catch (err) {
        if (!(err instanceof KitToolError)) throw err;
        return {
          ok: false,
          code: codeOf(err.payload),
          message: JSON.stringify(err.payload) ?? '',
          payload: err.payload,
        };
      }
    },
  };
}
