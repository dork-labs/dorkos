/**
 * What memory context a turn starts with, as counts only (spec `fewer-asks` W4): how many lines of
 * the agent's `MEMORY.md` carry a stamp saying they were saved beside words DorkOS can't vouch for,
 * and how many pending edits wait for a clean turn. Never a note's text.
 *
 * @module server/services/memory/memory-context-counts
 */
import { BUILTIN_MEMORY_PROVIDER_ID, type AgentMemoryRef } from '@dorkos/shared/memory-provider';
import { MEMORY_PENDING_EDITS_NOTE } from '@dorkos/shared/memory-tidy';
import { parseNoteLine } from '@dorkos/memory';

import { getMemoryProvider } from './index.js';
import { parsePendingEdits } from './pending-edits.js';

/** The two counts; each is `null` when it could not be read. */
export interface MemoryContextCounts {
  /** `MEMORY.md` lines whose stamp says outside words. */
  stampedLines: number | null;
  /** Pending edits waiting for a clean turn. */
  pendingEdits: number | null;
}

/** Both counts unknown. */
export const UNKNOWN_MEMORY_CONTEXT: MemoryContextCounts = {
  stampedLines: null,
  pendingEdits: null,
};

/**
 * Count the memory context one agent's turn starts with. Only the builtin backend can tell a
 * stamped line, so any other answers both `null`. Never throws.
 *
 * @param ref - Whose memory.
 */
export async function countMemoryContext(ref: AgentMemoryRef): Promise<MemoryContextCounts> {
  const provider = getMemoryProvider();
  if (provider.info.id !== BUILTIN_MEMORY_PROVIDER_ID) return UNKNOWN_MEMORY_CONTEXT;
  const [stampedLines, pendingEdits] = await Promise.all([
    provider
      .getSnapshot(ref)
      .then((snapshot) => {
        if (snapshot.status === 'absent') return 0;
        if (snapshot.status !== 'present') return null;
        // A note's stamp, not a turn's mark: counted, never acted on.
        return snapshot.content.split('\n').filter((line) => parseNoteLine(line)?.outsider).length;
      })
      .catch(() => null),
    // Read first so a file that cannot be read counts as unknown, not as none waiting.
    provider
      .readNote(ref, MEMORY_PENDING_EDITS_NOTE)
      .then((note) => {
        if (note.status === 'absent') return 0;
        if (note.status !== 'present') return null;
        return parsePendingEdits(note.content).length;
      })
      .catch(() => null),
  ]);
  return { stampedLines, pendingEdits };
}
