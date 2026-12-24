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
 * hook that throws would let the tool run unmarked.
 *
 * A read of a room's posted file stands for its post's sources (spec `fewer-asks` §8.2.1), judged
 * before the tool runs. The file could change between that check and the read, so
 * {@link OUTSIDE_TEXT_AFTER} checks it again when the call ends, and marks the read as a room
 * attachment's if it changed. A call with no id to find it by again is never tied.
 *
 * @module services/runtimes/claude-code/tool-gate/outside-text-hook
 */
import type { HookCallbackMatcher } from '@anthropic-ai/claude-agent-sdk';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import {
  markRunningTurnOutsider,
  roomFileReadSources,
} from '../../../core/turn-power/turn-levels.js';
import {
  CLAUDE_CODE_OUTSIDE_TEXT_MATCHER,
  clearedReadSources,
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

/** A tied read of a room's file, waiting for its call to end so the file can be checked again. */
interface TiedRead {
  sessionId: string;
  agentPath: string | undefined;
  /** The read itself, marked if the file changed. */
  source: ReadMarkSource;
  unchanged: () => boolean;
}

/** A bound on reads left waiting by calls that never ended, far above one turn's calls. */
const MAX_TIED_READS = 1_000;

/** Tied reads by tool call id, until the call ends. */
const tiedReads = new Map<string, TiedRead>();

/** Mark the turn for one read, keeping a tied room file's read to check when its call ends. */
function markRead(
  sessionId: string,
  agentPath: string | undefined,
  read: ReadMarkSource,
  callId?: string
) {
  const tie = roomFileReadSources(read);
  // Without the call's id the file can't be checked again after the read, so the read is not tied.
  const sources = tie.unchanged && !callId ? [read] : tie.sources;
  for (const source of sources) markRunningTurnOutsider(sessionId, agentPath, source);
  if (!tie.unchanged || !callId) return;
  tiedReads.delete(callId);
  tiedReads.set(callId, { sessionId, agentPath, source: read, unchanged: tie.unchanged });
  while (tiedReads.size > MAX_TIED_READS) {
    // The oldest waited longest: mark it now rather than forget it.
    const [oldest, tied] = tiedReads.entries().next().value!;
    tiedReads.delete(oldest);
    markRunningTurnOutsider(tied.sessionId, tied.agentPath, tied.source);
  }
}

/**
 * The `PostToolUse` and `PostToolUseFailure` entry: a room file read tied before the call is
 * checked again now it has run, and marked as a room attachment's read if the file changed.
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
      const tied = tiedReads.get(hookInput.tool_use_id);
      if (!tied) return {};
      tiedReads.delete(hookInput.tool_use_id);
      let same = false;
      try {
        same = tied.unchanged();
      } catch {
        // A check that cannot run counts as a changed file.
      }
      if (!same) markRunningTurnOutsider(tied.sessionId, tied.agentPath, tied.source);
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
        try {
          const id = sessionId();
          // A chat cleared of its launcher's mark owes the launcher's sources on a changed file.
          const owed = clearedReadSources('claude-code', id, hookInput.tool_name, input, place.cwd);
          if (!reads && owed.length === 0) return {};
          if (reads) {
            const source = withMcpEndpoint(
              'claude-code',
              id,
              outsideTextSourceOf('claude-code', hookInput.tool_name, input, place.cwd)
            );
            markRead(id, agentPath ?? undefined, source, hookInput.tool_use_id);
          }
          for (const source of owed) markRunningTurnOutsider(id, agentPath ?? undefined, source);
          return {};
        } catch {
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
