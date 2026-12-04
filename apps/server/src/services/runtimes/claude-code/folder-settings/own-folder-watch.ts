/**
 * Claude Code's own setup paths and Activity record (DOR-3483).
 * The shared watch compares a snapshot at launch and at each turn's end.
 *
 * @module services/runtimes/claude-code/folder-settings/own-folder-watch
 */
import { logger } from '../../../../lib/logger.js';
import { recordFullAction } from '../../../core/turn-power/full-autonomy.js';

import { observeOwnFolder } from '../../shared/policy/own-folder.js';

/** The parts of a Claude Code agent's setup it can open and watch. */
export const CLAUDE_SETUP = ['.claude', '.agents', '.mcp.json'] as const;
/** How many files a line names before "and N more". */
const NAMED_IN_LINE = 5;

/** The files a line names, with a count for the rest. */
function describe(files: readonly string[]): string {
  const named = files.slice(0, NAMED_IN_LINE).join(', ');
  const rest = files.length - NAMED_IN_LINE;
  return rest > 0 ? `${named} and ${rest} more` : named;
}

/** Who changed what, for the line. */
export interface OwnFolderWatch {
  /** The agent home. */
  home: string;
  /** What to call the agent. */
  agentName?: string;
  /** The chat the look is taken for. */
  sessionId: string;
}

/**
 * Look at a home's open folder setup, write one Activity line if it changed
 * since the last look, and remember this look. Never throws.
 *
 * @param watch - The home, the agent and the chat.
 * @param when - Whether the look is at a launch or at a turn's end.
 */
export async function noteOwnFolderChanges(
  watch: OwnFolderWatch,
  when: 'launch' | 'turn-end'
): Promise<void> {
  try {
    const changed = await observeOwnFolder(watch.home, CLAUDE_SETUP);
    if (changed.length === 0) return;
    recordFullAction({
      actionId: 'files.own-folder',
      did: `changed its own folder setup: ${describe(changed)}`,
      limit:
        "its file tools can't change these, and a changed hook or MCP server waits for a person",
      agentPath: watch.home,
      ...(watch.agentName ? { agentName: watch.agentName } : {}),
      sessionId: watch.sessionId,
      facts: { changed: changed.slice(0, 50), changedCount: changed.length, seenAt: when },
    });
  } catch (err) {
    logger.warn("[OwnFolder] Could not check an agent's own folder setup for changes", {
      home: watch.home,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
