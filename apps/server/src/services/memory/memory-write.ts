/**
 * The `memory_write` handler: scan, save, and say how full memory is.
 *
 * Four things happen around the engine's own write:
 *
 * - **The scan** (DOR-4309, DOR-4310): a note's text, a new notes file's
 *   description, and the whole line a `replace` leaves behind are checked
 *   before anything is saved, and refused with a plain reason.
 * - **Marked turns** (DOR-5634): a turn that read words DorkOS can't vouch for
 *   may remove or shorten a note that was itself saved beside such words, and
 *   nothing else. A snapshot is kept first, for recovery. A change to a clean
 *   note waits as a pending edit for the agent's next clean turn (`pending-edits.ts`).
 * - **The high-water mark** (DOR-4311): a save that leaves memory 85% full (90%
 *   for a notes file) still saves, queues a tidy, and says so.
 * - **The inbox** (DOR-4313): on the builtin backend, an `add` that would pass
 *   the cap lands in the `inbox` notes file with its stamp, instead of being refused.
 *
 * @module server/services/memory/memory-write
 */
import path from 'node:path';

import {
  BUILTIN_MEMORY_PROVIDER_ID,
  MemoryCapExceededError,
  type AgentMemoryRef,
  type MemoryProvenance,
  type MemoryWriteOp,
} from '@dorkos/shared/memory-provider';
import {
  MEMORY_HIGH_WATER,
  MEMORY_INBOX_DESCRIPTION,
  MEMORY_INBOX_NOTE,
  MEMORY_NOTE_HIGH_WATER,
  MEMORY_PENDING_EDITS_NOTE,
  MemoryHeldError,
  fullnessPercent,
} from '@dorkos/shared/memory-tidy';
import { MEMORY_MAX_CHARS, MEMORY_NOTE_MAX_CHARS } from '@dorkos/shared/convention-files';
import {
  applyMemoryOp,
  dropMemorySnapshot,
  parseNoteLine,
  recordSnapshotWrites,
  snapshotMemory,
} from '@dorkos/memory';
import type { MemoryProvider } from '@dorkos/shared/memory-provider';

import { logger } from '../../lib/logger.js';
import { getMemoryProvider } from './index.js';
import { scanNoteText, type NoteScanRefusal } from './note-scan.js';
import {
  MEMORY_OUTSIDER_HELD_MESSAGE,
  memoryWriteRefusal,
  type MemoryWriteOutcome,
} from './memory-write-outcome.js';
import { memoryHistoryDir, requestMemoryTidy } from './tidy/tidy-requests.js';
import { queuePendingEdit, type PendingEditTurn } from './pending-edits.js';

/** One `memory_write` call, after its arguments were checked for presence. */
export interface MemoryWriteCall {
  ref: AgentMemoryRef;
  action: 'add' | 'replace' | 'remove';
  text?: string;
  oldText?: string;
  note?: string;
  description?: string;
  /** Where the note came from, derived from the turn, for an `add`. */
  provenance: MemoryProvenance;
  /** Whether this turn read words DorkOS can't vouch for. */
  marked: boolean;
  /** The calling turn, for a pending edit's audit row and its mark links. */
  turn?: PendingEditTurn;
  /** For a `replace` applying a pending edit: the sources its stamp gains (spec `fewer-asks` §8.3). */
  stampSources?: string[];
}

/** What a caller hears when it names the notes file only DorkOS writes. */
const PENDING_NOTE_RESERVED_MESSAGE =
  `DorkOS keeps the notes file "${MEMORY_PENDING_EDITS_NOTE}" for edits waiting on a clean ` +
  'turn; use action `apply` or `drop` with its id instead. Nothing was saved.';

/**
 * Save one change to the calling agent's memory.
 *
 * @param call - The change, its agent and what the turn read.
 */
