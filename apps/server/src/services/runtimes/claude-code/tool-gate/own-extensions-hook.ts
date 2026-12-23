/**
 * The refusal an agent reads when its own mini apps folder is read-only this turn (DOR-4851).
 *
 * A marked or ceilinged turn keeps the agent's file tools out of its own `.dork/extensions/`
 * (`ownExtensionsWritable`, Security S1 on #3280). That deny rule stays the guard; Claude Code
 * answers it with a bare "permission denied" that names no rule, so an agent building an app for
 * a person in a room guessed, and handed the person a Terminal copy (FB-76). This `PreToolUse`
 * hook refuses the same writes first, with the rule and the route that works
 * ({@link ownExtensionsReadOnlyMessage}). It only ever refuses, never allows: an unheld turn, a
 * file outside the folder, a home whose folder is the global one, or any other tool gets no
 * answer from it.
 *
 * Held is read at launch and again at each call, under every id the turn is known by (the one it
 * launched with and the runtime's once known), so a write is refused if either says so. That can
 * refuse a little more than the rule, which is fixed at launch: a mark that arrives after the
 * process started. A narrowing, on purpose. The launch's hold lasts as long as the process,
 * as the rule does: for an agent the registry lists, a held launch denies this folder and an
 * unheld one does not, so the changed rule set relaunches the process before an unheld turn runs
 * on it (`permissionsDeny`, `sessions/launch-fingerprint.ts`).
 *
 * @module services/runtimes/claude-code/tool-gate/own-extensions-hook
 */
import path from 'node:path';
import type { HookCallback, HookCallbackMatcher } from '@anthropic-ai/claude-agent-sdk';
import type { FileRefusalRecorder } from '../audit-tool-hooks.js';
import { folderHoldOfTurn, heldTurnIds, openHomePath } from '../folder-settings/dev-link-deny.js';
import { editToolFilePath, isEditFamilyTool } from '@dorkos/shared/diff-tools';
import {
  isInOwnExtensions,
  ownExtensionsDeniable,
  ownExtensionsReadOnlyMessage,
  ownExtensionsWritable,
} from '../folder-settings/agent-extensions-deny.js';

/** The session's ceilings and its runtime id once known, as `ownExtensionsWritable` reads them. */
type HookSession = Parameters<typeof ownExtensionsWritable>[0] & { sdkSessionId?: string };

/**
 * The hook body. Refuses a file-tool write into the agent's own mini apps folder while the
 * turn may not write there, with a reason that names the rule and the route that works.
 *
 * @param session - The session's ceilings and its runtime id once known.
 * @param turn - The launching session's id, the folder it stands in and its agent's home.
 * @param recordRefusal - Writes a refused call to the audit log.
 * @internal Exported for testing.
 */
export function createOwnExtensionsHook(
  session: HookSession,
  turn: { sessionId: string; cwd: string; agentHome: string | null | undefined },
  recordRefusal?: FileRefusalRecorder
): HookCallback {
  // A home whose folder is the global one (a home of `~`) is never denied, so never refused here.
  const home = turn.agentHome && ownExtensionsDeniable(turn.agentHome) ? turn.agentHome : undefined;
  const heldNow = (): boolean => {
    if (!home) return false;
    // Held under either id the turn is known by: the one it launched with, or the runtime's. Each
    // id is read on its own, so one that can't be read never hides the other's answer.
    return heldTurnIds(session, turn.sessionId).some((id) => {
      try {
        return ownExtensionsWritable(session, id, home) === undefined;
      } catch {
        // Unreadable: the deny rule decides, as it would without this hook.
        return false;
      }
    });
  };
  const heldAtLaunch = heldNow();
  /** What holds the turn now, or held it at launch, for the audit line (DOR-5023). */
  const holdNow = () => {
    try {
      return folderHoldOfTurn(session, turn.sessionId, home);
    } catch {
      return undefined;
    }
  };
  const launchHold = holdNow();
  return async (hookInput) => {
    if (hookInput.hook_event_name !== 'PreToolUse' || !home) return {};
    if (!isEditFamilyTool(hookInput.tool_name)) return {};
    const target = editToolFilePath((hookInput.tool_input ?? {}) as Record<string, unknown>);
    if (!target) return {};
    // The CLI opens `~` (and `$HOME`) itself, so the hook reads the path the same way (DOR-5023).
    const file = path.resolve(turn.cwd, openHomePath(target));
    if (!isInOwnExtensions(file, home)) return {};
    if (!heldAtLaunch && !heldNow()) return {};
    recordRefusal?.({
      toolName: hookInput.tool_name,
      toolUseId: hookInput.tool_use_id,
      input: hookInput.tool_input,
      ...(hookInput.agent_id ? { agentId: hookInput.agent_id } : {}),
      heldBy: holdNow() ?? launchHold,
    });
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse' as const,
        permissionDecision: 'deny' as const,
        permissionDecisionReason: ownExtensionsReadOnlyMessage(
          path.join(path.resolve(home), '.dork', 'extensions')
        ),
      },
    };
  };
}

/**
 * The matcher a launch adds to its `PreToolUse` list. A pattern with an anchor, never a bare
 * name list: the CLI reads a matcher of word characters and `|` alone as exact tool names.
 *
 * @param session - The session's ceilings and its runtime id once known.
 * @param turn - The launching session's id, the folder it stands in and its agent's home.
 * @param recordRefusal - Writes a refused call to the audit log.
 */
export function ownExtensionsMatcher(
  session: HookSession,
  turn: { sessionId: string; cwd: string; agentHome: string | null | undefined },
  recordRefusal?: FileRefusalRecorder
): HookCallbackMatcher {
  return {
    matcher: '^(?:Edit|Write|MultiEdit|NotebookEdit)$',
    hooks: [createOwnExtensionsHook(session, turn, recordRefusal)],
  };
}
