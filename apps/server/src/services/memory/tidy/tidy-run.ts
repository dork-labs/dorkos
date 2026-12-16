/**
 * One memory tidy for one agent: snapshot, plan, check, write, record.
 *
 * **The model proposes; DorkOS writes** (DOR-4308). The model is asked once,
 * with no tools at all, and sees only this agent's notes, numbered, with their
 * stamps cut off. Its answer is a plan of small operations. The plan is checked
 * against every rule in `@dorkos/memory`'s `checkTidyPlan`, retried once with
 * the errors, and then either applied whole or not at all. A note saved while
 * the tidy was thinking aborts the write, and the next tidy starts again.
 *
 * @module server/services/memory/tidy/tidy-run
 */
import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  TIDY_SYSTEM_PROMPT,
  applyTidyPlan,
  checkTidyPlan,
  commitTidy,
  dropMemorySnapshot,
  noteFileChars,
  noteTemplate,
  numberNotes,
  parseTidyPlan,
  recordSnapshotWrites,
  renderTidyPrompt,
  resolveMemoryFile,
  resolveNoteFile,
  snapshotMemory,
  type AppliedTidy,
  type NumberedMemory,
  type TidyEntry,
} from '@dorkos/memory';
import { MEMORY_MAX_CHARS, MEMORY_NOTE_MAX_CHARS } from '@dorkos/shared/convention-files';
import {
  MEMORY_INBOX_NOTE,
  MEMORY_TIDY_TARGET,
  type MemoryTidyRun,
  type TidyOp,
} from '@dorkos/shared/memory-tidy';

import { logger } from '../../../lib/logger.js';
import { scanNoteText } from '../note-scan.js';
import { memoryHistoryDir, type MemoryTidyTrigger } from './tidy-requests.js';

/** The agent a tidy runs for. */
export interface TidyAgent {
  id: string;
  path: string;
  /** The manifest's `account`, for the model call. */
  account?: string;
}

/** The one model call a tidy makes, with no tools (`one-shot-completion.ts`). */
export type TidyModel = (req: {
  system: string;
  prompt: string;
  account?: string;
  agentId?: string;
  agentPath?: string;
}) => Promise<{ text: string }>;

/** How many runs the list keeps. */
const RUNS_KEPT = 50;

/** How many dry-run proposals are kept for review, newest first. */
const PROPOSALS_KEPT = 14;

/**
 * Whether the model call was refused because the agent runs on DorkOS credits.
 * Read by shape, so this domain does not import the runtime's error class.
 */
function isCreditsSkipped(err: unknown): boolean {
  const e = err as { name?: unknown; code?: unknown } | null;
  return e?.name === 'OneShotError' && e.code === 'credits-skipped';
}

/**
 * Run one tidy.
 *
 * @param agent - Whose memory.
 * @param trigger - What asked.
 * @param dryRun - Plan and keep the proposal, but write nothing.
 * @param model - The model call.
 * @returns The run, as the Memory page lists it. Never throws.
 */
