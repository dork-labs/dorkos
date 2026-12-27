/**
 * The tools an agent acts on a connected app with, as Claude Code names them.
 *
 * One tool name stands for every app and every action, so an answer to one call says nothing about
 * the next. Claude Code's own prompt for them is answered one call at a time: the card offers no
 * Always allow (`../global-server-always-allow.ts`), and an allow rule kept in a folder's settings does not
 * answer for the person (`../folder-file-allows.ts`). What a person chose in DorkOS itself, an
 * agent's allowance (`../allowance-skips-card.ts`) or a schedule's exact read
 * (`../approved-connector-reads.ts`), is decided per call and works as before.
 *
 * @module services/runtimes/claude-code/tool-gate/app-actions/app-action-tools
 */
import { inSessionToolName } from '../../../../core/tool-names/tool-names.js';

/** Each tool by both names it can reach the gate under. */
const APP_ACTION_TOOLS: ReadonlySet<string> = new Set(
  ['execute_read', 'execute_write', 'execute_destructive'].flatMap((verb) => [
    inSessionToolName(`connectors.${verb}`),
    inSessionToolName(`connectors_${verb}`),
  ])
);

/**
 * Whether a tool runs an action in a connected app.
 *
 * @param toolName - The tool, as Claude Code names it.
 */
export function isAppActionTool(toolName: string): boolean {
  return APP_ACTION_TOOLS.has(toolName);
}

/** Why a call beside a kept allow rule goes to a person. */
export const APP_ACTION_ASK_REASON = 'Actions in a connected app are answered one at a time.';

/**
 * What the first such prompt a person sees says instead: that DorkOS asks again, and why.
 *
 * @internal Exported for testing.
 */
export const APP_ACTION_ASKS_AGAIN_REASON =
  'The earlier “Always allow” covered every app this agent can use, so DorkOS asks again now.';

/** The folders whose kept rule was already explained, since this server started. */
const explained = new Set<string>();

/**
 * The context a prompt for an app action is raised with: the first one a kept rule brings back in a
 * folder says why, once since the server started. Decided as the prompt is raised, not in the hook,
 * so a call nobody is asked about never uses the words up.
 *
 * @param context - The approval context, with the hook's reason when the hook asked.
 * @param shownIn - The folder the turn runs in; `undefined` when nobody will see the prompt.
 */
export function explainFirstAsk<T extends { decisionReason?: string }>(
  context: T,
  shownIn: string | undefined
): T {
  if (context.decisionReason !== APP_ACTION_ASK_REASON) return context;
  if (shownIn === undefined || explained.has(shownIn)) return context;
  explained.add(shownIn);
  return { ...context, decisionReason: APP_ACTION_ASKS_AGAIN_REASON };
}
