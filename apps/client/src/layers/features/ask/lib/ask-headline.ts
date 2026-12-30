/**
 * The one sentence an Ask leads with: who wants what.
 *
 * @module features/ask/lib/ask-headline
 */
import type { InteractionPendingEvent } from '@dorkos/shared/interaction-events';
import { askerFallbackName, describeInteraction } from '@/layers/entities/attention';
import { getMcpServerBadge, parseMcpToolName } from '@/layers/shared/lib';

/**
 * A tool as an approval names it: `Bash`, or `Create Issue from Linear`.
 *
 * @param toolName - The tool's own key.
 */
export function approvalToolName(toolName: string): string {
  const mcp = parseMcpToolName(toolName);
  const badge = getMcpServerBadge(toolName);
  return mcp === null
    ? toolName
    : badge === null
      ? mcp.toolLabel
      : `${mcp.toolLabel} from ${badge}`;
}

/**
 * The headline for one Ask.
 *
 * Three shapes, one per kind, and each says only what the prompt said:
 *
 * | Kind        | Line                                   |
 * | ----------- | -------------------------------------- |
 * | approval    | `Meeting Notes wants to use Edit`      |
 * | question    | `Meeting Notes has a question`         |
 * | elicitation | `Meeting Notes needs something from linear` |
 *
 * An approval names the tool, and the MCP server it comes from. The card draws
 * the request itself below, so the line never sums it up.
 *
 * @param ask - The pending prompt.
 * @param agentName - What to call the agent; defaults to {@link askerFallbackName}.
 */
export function askHeadline(ask: InteractionPendingEvent, agentName?: string): string {
  const who = agentName ?? askerFallbackName(ask);
  if (ask.interaction.type === 'approval') {
    return `${who} wants to use ${approvalToolName(ask.interaction.toolName)}`;
  }
  return `${who} ${describeInteraction(ask.interaction)}`;
}