export async function runMemoryTidy(
  agent: TidyAgent,
  trigger: MemoryTidyTrigger,
  dryRun: boolean,
  model: TidyModel
): Promise<MemoryTidyRun & { snapshotId?: string }> {
  const id = `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
  const history = memoryHistoryDir(agent.path);
  const base = { id, at: new Date().toISOString(), trigger };
  const record = async (
    run: Omit<MemoryTidyRun, 'id' | 'at' | 'trigger'> & { snapshotId?: string }
  ): Promise<MemoryTidyRun & { snapshotId?: string }> => {
    const full = { ...base, ...run };
    await appendRun(history, full);
    return full;
  };
  let snapshotId: string | undefined;
  let committed = false;
  try {
    const memory = await readOrNull(resolveMemoryFile(agent.path));
    const inbox = await readOrNull(resolveNoteFile(agent.path, MEMORY_INBOX_NOTE));
    if (memory === null) {
      return await record({ outcome: 'skipped', summary: 'No memory file yet.', undoable: false });
    }
    const numbered = numberNotes(memory, inbox);
    if (numbered.entries.every((entry) => entry.pinned)) {
      return await record({
        outcome: 'skipped',
        summary: 'Nothing a tidy may change.',
        undoable: false,
      });
    }
    const applied = await planTidy(agent, numbered, memory.length, model);
    if (typeof applied === 'string') {
      return await record({ outcome: 'failed', summary: applied, undoable: false });
    }
    const summary = summarize(
      memory.length,
      applied,
      numbered.entries.filter((entry) => entry.id.startsWith('i')).length
    );
    if (applied.memory === memory && applied.moves.size === 0 && inbox === null) {
      return await record({ outcome: 'skipped', summary: 'Nothing to change.', undoable: false });
    }
    if (dryRun) {
      await keepProposal(history, id, applied);
      return await record({ outcome: 'proposed', summary, undoable: false });
    }
    const snapshot = await snapshotMemory(agent.path, history, `tidy-${trigger}`);
    snapshotId = snapshot.id;
    const writes = await commitTidy(
      { agentId: agent.id, agentPath: agent.path },
      { expectedMemory: memory, expectedInbox: inbox, memory: applied.memory, moves: applied.moves }
    );
    committed = true;
    return await recordCommitted(history, base, summary, snapshot.id, writes);
  } catch (err) {
    // The summary stays plain; the log says what actually went wrong, for an operator.
    logger.warn('[memory-tidy] %s: the tidy failed: %s', base.id, failureCause(err));
    // Nothing was written, so the snapshot would only push a real one out of the ring.
    if (snapshotId && !committed) {
      await dropMemorySnapshot(history, snapshotId).catch(() => undefined);
    }
    if (isCreditsSkipped(err)) {
      const summary = err instanceof Error ? err.message : 'Skipped.';
      return record({ outcome: 'skipped', summary, undoable: false }).catch(() => ({
        ...base,
        outcome: 'skipped' as const,
        summary,
        undoable: false,
      }));
    }
    const summary = err instanceof Error ? err.message : 'The tidy failed.';
    return record({ outcome: 'failed', summary, undoable: false }).catch(() => ({
      ...base,
      outcome: 'failed' as const,
      summary,
      undoable: false,
    }));
  }
}

/**
 * Record a run whose write already happened. It is `tidied` whatever goes wrong
 * here: a failure to note the snapshot's writes only takes Undo away, and a
 * failure to list the run is retried once, then logged.
 */
async function recordCommitted(
  history: string,
  base: Pick<MemoryTidyRun, 'id' | 'at' | 'trigger'>,
  summary: string,
  snapshotId: string,
  writes: Map<string, string | null>
): Promise<MemoryTidyRun & { snapshotId?: string }> {
  let undoable = true;
  try {
    await recordSnapshotWrites(history, snapshotId, writes);
  } catch (err) {
    undoable = false;
    logger.warn('[memory-tidy] %s: could not record what it wrote: %s', base.id, String(err));
  }
  const run = { ...base, outcome: 'tidied' as const, summary, undoable, snapshotId };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await appendRun(history, run);
      return run;
    } catch (err) {
      if (attempt === 1) {
        logger.warn('[memory-tidy] %s: could not list the run: %s', base.id, String(err));
      }
    }
  }
  return run;
}

/**
 * Plan the tidy in two separate model calls, one for clean notes and one for
 * notes saved beside outside words, and apply the joined plan.
 *
 * **Two calls, never one** (Security M1). A model that read both sets at once
 * could take an instruction written inside an outside-words note and use it to
 * rewrite a clean one, whose stamp every later prompt trusts. Each call sees
 * only its own set, so outside words can only ever change outside-words notes.
 * Hand-written (unstamped) notes go to neither call: they are kept as they are.
 *
 * @returns The applied tidy, or a plain reason it could not be made.
 */
async function planTidy(
  agent: TidyAgent,
  numbered: NumberedMemory,
  chars: number,
  model: TidyModel
): Promise<AppliedTidy | string> {
  const ops: TidyOp[] = numbered.entries
    .filter((entry) => entry.pinned)
    .map((entry) => ({ op: 'keep', id: entry.id }));
  const movable = numbered.entries.filter((entry) => !entry.pinned);
  for (const set of [movable.filter((e) => !e.outsider), movable.filter((e) => e.outsider)]) {
    if (set.length === 0) continue;
    const planned = await planSet(agent, set, chars, model);
    if (typeof planned === 'string') return planned;
    ops.push(...planned);
  }
  const plan = { ops };
  const errors = checkTidyPlan(numbered, plan, noteCheck);
  if (errors.length > 0) return `The joined plan broke the rules, so nothing changed: ${errors[0]}`;
  let applied = applyTidyPlan(numbered, plan);
  // A move into a notes file with no room left stays in MEMORY.md instead.
  const full = await fullMoveTargets(agent.path, applied);
  if (full.size > 0) {
    applied = applyTidyPlan(numbered, {
      ops: ops.map((op): TidyOp =>
        op.op === 'move' && full.has(op.note) ? { op: 'keep', id: op.id } : op
      ),
    });
  }
  if (full.size > 0 && applied.memory.length > MEMORY_MAX_CHARS) {
    return (
      `The notes file "${[...full][0]}" is full, and keeping those notes in memory ` +
      `would make it ${applied.memory.length} characters, over the limit, so nothing changed.`
    );
  }
  if (applied.memory.length > MEMORY_MAX_CHARS) {
    return `The result is ${applied.memory.length} characters, over the limit, so nothing changed.`;
  }
  return applied;
}

/**
 * The notes files a tidy's moves would push past their limit: what is there now
 * (or the header a new file starts with) plus the lines the moves append.
 */
async function fullMoveTargets(agentPath: string, applied: AppliedTidy): Promise<Set<string>> {
  const full = new Set<string>();
  for (const [name, move] of applied.moves) {
    const before =
      (await noteFileChars(agentPath, name)) ||
      noteTemplate(name, move.description ?? 'Notes a tidy moved out of MEMORY.md.').length;
    const added = move.lines.reduce((sum, line) => sum + line.length + 1, 1);
    if (before + added > MEMORY_NOTE_MAX_CHARS) full.add(name);
  }
  return full;
}

/** The write-time scan, as a plan check reads it. */
const noteCheck = (text: string): string | null => scanNoteText(text)?.reason ?? null;

/**
 * Ask for a plan over one set of notes, check it against that set alone, and
 * retry once with what was wrong.
 *
 * @returns The set's operations, or a plain reason no valid plan came back.
 */
async function planSet(
  agent: TidyAgent,
  entries: TidyEntry[],
  chars: number,
  model: TidyModel
): Promise<TidyOp[] | string> {
  const target = Math.floor(MEMORY_MAX_CHARS * MEMORY_TIDY_TARGET);
  const scope: NumberedMemory = { slots: [], entries };
  let errors: string[] = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const answer = await model({
      system: TIDY_SYSTEM_PROMPT,
      prompt: renderTidyPrompt(entries, chars, target, errors),
      ...(agent.account ? { account: agent.account } : {}),
      agentId: agent.id,
      agentPath: agent.path,
    });
    const plan = parseTidyPlan(answer.text);
    // An id from outside this set is "not one of the notes", so one call can never touch the other's.
    errors = plan ? checkTidyPlan(scope, plan, noteCheck) : ['The answer was not one JSON plan.'];
    if (plan && errors.length === 0) return plan.ops;
  }
  return `The plan broke the rules twice, so nothing changed: ${errors.slice(0, 3).join(' ')}`;
}

/**
 * What went wrong, for the log: the error's own code and message, and its cause
 * when it wraps one (a model call keeps the runtime's error on `cause`).
 */
function failureCause(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const code = (err as { code?: unknown }).code;
  const cause = err.cause instanceof Error ? ` (cause: ${err.cause.message})` : '';
  return `${typeof code === 'string' ? `${code}: ` : ''}${err.message}${cause}`;
}

/** "7,620 → 5,410 characters; 6 merged, 3 moved, 2 dropped". */
function summarize(before: number, applied: AppliedTidy, inboxNotes: number): string {
  const { merged, shortened, moved, dropped } = applied.counts;
  const parts = [
    inboxNotes ? `${inboxNotes} from the inbox` : '',
    merged ? `${merged} merged` : '',
    shortened ? `${shortened} shortened` : '',
    moved ? `${moved} moved` : '',
    dropped ? `${dropped} dropped` : '',
  ].filter(Boolean);
  const sizes = `${before.toLocaleString('en-US')} → ${applied.memory.length.toLocaleString('en-US')} characters`;
  return parts.length > 0 ? `${sizes}; ${parts.join(', ')}` : `${sizes}; nothing changed`;
}

/** Keep a dry run's proposal beside the history, for the pilot's review. */
async function keepProposal(history: string, id: string, applied: AppliedTidy): Promise<void> {
  const dir = path.join(history, 'proposals', id);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(path.join(dir, 'MEMORY.md'), applied.memory, { mode: 0o600 });
  for (const [name, move] of applied.moves) {
    await writeFile(path.join(dir, `${name}.md`), `${move.lines.join('\n')}\n`, { mode: 0o600 });
  }
  // Ids start with the time in base 36, so they sort oldest first.
  const ids = (await readdir(path.join(history, 'proposals'))).sort();
  for (const old of ids.slice(0, Math.max(0, ids.length - PROPOSALS_KEPT))) {
    await rm(path.join(history, 'proposals', old), { recursive: true, force: true });
  }
}

/** Add a run to the list, keeping the newest {@link RUNS_KEPT}. */
async function appendRun(history: string, run: MemoryTidyRun): Promise<void> {
  await mkdir(history, { recursive: true, mode: 0o700 });
  const file = path.join(history, 'runs.jsonl');
  const lines = (await readOrNull(file))?.split('\n').filter(Boolean) ?? [];
  if (lines.length >= RUNS_KEPT) {
    await writeFile(
      file,
      `${[...lines.slice(-(RUNS_KEPT - 1)), JSON.stringify(run)].join('\n')}\n`
    );
  } else {
    await appendFile(file, `${JSON.stringify(run)}\n`, { mode: 0o600 });
  }
}

/**
 * The runs this agent's tidy has made, newest first.
 *
 * @param agentPath - The agent's own directory.
 */
export async function listTidyRuns(
  agentPath: string
): Promise<Array<MemoryTidyRun & { snapshotId?: string }>> {
  const text = await readOrNull(path.join(memoryHistoryDir(agentPath), 'runs.jsonl'));
  if (!text) return [];
  return text
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as MemoryTidyRun & { snapshotId?: string }];
      } catch {
        return [];
      }
    })
    .reverse();
}

/**
 * Mark a run undone in the list, so the page stops offering Undo for it.
 *
 * @param agentPath - The agent's own directory.
 * @param runId - The run.
 */
export async function markTidyRunUndone(agentPath: string, runId: string): Promise<void> {
  const file = path.join(memoryHistoryDir(agentPath), 'runs.jsonl');
  const runs = (await listTidyRuns(agentPath)).reverse();
  const next = runs.map((run) =>
    run.id === runId ? { ...run, outcome: 'undone' as const, undoable: false } : run
  );
  await writeFile(file, `${next.map((run) => JSON.stringify(run)).join('\n')}\n`, { mode: 0o600 });
}

/** A file's text, or `null` when there is none. */
async function readOrNull(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}
