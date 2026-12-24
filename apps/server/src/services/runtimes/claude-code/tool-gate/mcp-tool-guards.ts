/**
 * The guards every Claude Code launch puts on MCP tools, in one place: a read
 * of outside text marks the turn before it runs (DOR-3969), the browser tools
 * no agent is offered, and a managed server the agent no longer gets (DOR-3872).
 * Beside them, one entry that guards nothing: it notes which helper makes each
 * DorkOS tool call, for the tool's handler (`mcp-tools/helper-calls.ts`, C11-3).
 *
 * Also home to {@link failClosed}, which every guard matcher in a launch goes through.
 *
 * @module services/runtimes/claude-code/tool-gate/mcp-tool-guards
 */
import type { HookCallbackMatcher } from '@anthropic-ai/claude-agent-sdk';
import { browserToolHookMatcher } from './browser-tool-deny.js';
import { managedServerHookMatcher } from './managed-server-deny.js';
import { outsideTextHookMatcher } from './outside-text-hook.js';
import { helperCallMatcher, spawnCallMatcher } from '../mcp-tools/helper-calls.js';

export { applyBrowserToolDeny } from './browser-tool-deny.js';

/**
 * The same matcher, set to block the guarded action when its callback fails.
 *
 * Since SDK 0.3.317 a hook callback that throws, or answers with output that
 * fails validation, lets the action go ahead unless its matcher sets
 * `onFailure: 'block'`. A guard that crashes must refuse, never wave the call
 * through, so every matcher that denies, asks or marks goes through this.
 * Observers (audit, edit baselines, the load gate, helper bookkeeping) stay on
 * the SDK default, so a bug there never blocks a turn. The SDK refuses a
 * session whose CLI lacks `hook_on_failure_supported` when a matcher blocks;
 * the CLI is pinned with the SDK (`tooling/provision.ts`), so that never trips.
 *
 * @param matcher - A guard's hook matcher.
 */
export function failClosed(matcher: HookCallbackMatcher): HookCallbackMatcher {
  return { ...matcher, onFailure: 'block' };
}

/**
 * The `PreToolUse` entries for MCP tools, for one launch. The outside-text mark comes first, so a
 * read is marked even when a later entry refuses it (the safer side).
 *
 * @param agentDir - The folder of the agent the chat acts as, if any.
 * @param sessionId - The chat's current id, read at call time; marks nothing when absent.
 * @param session - The live session, whose helper calls are noted; none notes nothing.
 */
export function mcpToolHookMatchers(
  agentDir: string | null | undefined,
  sessionId?: () => string,
  session?: object
): HookCallbackMatcher[] {
  return [
    // A page, a search or another server's answer marks the turn before it runs (DOR-3969).
    ...(sessionId ? [failClosed(outsideTextHookMatcher(sessionId, agentDir))] : []),
    // A browser tool that runs code outside the page, on any server, at every level.
    failClosed(browserToolHookMatcher()),
    // A server the agent no longer gets, refused at its next call.
    failClosed(managedServerHookMatcher(agentDir)),
    // Which helper makes each DorkOS tool call, for its handler (C11-3). Observe-only.
    ...(session ? [helperCallMatcher(session), spawnCallMatcher(session)] : []),
  ];
}
