/**
 * The computer tools kit's tools on an agent computer's `tools.list` (spec
 * `space-computer-contract` §5.1, step W13): they are listed and gated on the
 * home and run on the computer through `kit.call`, so a computer that did not
 * agree `kit.call` is listed none of them. A tool it is listed is one it can
 * call.
 *
 * Only the computer-side kit tools count (C15's `isKitTool`,
 * `startup/steps/capability-wiring/kit-wiring.ts`); a home-only kit tool runs
 * on the home and is listed as any other. A `tools.call` that names a kit tool
 * is gated on the home and then sent to the computer as `kit.call`
 * (`kit-forwarding.ts`).
 *
 * @module startup/wire-tools/kit-tools
 */

/** Names a computer-side kit tool, by its MCP name; with none, no tool is a kit tool. */
export type IsKitTool = (name: string) => boolean;

/**
 * The listed tools, without the kit's when the connection did not agree `kit.call`.
 *
 * @param tools - The tools the agent may see on its run.
 * @param agreed - The features both sides named on the connection.
 * @param isKitTool - Names a kit tool.
 */
export function withoutKitTools<T extends { readonly name: string }>(
  tools: readonly T[],
  agreed: readonly string[],
  isKitTool: IsKitTool | undefined
): T[] {
  if (!isKitTool || agreed.includes('kit.call')) return [...tools];
  return tools.filter((tool) => !isKitTool(tool.name));
}
