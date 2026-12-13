/**
 * The checks on `extension.json`'s `tools` and `skills` that span several
 * fields, run by {@link ExtensionManifestSchema} after each field parsed.
 *
 * @module manifest-tool-checks
 */
import type { z } from 'zod';
import { EXTENSION_MCP_TOOL_NAME_MAX, extensionMcpToolName } from '@dorkos/shared/capabilities';

/** The parts of a manifest these checks read. */
interface ToolsOfManifest {
  id: string;
  serverCapabilities?: unknown;
  tools?: readonly {
    name: string;
    tier: string;
    inputSchema: { type: string; [key: string]: unknown };
    approvalDisplayFields?: readonly string[];
    registersWatches?: boolean;
  }[];
  skills?: readonly string[];
}

/**
 * Check the rules that span fields: tool names are unique, tools need a server
 * entry, every approval display field is a top-level input property, every
 * tool's full MCP name fits the model API's limit, and a tool that registers
 * watches is `act` or higher with fields for its approval card (spec
 * `one-wake-and-watchers` §7.3).
 *
 * @param manifest - The parsed manifest object.
 * @param ctx - Where each problem is added.
 */
export function checkToolDeclarations(manifest: ToolsOfManifest, ctx: z.RefinementCtx): void {
  const tools = manifest.tools ?? [];
  if (tools.length > 0 && !manifest.serverCapabilities) {
    ctx.addIssue({
      code: 'custom',
      path: ['tools'],
      message: 'Tools need a server entry: add "serverCapabilities" and handle them in server.ts',
    });
  }
  const seen = new Set<string>();
  tools.forEach((tool, index) => {
    if (seen.has(tool.name)) {
      ctx.addIssue({
        code: 'custom',
        path: ['tools', index, 'name'],
        message: `Tool "${tool.name}" is declared more than once`,
      });
    }
    seen.add(tool.name);
    const properties = tool.inputSchema.properties;
    const keys =
      properties && typeof properties === 'object' && !Array.isArray(properties)
        ? Object.keys(properties)
        : [];
    (tool.approvalDisplayFields ?? []).forEach((field, fieldIndex) => {
      if (!keys.includes(field)) {
        ctx.addIssue({
          code: 'custom',
          path: ['tools', index, 'approvalDisplayFields', fieldIndex],
          message: `Tool "${tool.name}" shows "${field}" on its approval card, but its input has no such property`,
        });
      }
    });
    const mcpName = extensionMcpToolName(manifest.id, tool.name);
    if (mcpName.length > EXTENSION_MCP_TOOL_NAME_MAX) {
      ctx.addIssue({
        code: 'custom',
        path: ['tools', index, 'name'],
        message: `Tool "${tool.name}" makes the name ${mcpName} (${mcpName.length} characters); agents allow at most ${EXTENSION_MCP_TOOL_NAME_MAX}`,
      });
    }
    checkWatchTool(tool, index, ctx);
  });
  const skills = new Set<string>();
  (manifest.skills ?? []).forEach((skill, index) => {
    if (skills.has(skill)) {
      ctx.addIssue({
        code: 'custom',
        path: ['skills', index],
        message: `Skill "${skill}" is listed more than once`,
      });
    }
    skills.add(skill);
  });
}

/**
 * A tool that registers watches changes something (it asks DorkOS to wake a
 * chat later), so it is `act` or `destructive`, and a person sees its input on
 * the approval card: it names at least one `approvalDisplayFields` entry.
 */
function checkWatchTool(
  tool: NonNullable<ToolsOfManifest['tools']>[number],
  index: number,
  ctx: z.RefinementCtx
): void {
  if (tool.registersWatches !== true) return;
  if (tool.tier === 'observe') {
    ctx.addIssue({
      code: 'custom',
      path: ['tools', index, 'tier'],
      message: `Tool "${tool.name}" registers watches, so it changes something: use tier "act" or higher`,
    });
  }
  if ((tool.approvalDisplayFields ?? []).length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['tools', index, 'approvalDisplayFields'],
      message: `Tool "${tool.name}" registers watches, so its approval card needs approvalDisplayFields`,
    });
  }
}
