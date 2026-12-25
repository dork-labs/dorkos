/**
 * Claude Code's own setup paths and Activity record (DOR-3483).
 * The shared watch compares a snapshot at launch and at each turn's end; a
 * change is one Activity line by the agent at its home, on every run and in
 * turns the agent starts itself. The home's startup hands in the writer
 * ({@link setOwnFolderWriter}).
 *
 * @module services/runtimes/claude-code/folder-settings/own-folder-watch
 */
import { logger } from '../../../../lib/logger.js';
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

/** One Activity line about an agent's own folder, acted by the agent at its home. */
export interface OwnFolderLine {
  actionId: string;
  did: string;
  limit: string;
  agentPath: string;
  agentName?: string;
  sessionId: string;
  facts: Record<string, unknown>;
}

/** Writes one line and says whether it was saved; none until the home's startup hands it in. */
let writeLine: ((line: OwnFolderLine) => Promise<boolean>) | undefined;

/**
 * Hand in the home's Activity writer; `undefined` takes it back. This computer code imports no
 * Activity writer of its own.
 *
 * @param next - Writes one line and answers whether it was saved.
 */
export function setOwnFolderWriter(
  next: ((line: OwnFolderLine) => Promise<boolean>) | undefined
): void {
  writeLine = next;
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
 * since the last look, and remember this look once that line is saved: a line
 * that was not is written at the next look. Never throws.
 *
 * @param watch - The home, the agent and the chat.
 * @param when - Whether the look is at a launch or at a turn's end.
 */
export async function noteOwnFolderChanges(
  watch: OwnFolderWatch,
  when: 'launch' | 'turn-end'
): Promise<void> {
  try {
    await observeOwnFolder(watch.home, CLAUDE_SETUP, async (changed) => {
      const saved = await writeLine?.({
        actionId: 'files.own-folder',
        did: `changed its own folder setup: ${describe(changed)}`,
        limit:
          "its file tools can't change these, and a changed hook or MCP server waits for a person",
        agentPath: watch.home,
        ...(watch.agentName ? { agentName: watch.agentName } : {}),
        sessionId: watch.sessionId,
        facts: { changed: changed.slice(0, 50), changedCount: changed.length, seenAt: when },
      });
      if (!saved) {
        logger.warn('[OwnFolder] A change was not recorded; the next look tries again', {
          home: watch.home,
        });
      }
      return saved === true;
    });
  } catch (err) {
    logger.warn("[OwnFolder] Could not check an agent's own folder setup for changes", {
      home: watch.home,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
