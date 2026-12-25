/**
 * Claude Code's own setup paths and Activity record (DOR-3483).
 * The shared watch compares a snapshot at launch and at each turn's end; a
 * change is one Activity line by the agent at its home, on every run and in
 * turns the agent starts itself. A change since a look an earlier run of DorkOS
 * saved is DorkOS's own line instead: nobody saw who made it. The home's
 * startup hands in the writer
 * ({@link setOwnFolderWriter}), then has every home with a saved look checked
 * once ({@link noteChangesSinceLastRun}).
 *
 * @module services/runtimes/claude-code/folder-settings/own-folder-watch
 */
import { logger } from '../../../../lib/logger.js';
import { observeOwnFolder, savedLooks, type LookOwner } from '../../shared/policy/own-folder.js';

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

/** One Activity line about an agent's own folder, by the agent at its home unless `unseen`. */
export interface OwnFolderLine {
  actionId: string;
  did: string;
  limit: string;
  agentPath: string;
  agentName?: string;
  /** The chat the change was found in; none when `unseen`. */
  sessionId?: string;
  /** The whole sentence for a change nobody saw being made, which DorkOS reports itself. */
  unseen?: string;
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

/**
 * Look at a home's open folder setup, write one Activity line if it changed
 * since the last look, and remember this look once that line is saved: a line
 * that was not is written at the next look. Never throws.
 *
 * @param watch - The home, the agent and the chat.
 * @param when - Whether the look is at a launch, at a turn's end, or at DorkOS's own start.
 */
export async function noteOwnFolderChanges(
  watch: LookOwner,
  when: 'launch' | 'turn-end' | 'startup'
): Promise<void> {
  try {
    await observeOwnFolder(
      watch,
      CLAUDE_SETUP,
      async (changed, earlierRun) => {
        const files = describe(changed);
        const saved = await writeLine?.({
          actionId: 'files.own-folder',
          did: earlierRun
            ? `folder setup changed: ${files}`
            : `changed its own folder setup: ${files}`,
          limit:
            "its file tools can't change these, and a changed hook or MCP server waits for a person",
          agentPath: watch.home,
          ...(watch.agentName ? { agentName: watch.agentName } : {}),
          ...(earlierRun
            ? {
                unseen:
                  `${watch.agentName ?? 'An agent'}’s folder setup changed while DorkOS wasn’t ` +
                  'watching. DorkOS can’t tell who changed it.',
              }
            : { sessionId: watch.sessionId }),
          facts: {
            changed: changed.slice(0, 50),
            changedCount: changed.length,
            seenAt: when,
            ...(earlierRun ? { lastLookSessionId: earlierRun.sessionId } : {}),
          },
        });
        if (!saved) {
          logger.warn('[OwnFolder] A change was not recorded; the next look tries again', {
            home: watch.home,
          });
        }
        return saved === true;
      },
      when === 'startup'
    );
  } catch (err) {
    logger.warn("[OwnFolder] Could not check an agent's own folder setup for changes", {
      home: watch.home,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Compare every home an earlier run looked at with its saved look, and write one Activity line for
 * each that changed, saying whose folder it is. A home this run already looked at is left to its
 * own looks. One home at a time, so a start with many agents stays quick. Never throws.
 */
export async function noteChangesSinceLastRun(): Promise<void> {
  try {
    for (const owner of await savedLooks(CLAUDE_SETUP)) {
      await noteOwnFolderChanges(owner, 'startup');
    }
  } catch (err) {
    logger.warn("[OwnFolder] Could not check agents' folder setup at startup", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
