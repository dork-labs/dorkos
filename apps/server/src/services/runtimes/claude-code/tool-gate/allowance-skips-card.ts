/**
 * Claude Code's own card, skipped for one Linear write or archive a person let this agent make
 * unasked (DOR-5645). Claude Code asks before an MCP tool runs, so in a turn DorkOS would not card, its card
 * is the only one. It asks the space side through `runtimes/allowance-card.ts`, which runs
 * the tool's own preflight as the turn's own principal and the DorkOS gate's own rule
 * (`core/prompts/should-ask.ts` `allowanceAllows`): one decision, not a second copy.
 *
 * The same question covers the owner's connected-app rows (`core/prompts/app-row-decision.ts`): a
 * call a saved row decides shows no card here, because DorkOS's gate runs, asks or refuses it.
 *
 * Only the connector execute tools, by both names each can reach the gate under, and only where the
 * card would show: never in Plan, where a person asked for no changes. At Never ask, which calls no
 * `canUseTool`, only the held turn's hook asks here, so that its own question beside a kept rule
 * does not refuse a write the allowance covers (`held-turn-hook.ts`). The execute tools never join the safe lists in
 * `auto-allow.ts`; this is a per-call answer, and any doubt (no connector turn, no principal, a
 * refusal) keeps the card.
 *
 * @module services/runtimes/claude-code/tool-gate/allowance-skips-card
 */
import { allowanceSkipsRuntimeCard, type AllowanceCardTool } from '../../allowance-card.js';
import { inSessionToolName } from '../../../core/tool-names/tool-names.js';
import type { ServerPrincipalProof } from '../../../core/connections-lease/index.js';
import { gatePermissionMode, type CeilingedMode } from '../turn-permission.js';

/** The tools, by both names Claude Code may hand the gate. */
const TOOLS: ReadonlyMap<string, AllowanceCardTool> = new Map(
  (
    [
      'connectors.execute_read',
      'connectors.execute_write',
      'connectors.execute_destructive',
    ] as const
  ).flatMap((tool) => [
    [inSessionToolName(tool), tool] as const,
    [inSessionToolName(tool.replace('.', '_')), tool] as const,
  ])
);

/**
 * Whether a tool is one an allowance can cover. Checked before anything is awaited, so every other
 * tool reaches its card in the same tick as before.
 *
 * @param toolName - The tool, as Claude Code names it.
 */
export function isAllowanceTool(toolName: string): boolean {
  return TOOLS.has(toolName);
}

/** The turn's connector context, which mints its principal, when the session holds one. */
function connectorTurnOf(
  session: object
): { resolvePrincipal(): Promise<ServerPrincipalProof> } | undefined {
  const turn = (session as { connectorTurn?: unknown }).connectorTurn;
  return typeof (turn as { resolvePrincipal?: unknown } | undefined)?.resolvePrincipal ===
    'function'
    ? (turn as { resolvePrincipal(): Promise<ServerPrincipalProof> })
    : undefined;
}

/** The calling agent, as the session's identity resolver answers, for the Activity line. */
async function agentOf(
  resolveIdentity: () => Promise<unknown>
): Promise<{ agentPath: string; displayName?: string } | undefined> {
  try {
    const identity = ((await resolveIdentity()) as { identity?: unknown } | null)?.identity;
    const { agentPath, displayName } = (identity ?? {}) as Record<string, unknown>;
    if (typeof agentPath !== 'string') return undefined;
    return { agentPath, ...(typeof displayName === 'string' ? { displayName } : {}) };
  } catch {
    return undefined;
  }
}

/**
 * Whether an agent's allowance lets this call skip Claude Code's card.
 *
 * @param session - The session the call runs in: its mode now, and its connector turn.
 * @param toolName - The tool, as Claude Code names it.
 * @param input - The tool's input.
 * @param resolveIdentity - The session's identity resolver, for the Activity line.
 */
export async function allowanceSkipsClaudeCard(
  session: CeilingedMode<string | undefined>,
  toolName: string,
  input: Record<string, unknown>,
  resolveIdentity: () => Promise<unknown>
): Promise<boolean> {
  const turn = connectorTurnOf(session);
  const tool = TOOLS.get(toolName);
  if (!tool || !turn || gatePermissionMode(session) === 'plan') return false;
  try {
    const principal = await turn.resolvePrincipal();
    return await allowanceSkipsRuntimeCard(principal, tool, input, await agentOf(resolveIdentity));
  } catch {
    return false;
  }
}
