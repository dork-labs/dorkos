/**
 * Claude Code's own setup paths and Activity record (DOR-3483).
 * The shared watch compares a snapshot at launch and at each turn's end. A
 * change found at a turn's end is one Activity line by the agent at its home, on
 * every run and in turns the agent starts itself. A change found at a launch, or
 * since a look an earlier run of DorkOS saved, is DorkOS's own line instead:
 * nobody saw who made it. So is a first look. The home's startup hands in the writer
 * ({@link setOwnFolderWriter}), then has every home with a saved look checked
 * once ({@link noteChangesSinceLastRun}).
 *
 * @module services/runtimes/claude-code/folder-settings/own-folder-watch
 */
import path from 'node:path';
import { logger } from '../../../../lib/logger.js';
import {
  observeOwnFolder,
  savedLooks,
  type LookFinding,
  type LookOwner,
  type LookTime,
} from '../../shared/policy/own-folder.js';

/** The parts of a Claude Code agent's setup it can open and watch. */
export const CLAUDE_SETUP = ['.claude', '.agents', '.mcp.json'] as const;
/**
 * The lock Claude Code writes for its own scheduler, so a change to it is nobody's change to the
 * setup. Only this watch leaves it out, and only while it is a regular file: the check for links
 * leading outside the home still sees it. Exactly this path; never widen it to a pattern.
 */
const CLAUDE_LOCK = path.join('.claude', 'scheduled_tasks.lock');
/** How many files a line names before "and N more". */
const NAMED_IN_LINE = 5;

/** The files a line names, with a count for the rest. */
function describe(files: readonly string[]): string {
  const named = files.slice(0, NAMED_IN_LINE).join(', ');
  const rest = files.length - NAMED_IN_LINE;
  return rest > 0 ? `${named} and ${rest} more` : named;
}

/** One Activity line about an agent's own folder, by the agent at its home unless `byDorkOS`. */
export interface OwnFolderLine {
  actionId: string;
  did: string;
  limit: string;
  agentPath: string;
  agentName?: string;
  /** The chat the change was found in; none when `byDorkOS`. */
  sessionId?: string;
  /** The whole sentence for a line DorkOS writes itself: a first look, or a change nobody saw. */
  byDorkOS?: string;
  facts: Record<string, unknown>;
  /** What the look found, for a writer whose words are its home's own. */
  finding: LookFinding;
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

/** Whether the home's Activity writer was handed in. */
export function ownFolderWriterReady(): boolean {
  return writeLine !== undefined;
}

/** What a line says it did, and DorkOS's own sentence unless the agent's turn did it. */
function wordsFor(
  found: LookFinding,
  agentName: string | undefined
): Pick<OwnFolderLine, 'did' | 'byDorkOS'> {
  const files = describe(found.changed);
  const whose = `${agentName ?? 'An agent'}’s folder setup`;
  switch (found.kind) {
    case 'in-turn':
      return { did: `changed its own folder setup: ${files}` };
    case 'before-turn':
      return {
        did: `folder setup changed: ${files}`,
        byDorkOS: `${whose} changed. DorkOS can’t tell who changed it.`,
      };
    case 'while-off':
      return {
        did: `folder setup changed: ${files}`,
        byDorkOS: `${whose} changed while DorkOS wasn’t watching. DorkOS can’t tell who changed it.`,
      };
    case 'first-look':
      return {
        did: 'started watching folder setup',
        byDorkOS:
          `DorkOS started watching ${agentName ?? 'an agent'}’s folder setup. ` +
          'Earlier changes may not be listed.',
      };
  }
}

/**
 * Look at a home's open folder setup, write one Activity line if it changed
 * since the last look or there was none, and remember this look once that line is saved: a line
 * that was not is written at the next look. Never throws.
 *
 * @param watch - The home, the agent and the chat.
 * @param when - Whether the look is at a launch, at a turn's end, or at DorkOS's own start.
 */
export async function noteOwnFolderChanges(watch: LookOwner, when: LookTime): Promise<void> {
  try {
    const record = async (found: LookFinding): Promise<boolean> => {
      const { changed, lastLookSessionId } = found;
      const words = wordsFor(found, watch.agentName);
      const saved = await writeLine?.({
        actionId: 'files.own-folder',
        ...words,
        limit:
          "its file tools can't change these, and a changed hook or MCP server waits for a person",
        agentPath: watch.home,
        ...(watch.agentName ? { agentName: watch.agentName } : {}),
        ...(words.byDorkOS ? {} : { sessionId: watch.sessionId }),
        facts: {
          changed: changed.slice(0, 50),
          changedCount: changed.length,
          seenAt: when,
          ...(words.byDorkOS && lastLookSessionId ? { lastLookSessionId } : {}),
        },
        finding: found,
      });
      if (!saved) {
        logger.warn('[OwnFolder] A line was not recorded; the next look tries again', {
          home: watch.home,
        });
      }
      return saved === true;
    };
    await observeOwnFolder(watch, CLAUDE_SETUP, when, record, CLAUDE_LOCK);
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
