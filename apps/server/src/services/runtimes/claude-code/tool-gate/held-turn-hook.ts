/**
 * A held turn asks about the calls the folder's own allow rules would have run (DOR-3204).
 *
 * A turn held to the runtime's default (`heldForOutsider`: a stranger's message, or one from a device
 * on the network the owner has not let run agents) runs Claude Code in Default mode. Default
 * still honours the `permissions.allow` lines in the folder's `.claude/settings*.json`, so a rule
 * such as `Bash(python3 *)` would run that command without ever reaching `canUseTool`, and the
 * held turn would get no card.
 *
 * **A `PreToolUse` hook, not dropping the settings layers.** Loading no `local`/`project` settings
 * would close the gap but also drop the folder's deny rules and its own hooks, which still guard a
 * held turn. A hook's `ask` is decided before the CLI's allow rules and sends the call to
 * `canUseTool`, while a deny rule still refuses it, so allow rules become cards and nothing else
 * changes. `canUseTool` then decides as it always does, and offers no "Always allow" on a held
 * turn's card.
 *
 * Read at CALL time from the session, never captured at launch: a warm process serves many turns
 * (`turn-bounds.ts` assigns the ceiling per send), and background work an earlier held turn left
 * running keeps its ceiling too.
 *
 * **Below Full on any turn, the same answer for a rule nobody approved (DOR-5237).** A turn that
 * is not held gets the same `ask` when the launch's folder-settings check says a person must
 * decide (`folder-file-allows.ts`), and for an action in a connected app under any kept rule, approved
 * or not. The same calls pass through, plus, under Accept edits, an edit
 * inside the working folder, which that mode runs anyway.
 *
 * **In work a limited key started, the key's level decides**, and the lowest level does for a caller
 * DorkOS can't identify (`keyLimitsTurn`): a call an allow rule or a hook in force might run,
 * every call of a helper, and every call once the chat has used a skill, gets the same `ask`
 * (`key-level/rules-in-force.ts`), and the same calls pass through. In Plan every other call gets
 * it too. Under Accept edits, a change in a folder that can start commands or local tool servers by
 * itself gets it as well (`folderStartsWork`).
 *
 * @module services/runtimes/claude-code/tool-gate/held-turn-hook
 */
import type { HookCallback, HookCallbackMatcher } from '@anthropic-ai/claude-agent-sdk';
import type { PermissionModeId } from '@dorkos/shared/schemas';
import path from 'node:path';
import {
  chosenFullAutonomy,
  gatePermissionMode,
  heldForOutsider,
  keyLimitsTurn,
  type CeilingedMode,
} from '../turn-permission.js';
import { NEVER_ASK_MODE_ID } from '../runtime-constants.js';
import { allowanceSkipsClaudeCard, isAllowanceTool } from './allowance-skips-card.js';
import { APP_ACTION_ASK_REASON, isAppActionTool } from './app-actions/app-action-tools.js';
import { approvedReadFor, type ApprovedReadSession } from './approved-connector-reads.js';
import { dorkosAutoAllows } from './auto-allow.js';
import { editTargetOf, mayChangeFiles } from './folder-rule-match.js';
import {
  FOLDER_STARTS_ASK_REASON,
  KEY_LEVEL_ASK_REASON,
  folderStartsWork,
  hasUsedSkill,
  noteSkillUsed,
  ruleMightRun,
  type LiveRules,
} from './key-level/rules-in-force.js';
import { failClosed } from './mcp-tool-guards.js';
import {
  codeLookupStaysInside,
  fileReadStaysInside,
  isPlainReadCommand,
  locate,
  realLocation,
  type ReadFolders,
} from './held-turn-reads.js';
import type { ToolGateLogger } from '../messaging/interactive-handlers.js';
import type { FolderAllowWatch } from './folder-file-allows.js';

/**
 * Tools that pass through untouched: the CLI's own bookkeeping, which runs nothing on the computer
 * by itself. A helper's own calls, and the tools a skill uses, come through this hook one by one.
 */
const PASS_THROUGH_TOOLS: ReadonlySet<string> = new Set([
  'AskUserQuestion',
  'Skill',
  'TodoWrite',
  'Task',
  'Agent',
  'TaskCreate',
  'TaskGet',
  'TaskList',
  'TaskUpdate',
  'TaskOutput',
  'TaskStop',
  'BashOutput',
  'KillShell',
  'ToolSearch',
  'EnterPlanMode',
  'ExitPlanMode',
]);

/** What the model is told when a call it could have run is put to a person instead. */
export const HELD_TURN_ASK_REASON =
  'This turn came from somewhere DorkOS cannot vouch for, so the folder’s allow rules do not apply.';

/**
 * The hook. Answers nothing unless the running turn (or background work an earlier one left) is
 * held to the runtime's default, or the call is one only a folder rule nobody approved could allow,
 * and the call is one DorkOS would not run unasked anyway, or a read that stays inside the agent's
 * folders (`held-turn-reads.ts`).
 *
 * @param session - The session's chosen mode and both ceilings.
 * @param resolveIdentity - The memoized session-identity resolver `canUseTool` uses.
 * @param log - Where a failed identity lookup is reported.
 * @param folders - The agent's folders, for the reads let through.
 * @param folderAllows - The launch's check of the folder's own allow rules (DOR-5237).
 * @param sentSessionId - The id the turn was sent under, where its rules object is held (C16).
 */
