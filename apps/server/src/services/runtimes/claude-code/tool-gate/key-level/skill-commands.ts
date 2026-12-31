/**
 * A command written inside a skill's or slash command's own text, in work a limited key started.
 * Claude Code runs such a command while it loads the skill, where no card can be shown, so it runs
 * only when it is a plain read inside the agent's folders. Anything else is refused while the
 * rest of the skill goes on, the chat and the program are told, and Activity records it.
 *
 * @module services/runtimes/claude-code/tool-gate/key-level/skill-commands
 */
import type { HookCallback, HookCallbackMatcher } from '@anthropic-ai/claude-agent-sdk';
import type { StreamEvent } from '@dorkos/shared/types';
import { recordRuntimeRefusal } from '../../audit-tool-hooks.js';
import { chosenFullAutonomy, keyLimitsTurn, type CeilingedMode } from '../../turn-permission.js';
import { isPlainReadCommand, type ReadFolders } from '../held-turn-reads.js';
import { failClosed } from '../mcp-tool-guards.js';

/** Why a denial record was written: the key's level. */
const KEY_LEVEL_REASON_TYPE = 'key_level';

/**
 * What the chat says.
 *
 * @internal Exported for testing.
 */
export const SKILL_COMMAND_REASON =
  'A program started this work, so a command inside this skill didn’t run. To run it, use the skill yourself.';

/**
 * What the program is told.
 *
 * @internal Exported for testing.
 */
export const SKILL_COMMAND_DENIAL =
  "A command inside this skill didn't run, because this key's level doesn't allow it. Trying again won't help. Ask the owner to run the skill.";

/** What the hook reads from the session, and where it leaves the chat's line. */
type SkillCommandSession = CeilingedMode<string> & {
  eventQueue: StreamEvent[];
  eventQueueNotify?: () => void;
};

/**
 * The hook.
 *
 * @param session - The chat's live session, read when the command is about to run.
 * @param folders - The agent's folders, for the reads let through.
 * @param sentSessionId - The id the turn was sent under.
 * @param auditTurn - The turn a refusal is recorded for; none records nothing.
 */
function skillCommandHook(
  session: SkillCommandSession,
  folders: ReadFolders,
  sentSessionId?: string,
  auditTurn?: Parameters<typeof recordRuntimeRefusal>[1]
): HookCallback {
  return async (hookInput) => {
    if (hookInput.hook_event_name !== 'PreSkillShellCommand') return {};
    if (!keyLimitsTurn(session) || chosenFullAutonomy(session, sentSessionId)) return {};
    const { tool_name: toolName, tool_input: input, tool_use_id: toolCallId } = hookInput;
    const here: ReadFolders = { ...folders, shellCwd: hookInput.cwd };
    if (toolName === 'Bash' && isPlainReadCommand(input.command, here)) return {};
    session.eventQueue.push({
      type: 'permission_denied',
      data: {
        toolCallId,
        toolName: 'Skill',
        reasonType: KEY_LEVEL_REASON_TYPE,
        reason: SKILL_COMMAND_REASON,
        message: SKILL_COMMAND_DENIAL,
      },
    });
    session.eventQueueNotify?.();
    if (auditTurn) {
      recordRuntimeRefusal(
        'claude-code',
        auditTurn,
        { toolCallId, toolName, input },
        SKILL_COMMAND_REASON
      );
    }
    return {
      hookSpecificOutput: {
        hookEventName: 'PreSkillShellCommand' as const,
        permissionDecision: 'deny' as const,
        permissionDecisionReason: SKILL_COMMAND_DENIAL,
      },
    };
  };
}

/**
 * The `PreSkillShellCommand` entry. It fails closed.
 *
 * @param args - The session, the agent's folders, the id the turn was sent under, and the turn
 *   Activity records a refusal for.
 */
export function skillCommandMatcher(
  ...args: Parameters<typeof skillCommandHook>
): HookCallbackMatcher {
  return failClosed({ hooks: [skillCommandHook(...args)] });
}