export async function writeAgentMemory(call: MemoryWriteCall): Promise<MemoryWriteOutcome> {
  if (call.note === MEMORY_PENDING_EDITS_NOTE) {
    return { saved: false, error: PENDING_NOTE_RESERVED_MESSAGE, code: 'reserved-note' };
  }
  for (const text of [
    call.text,
    call.action === 'add' && call.note ? call.description : undefined,
  ]) {
    const refused = text === undefined ? null : scanNoteText(text);
    if (refused) return { saved: false, error: refused.reason, code: refused.code };
  }
  const provider = getMemoryProvider();
  const marked = call.action !== 'add' && call.marked;
  // Only the builtin backend can tell which notes were saved beside outside
  // words, so any other keeps the old rule: a marked turn adds, nothing more.
  if (marked && provider.info.id !== BUILTIN_MEMORY_PROVIDER_ID) {
    return { saved: false, error: MEMORY_OUTSIDER_HELD_MESSAGE, code: 'outsider-held' };
  }
  const note = call.note ? { note: call.note } : {};
  const op: MemoryWriteOp =
    call.action === 'add'
      ? {
          action: 'add',
          text: call.text!,
          provenance: call.provenance,
          ...note,
          ...(call.note && call.description ? { description: call.description } : {}),
        }
      : call.action === 'replace'
        ? {
            action: 'replace',
            oldText: call.oldText!,
            text: call.text!,
            ...note,
            ...markedOp(marked),
            ...(call.stampSources ? { stampSources: call.stampSources } : {}),
          }
        : { action: 'remove', oldText: call.oldText!, ...note, ...markedOp(marked) };
  if (op.action === 'replace') {
    const refused = await scanEditedLines(provider, call, op);
    if (refused) return { saved: false, error: refused.reason, code: refused.code };
  }

  // Its own ring, so marked-turn edits never rotate out a tidy's snapshot.
  const history = path.join(memoryHistoryDir(call.ref.agentPath), 'edits');
  let snapshotId: string | null = null;
  try {
    const snapshot = marked
      ? await snapshotMemory(call.ref.agentPath, history, 'marked-edit')
      : null;
    snapshotId = snapshot?.id ?? null;
    const result = await provider.write(call.ref, op);
    snapshotId = null;
    // The write is done; a snapshot that could not note it is logged, not a refusal.
    if (snapshot) {
      await recordMarkedWrite(call, history, snapshot.id).catch((err: unknown) =>
        logger.warn('[memory] could not record a marked edit: %s', String(err))
      );
    }
    const limit = call.note ? MEMORY_NOTE_MAX_CHARS : MEMORY_MAX_CHARS;
    const fullness = fullnessPercent(result.chars, limit);
    const highWater = call.note ? MEMORY_NOTE_HIGH_WATER : MEMORY_HIGH_WATER;
    const full = call.action !== 'remove' && result.chars >= limit * highWater;
    // The tidy works on `MEMORY.md` and the inbox; a full notes file only says so.
    const tidyQueued = full && !call.note && requestMemoryTidy(call.ref.agentPath, 'high-water');
    return {
      saved: true,
      chars: result.chars,
      limit,
      fullness,
      created: result.created,
      ...(tidyQueued ? { tidyQueued } : {}),
      ...(full ? { notice: fullNotice(fullness, call.note, tidyQueued) } : {}),
    };
  } catch (err) {
    // A refused edit wrote nothing, so its snapshot would only push a real one out.
    if (snapshotId) await dropMemorySnapshot(history, snapshotId).catch(() => undefined);
    // Only the builtin backend has an inbox notes file a tidy can fold back in.
    const spills = provider.info.id === BUILTIN_MEMORY_PROVIDER_ID;
    if (err instanceof MemoryCapExceededError && call.action === 'add' && !call.note && spills) {
      return spillToInbox(call);
    }
    // A clean note a marked turn may not change waits for the agent's next clean turn (§8.3).
    // Only with the turn's mark record, so every queued edit has its row and links.
    if (marked && call.turn && err instanceof MemoryHeldError && err.kind === 'clean-note') {
      const waiting = await queuePendingEdit({
        ref: call.ref,
        action: call.action as 'replace' | 'remove',
        oldText: call.oldText!,
        ...(call.text !== undefined ? { text: call.text } : {}),
        ...(call.note ? { note: call.note } : {}),
        provenance: call.provenance,
        turn: call.turn,
      });
      if (waiting) return waiting;
    }
    return memoryWriteRefusal(err);
  }
}