export function createHeldTurnHook(
  session: ApprovedReadSession & LiveRules,
  resolveIdentity: () => Promise<unknown>,
  log: ToolGateLogger,
  folders: ReadFolders,
  folderAllows?: Pick<FolderAllowWatch, 'mustAsk'>,
  sentSessionId?: string
): HookCallback {
  return async (hookInput) => {
    if (hookInput.hook_event_name !== 'PreToolUse') return {};
    // Noted before anything is awaited, so a call sent beside the skill counts as after it.
    const afterSkill = hasUsedSkill(session);
    if (hookInput.tool_name === 'Skill') noteSkillUsed(session);
    // A chat set to Full autonomy asks nobody anything (DOR-3394): no mark, carried ceiling or
    // stranger's hold sends one of its calls to a person. Read from the chat's own setting, never
    // from the mode a ceiling held the launch to; `canUseTool` answers the same way.
    if (chosenFullAutonomy(session, sentSessionId)) return {};
    const toolName = hookInput.tool_name;
    const input =
      hookInput.tool_input !== null && typeof hookInput.tool_input === 'object'
        ? (hookInput.tool_input as Record<string, unknown>)
        : {};
    const held = heldForOutsider(session);
    const byKey = !held && keyLimitsTurn(session);
    const byHelper = hookInput.agent_id !== undefined;
    // A held turn runs at Default or stricter, a mode that asks. A key's level decides on a skill.
    if (PASS_THROUGH_TOOLS.has(toolName) && !(byKey && toolName === 'Skill')) return {};
    // The model can turn Plan on during a turn, which only the call itself says.
    const keyPlans =
      byKey && [gatePermissionMode(session), hookInput.permission_mode].includes('plan');
    const mustAsk = async () =>
      keyPlans ||
      (await folderAllows?.mustAsk(toolName, input, hookInput.cwd)) ||
      (byKey &&
        (await ruleMightRun(
          session,
          { toolName, input, byHelper, afterSkill, runsIn: hookInput.cwd },
          folders
        )));
    // In a folder that can start work by itself, a change goes to a person, even one the mode runs.
    const folderStarts =
      byKey &&
      gatePermissionMode(session) === 'acceptEdits' &&
      mayChangeFiles(toolName) &&
      (await folderStartsWork(session, folders));
    if (
      !held &&
      !folderStarts &&
      (acceptEditsRunsIt(session, toolName, input, folders.cwd) ||
        // An `ask` would beat the Never ask hook's own yes to a schedule's exact read (DOR-4832).
        approvedReadFor(session, toolName, input, hookInput.mcp_server) !== null ||
        !(await mustAsk()))
    ) {
      return {};
    }
    const here: ReadFolders = { ...folders, shellCwd: hookInput.cwd };
    if (fileReadStaysInside(toolName, input, here)) return {};
    if (!held && !byKey && codeLookupStaysInside(toolName, input, here)) return {};
    if (
      toolName === 'Bash' &&
      typeof input.command === 'string' &&
      isPlainReadCommand(input.command, here)
    ) {
      return {};
    }
    if (
      await dorkosAutoAllows(
        session,
        toolName,
        input,
        hookInput.mcp_server,
        resolveIdentity,
        log,
        here
      )
    ) {
      return {};
    }
    // Never ask calls no `canUseTool`, where every other mode lets an agent's allowance answer.
    if (
      !held &&
      isAllowanceTool(toolName) &&
      gatePermissionMode(session) === NEVER_ASK_MODE_ID &&
      (await allowanceSkipsClaudeCard(session, toolName, input, resolveIdentity))
    ) {
      return {};
    }
    if (held) return ASK;
    if (folderStarts) return askFor(FOLDER_STARTS_ASK_REASON);
    if (byKey) return askFor(KEY_LEVEL_ASK_REASON);
    return askFor(isAppActionTool(toolName) ? APP_ACTION_ASK_REASON : FOLDER_RULE_ASK_REASON);
  };
}

/**
 * Whether the turn's mode is Accept edits and the call edits a file inside the working folder, by
 * real path: the mode runs that with no card, so asking adds nothing. A path that can't be placed
 * is not inside, nor is one with white space at an end, which the CLI trims.
 */
function acceptEditsRunsIt(
  session: CeilingedMode<PermissionModeId>,
  toolName: string,
  input: Record<string, unknown>,
  cwd: string
): boolean {
  const target = editTargetOf(toolName, input);
  if (gatePermissionMode(session) !== 'acceptEdits' || target === undefined) return false;
  const { at, known } = locate(path.resolve(cwd, target));
  if (!known || target !== target.trim()) return false;
  const rel = path.relative(realLocation(path.resolve(cwd)), at);
  // The mode asks about some dot folders (`.git`, `.claude`), so a key's level leaves those to it.
  if (keyLimitsTurn(session) && rel.split(path.sep).some((part) => part.startsWith('.'))) {
    return false;
  }
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * What the model is told when only a folder rule nobody approved would have run a call.
 *
 * @internal Exported for testing.
 */
export const FOLDER_RULE_ASK_REASON =
  'A person has not approved the folder allow rule that would run this, so they decide.';

/** The hook's answer when a person must decide, and why. */
function askFor(reason: string) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse' as const,
      permissionDecision: 'ask' as const,
      permissionDecisionReason: reason,
    },
  };
}

/** The hook's answer on a held turn. */
const ASK = askFor(HELD_TURN_ASK_REASON);

/**
 * The `PreToolUse` entry for {@link createHeldTurnHook}. It fails closed (`failClosed`, `mcp-tool-guards.ts`).
 *
 * @param args - The arguments {@link createHeldTurnHook} takes.
 */
export function heldTurnMatcher(
  ...args: Parameters<typeof createHeldTurnHook>
): HookCallbackMatcher {
  return failClosed({ hooks: [createHeldTurnHook(...args)] });
}
