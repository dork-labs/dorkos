/**
 * The port a runtime's own gate asks before it shows a card for a connected-app write or archive:
 * does an agent's allowance let this exact call through (DOR-5645)? Boot wires the answer
 * (`core/prompts/should-ask.ts` `allowanceCardCheck` over `connectors/access/allowance-preflight.ts`),
 * which runs the tool's own preflight and the DorkOS gate's own rule. Unwired, every call
 * keeps its card.
 *
 * @module services/runtimes/allowance-card
 */
import type { ServerPrincipalProof } from '../core/connections-lease/index.js';
import type { AgentAllowanceTool } from '@dorkos/shared/connector-agent-allowance-schemas';

/** The calling agent, for the Activity line. */
export interface AllowanceCardAgent {
  /** The agent's folder. */
  readonly agentPath: string;
  /** Its name, when known. */
  readonly displayName?: string;
}

/** The tools whose card DorkOS's own gate may answer: an allowance's two, and a read. */
export type AllowanceCardTool = AgentAllowanceTool | 'connectors.execute_read';

/** Whether an agent's allowance lets one write or archive call skip a runtime's card. */
export type AllowanceCardCheck = (
  principal: ServerPrincipalProof,
  tool: AllowanceCardTool,
  input: unknown,
  agent?: AllowanceCardAgent
) => Promise<boolean>;

let check: AllowanceCardCheck | undefined;

/**
 * Wire the answer. Called once at boot; `undefined` drops it, and every call keeps its card.
 *
 * @param next - The space side's check.
 */
export function setAllowanceCardCheck(next: AllowanceCardCheck | undefined): void {
  check = next;
}

/**
 * Whether an agent's allowance lets this call skip the runtime's card. Any failure keeps the card.
 *
 * @param principal - The turn's verified principal, as the tool will run.
 * @param tool - The tool the call runs.
 * @param input - The tool's input, as the model sent it.
 * @param agent - The calling agent, for the Activity line.
 */
export async function allowanceSkipsRuntimeCard(
  principal: ServerPrincipalProof,
  tool: AllowanceCardTool,
  input: unknown,
  agent?: AllowanceCardAgent
): Promise<boolean> {
  if (!check) return false;
  try {
    return await check(principal, tool, input, agent);
  } catch {
    return false;
  }
}
