/**
 * A command written inside a skill's or slash command's own text, in work a limited key started or
 * a turn held for words DorkOS can't vouch for ({@link heldForOutsider}). Claude Code runs such a
 * command while it loads the skill, where no card can be shown, so it runs only when it is a plain
 * read inside the agent's folders. Anything else is refused while the rest of the skill goes on,
 * the chat and the model are told, and Activity records it.
 *
 * @module services/runtimes/claude-code/tool-gate/key-level/skill-commands
 */
import type { HookCallback, HookCallbackMatcher } from '@anthropic-ai/claude-agent-sdk';
import type { StreamEvent } from '@dorkos/shared/types';
import { recordRuntimeRefusal } from '../../audit-tool-hooks.js';
import {
  chosenFullAutonomy,
  heldForOutsider,
  keyLimitsTurn,
  type CeilingedMode,
} from '../../turn-permission.js';
import { isPlainReadCommand, type ReadFolders } from '../held-turn-reads.js';
import { failClosed } from '../mcp-tool-guards.js';
import { noteSkillUsed } from './rules-in-force.js';

/** What a refusal says: its record's type, the chat's line and the model's. */
interface Refusal {
  type: string;
  reason: string;
  message: string;
}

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
  "A command inside this skill didn't run, because the program that started this work isn't allowed to run it. Trying again won't help. Ask the owner to run the skill.";

/**
 * What the chat says in a held turn.
 *
 * @internal Exported for testing.
 */
export const HELD_SKILL_COMMAND_REASON =
  'DorkOS can’t confirm the owner started all of this work, so a command inside this skill didn’t run. To run it, use the skill in a new chat on the computer running DorkOS.';

/**
 * What the model is told in a held turn.
 *
 * @internal Exported for testing.
 */
export const HELD_SKILL_COMMAND_DENIAL =
  "A command inside this skill didn't run, because DorkOS can't confirm the owner started all of this work. Trying again won't help. Ask the owner to run the skill in a new chat on the computer running DorkOS.";

const BY_KEY: Refusal = {
  type: 'key_level',
  reason: SKILL_COMMAND_REASON,
  message: SKILL_COMMAND_DENIAL,
};
const HELD: Refusal = {
  type: 'held_turn',
  reason: HELD_SKILL_COMMAND_REASON,
  message: HELD_SKILL_COMMAND_DENIAL,
};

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
    if (chosenFullAutonomy(session, sentSessionId)) return {};
    const held = heldForOutsider(session);
    if (!held && !keyLimitsTurn(session)) return {};
    // A key's work can be held too; the held line is right for both.
    const refusal = held ? HELD : BY_KEY;
    const { tool_name: toolName, tool_input: input, tool_use_id: toolCallId } = hookInput;
    const here: ReadFolders = { ...folders, shellCwd: hookInput.cwd };
    if (toolName === 'Bash' && isPlainReadCommand(input.command, here)) return {};
    session.eventQueue.push({
      type: 'permission_denied',
      data: {
        toolCallId,
        toolName: 'Skill',
        reasonType: refusal.type,
        reason: refusal.reason,
        message: refusal.message,
      },
    });
    session.eventQueueNotify?.();
    if (auditTurn) {
      recordRuntimeRefusal(
        'claude-code',
        auditTurn,
        { toolCallId, toolName, input },
        refusal.reason
      );
    }
    return {
      hookSpecificOutput: {
        hookEventName: 'PreSkillShellCommand' as const,
        permissionDecision: 'deny' as const,
        permissionDecisionReason: refusal.message,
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

/**
 * Every hook a skill needs: the one above, and a note that a typed one was used
 * ({@link noteSkillUsed}). The tool hook notes the ones the model calls.
 *
 * @param args - What {@link skillCommandMatcher} takes.
 */
export function skillHooks(...args: Parameters<typeof skillCommandMatcher>) {
  const noteTyped: HookCallback = async () => {
    noteSkillUsed(args[0]);
    return {};
  };
  return {
    UserPromptExpansion: [failClosed({ hooks: [noteTyped] })],
    PreSkillShellCommand: [skillCommandMatcher(...args)],
  };
}