/**
 * Scan every line a `replace` would leave changed, stamp cut off, so an edit
 * cannot build a refused note out of fragments that each pass (Security S1).
 * When the edit itself would be refused, the real write says why.
 */
async function scanEditedLines(
  provider: MemoryProvider,
  call: MemoryWriteCall,
  op: Extract<MemoryWriteOp, { action: 'replace' }>
): Promise<NoteScanRefusal | null> {
  const now = call.note
    ? await provider.readNote(call.ref, call.note)
    : await provider.getSnapshot(call.ref);
  if (now.status !== 'present') return null;
  let after: string;
  try {
    after = applyMemoryOp(now.content, op);
  } catch {
    return null;
  }
  const unchanged = new Map<string, number>();
  for (const line of now.content.split('\n')) unchanged.set(line, (unchanged.get(line) ?? 0) + 1);
  for (const line of after.split('\n')) {
    const left = unchanged.get(line) ?? 0;
    if (left > 0) {
      unchanged.set(line, left - 1);
      continue;
    }
    const refused = scanNoteText(parseNoteLine(line)?.body ?? line);
    if (refused) return refused;
  }
  return null;
}

/** The op flag that holds a marked turn to outsider-stamped notes, shortened only. */
function markedOp(marked: boolean): { markedTurn?: true } {
  return marked ? { markedTurn: true } : {};
}

/** Record what a marked turn's edit wrote, so its snapshot can restore it. */
async function recordMarkedWrite(
  call: MemoryWriteCall,
  history: string,
  snapshotId: string
): Promise<void> {
  const provider = getMemoryProvider();
  const rel = call.note ? `memory/${call.note}.md` : 'MEMORY.md';
  const now = call.note
    ? await provider.readNote(call.ref, call.note)
    : await provider.getSnapshot(call.ref);
  await recordSnapshotWrites(
    history,
    snapshotId,
    new Map([[rel, now.status === 'present' ? now.content : null]])
  );
}

/**
 * Save an `add` that did not fit into the inbox, with the same stamp, and queue
 * the tidy that will fold it in. When the inbox is full too, the old refusal.
 */
async function spillToInbox(call: MemoryWriteCall): Promise<MemoryWriteOutcome> {
  try {
    const result = await getMemoryProvider().write(call.ref, {
      action: 'add',
      text: call.text!,
      provenance: call.provenance,
      note: MEMORY_INBOX_NOTE,
      description: MEMORY_INBOX_DESCRIPTION,
    });
    const tidyQueued = requestMemoryTidy(call.ref.agentPath, 'high-water');
    return {
      saved: true,
      inbox: true,
      chars: result.chars,
      limit: MEMORY_NOTE_MAX_CHARS,
      // `chars`, `limit` and `fullness` all describe the file the note went to: the inbox.
      fullness: fullnessPercent(result.chars, MEMORY_NOTE_MAX_CHARS),
      created: result.created,
      tidyQueued,
      notice:
        'Your memory file is full, so this note was saved to your inbox notes file. ' +
        (tidyQueued
          ? 'A tidy is queued and will fold it in.'
          : 'Tidy your memory to fold it in: memory_read the note "inbox".'),
    };
  } catch (err) {
    return memoryWriteRefusal(err);
  }
}

/** The line a save past the high-water mark carries. */
function fullNotice(fullness: number, note: string | undefined, tidyQueued: boolean): string {
  const what = note ? `Notes file "${note}"` : 'Your memory file';
  const next = tidyQueued
    ? 'a tidy is queued.'
    : 'keep new notes short, or move detail to a notes file.';
  return `${what} is ${fullness}% full; ${next}`;
}
