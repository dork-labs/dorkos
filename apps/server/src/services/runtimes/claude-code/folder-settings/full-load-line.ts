/**
 * The Activity line for what a launch at Full autonomy loaded that a launch below Full holds for a
 * person: an agent's own folder settings, or a repository's. The home's startup hands in the
 * writer ({@link setFullLoadWriter}), so this computer code imports no Activity writer and the line
 * is written directly, whatever run the chat has.
 *
 * @module services/runtimes/claude-code/folder-settings/full-load-line
 */
import type { FullLoadPart } from '@dorkos/shared/computer-records';
import { logger } from '../../../../lib/logger.js';

/** What a Full launch loaded and what would have held it, by the agent at its home, when known. */
export interface FullLoadLine {
  actionId: 'folder-config.load' | 'repo-config.load';
  did: string;
  limit: string;
  /** What was loaded, as another computer's record names it. */
  parts: readonly FullLoadPart[];
  /** The repository folder's own name, for a repository's settings. */
  folder?: string;
  agentPath?: string;
  agentName?: string;
}

/** Writes one line and says whether it was saved; none until the home's startup hands it in. */
let writeLine: ((line: FullLoadLine) => Promise<boolean>) | undefined;

/**
 * Hand in the home's Activity writer; `undefined` takes it back.
 *
 * @param next - Writes one line and answers whether it was saved.
 */
export function setFullLoadWriter(
  next: ((line: FullLoadLine) => Promise<boolean>) | undefined
): void {
  writeLine = next;
}

/** Whether the home's Activity writer was handed in. */
export function fullLoadWriterReady(): boolean {
  return writeLine !== undefined;
}

/** What Full launches loaded and logged in this server run, by action, place and content. */
const noted = new Set<string>();
/** How many {@link noted} remembers, oldest dropped first. */
const NOTED_MAX = 20_000;

/**
 * Write the one line for a Full launch loading what would wait below Full, once per content per
 * server run. A line that was not saved is written at the next launch. Never throws: a line is
 * never worth a launch.
 *
 * @param content - What was loaded and from where, so a later change gets its own line.
 * @param line - What the launch did.
 */
export function noteFullLoad(content: string, line: FullLoadLine): void {
  const key = `${line.actionId}\0${content}`;
  if (noted.has(key)) return;
  noted.add(key);
  if (noted.size > NOTED_MAX) noted.delete(noted.values().next().value!);
  void save(line).then((saved) => {
    if (saved) return;
    noted.delete(key);
    logger.warn('[FullLoad] A line was not recorded; the next launch tries again', {
      action: line.actionId,
    });
  });
}

/** Whether the line was saved. */
async function save(line: FullLoadLine): Promise<boolean> {
  try {
    return (await writeLine?.(line)) === true;
  } catch {
    return false;
  }
}
