/**
 * A Claude Code tool call that reads outside text marks its turn before it runs (DOR-3969, spec
 * §4.7): `WebFetch`, `WebSearch`, any MCP server's tool but DorkOS's own, a `Bash` command that
 * fetches from the network, and a `Read` or `Grep` in a folder of outside files (DOR-5236;
 * `shared/tools/outside-text-tools.ts` decides which). In a chat a person cleared of its launcher's
 * mark, a `Read`, `Grep` or `Bash` that may reach a file changed since the launcher took outside
 * words marks too, with the launcher's sources (`shared/tools/cleared-file-reads.ts`).
 *
 * A `PreToolUse` hook, because it fires in every mode, `bypassPermissions` included, for a helper's
 * calls as well as the turn's own, and before the tool runs. So the page is never in the model's
 * hands before the mark is, and a send the model makes after reading it is already held. The hook
 * only marks: it never asks or changes the call. A later hook may still refuse the call; the mark
 * stays, which is the safer side. A mark that cannot be placed refuses the call instead, since a
 * hook that throws would let the tool run unmarked, and the refusal leaves its own row.
 *
 * Each mark is a record on the chat's run (`shared/policy/mark-report.ts`); the space places it. A read
 * of a room's posted file stands for its post's sources there (spec `fewer-asks` §8.2.1). The file
 * could change between that check and the read, so {@link OUTSIDE_TEXT_AFTER} says when the call
 * ended and the space checks it again (`mark-record/tied-reads.ts`).
 *
 * @module services/runtimes/claude-code/tool-gate/outside-text-hook
 */
import type { HookCallbackMatcher } from '@anthropic-ai/claude-agent-sdk';
import {
  reportClearedRead,
  reportOutsideRead,
  reportReadEnded,
} from '../../shared/policy/mark-report.js';
import { reportMarkRefused } from '../../shared/policy/mark-refusal-report.js';
import {
  CLAUDE_CODE_OUTSIDE_TEXT_MATCHER,
  clearedReadSources,
  noteMarkedFileRead,
  toolReadsOutsideText,
  withMcpEndpoint,
} from '../../shared/tools/outside-text-tools.js';
import { outsideTextSourceOf } from '../../shared/tools/outside-text-source.js';

/**
 * What the model is told when the turn could not be marked, so the read did not run.
 *
 * @internal Exported for testing.
 */
export const UNMARKED_REFUSAL =
  'DorkOS could not record that this turn reads outside text, so this tool did not run.';

/** A bound on calls that never ended, far above one turn's calls. */
const MAX_OPEN_READS = 1_000;

/** Calls that read a room's file, by id, with their chat: the space hears when each ends. */
const roomFileReads = new Map<string, string>();

/** Keep a call whose end the space needs, dropping the oldest past the bound. */
function keepRoomFileRead(callId: string, sessionId: string): void {
  roomFileReads.delete(callId);
  roomFileReads.set(callId, sessionId);
  if (roomFileReads.size > MAX_OPEN_READS) {
    roomFileReads.delete(roomFileReads.keys().next().value!);
  }
}

/**
 * The `PostToolUse` and `PostToolUseFailure` entry: a room file read tied before the call is
 * checked again now it has run, and marked by the space if the file changed.
 */
export const OUTSIDE_TEXT_AFTER: HookCallbackMatcher = {
  matcher: CLAUDE_CODE_OUTSIDE_TEXT_MATCHER,
  hooks: [
    async (hookInput) => {
      if (
        hookInput.hook_event_name !== 'PostToolUse' &&
        hookInput.hook_event_name !== 'PostToolUseFailure'
      ) {
        return {};
      }
      const sessionId = roomFileReads.get(hookInput.tool_use_id);
      if (sessionId === undefined) return {};
      roomFileReads.delete(hookInput.tool_use_id);
      try {
        reportReadEnded(sessionId, hookInput.tool_use_id);
      } catch {
        // The file could not be checked again: mark the read as nobody's.
        reportOutsideRead(sessionId, { kind: 'unknown' });
      }
      return {};
    },
  ],
};

/**
 * The `PreToolUse` entry for one launch.
 *
 * @param sessionId - The chat's current id, read at call time: the CLI may rename it mid-turn.
 * @param agentPath - The agent the turn acts as, from its verified identity, if any.
 */
export function outsideTextHookMatcher(
  sessionId: () => string,
  agentPath?: string | null
): HookCallbackMatcher {
  return {
    matcher: CLAUDE_CODE_OUTSIDE_TEXT_MATCHER,
    hooks: [
      async (hookInput) => {
        if (hookInput.hook_event_name !== 'PreToolUse') return {};
        const place = {
          ...(typeof hookInput.cwd === 'string' ? { cwd: hookInput.cwd } : {}),
          ...(agentPath ? { agentHome: agentPath } : {}),
        };
        const input = 'tool_input' in hookInput ? hookInput.tool_input : undefined;
        let reads: boolean;
        try {
          reads = toolReadsOutsideText('claude-code', hookInput.tool_name, input, place);
        } catch {
          // A call that could not be read counts as one that reads outside text.
          reads = true;
        }
        let id = hookInput.session_id;
        try {
          id = sessionId();
          // A chat cleared of its launcher's mark owes the launcher's sources on a changed file.
          const owed = clearedReadSources('claude-code', id, hookInput.tool_name, input, place.cwd);
          noteMarkedFileRead('claude-code', id, hookInput.tool_name, input, place);
          if (!reads && owed.length === 0) return {};
          if (reads) {
            const source = withMcpEndpoint(
              'claude-code',
              id,
              outsideTextSourceOf('claude-code', hookInput.tool_name, input, place.cwd)
            );
            const callId = hookInput.tool_use_id || undefined;
            reportOutsideRead(id, source, callId);
            if (callId && source.kind === 'file-place' && source.place === 'room-attachments') {
              keepRoomFileRead(callId, id);
            }
          }
          if (owed.length > 0) reportClearedRead(id);
          return {};
        } catch {
          reportMarkRefused(id, hookInput.tool_name, 'unmarked-read');
          return {
            hookSpecificOutput: {
              hookEventName: 'PreToolUse' as const,
              permissionDecision: 'deny' as const,
              permissionDecisionReason: UNMARKED_REFUSAL,
            },
          };
        }
      },
    ],
  };
}
