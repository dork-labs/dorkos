/**
 * The `refused_tools` column of a run, with the cap a changed SKILL file put on
 * it (DOR-3703, M4), kept without a schema change.
 *
 * An uncapped run stores what it always stored: a JSON array of the tool names
 * it was refused, or NULL. A capped run stores an object instead,
 * `{"cappedAt":"dontAsk","tools":[…],"file":{…}}`, so its history can say it
 * ran capped, which steps the cap refused, and which file at which two hashes
 * capped it (DOR-5060). So does a sticky task's run that started over in a new
 * chat, with `"startedOver":true` (W20). A reader older than this sees the object as
 * no list at all, which reads as a run from before the column, never as a
 * wrong list.
 *
 * @module services/tasks/history/run-cap-column
 */

/** What a run ran capped at. */
export type RunCap = 'dontAsk';

/** The file that capped a run: its path, the attested hash and the hash it read as. */
export interface RunCapFile {
  /** The task's SKILL file. */
  path: string;
  /** The attested hash, or `none` when nothing was attested yet. */
  from: string;
  /** The file's hash, or `null` when it could not be read. */
  to: string | null;
}

/** The column, read back. */
export interface RefusedToolsColumn {
  /** The refused tools, or `null` when none were recorded. */
  tools: string[] | null;
  /** Set when the run ran capped. */
  cappedAt: RunCap | null;
  /** The file that capped it, on a capped run recorded since DOR-5060. */
  file: RunCapFile | null;
  /** Set when a sticky task started over because its agent moved to another computer (W20). */
  startedOver: boolean;
}

/** A stored file record, or `null` when it is not one. */
function fileOf(value: unknown): RunCapFile | null {
  if (!value || typeof value !== 'object') return null;
  const { path, from, to } = value as Record<string, unknown>;
  if (typeof path !== 'string' || typeof from !== 'string') return null;
  if (to !== null && typeof to !== 'string') return null;
  return { path, from, to };
}

/** A value that is a list of tool names, or `null`. */
function toolsOf(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((name) => typeof name === 'string')
    ? (value as string[])
    : null;
}

/**
 * Read the column defensively: corrupted text costs only this field.
 *
 * @param raw - The column as stored: JSON text, or null.
 */
export function readRefusedToolsColumn(raw: string | null): RefusedToolsColumn {
  const none = { cappedAt: null, file: null, startedOver: false };
  if (raw === null) return { tools: null, ...none };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const stored = parsed as Record<'cappedAt' | 'tools' | 'file' | 'startedOver', unknown>;
      return {
        tools: toolsOf(stored.tools),
        cappedAt: stored.cappedAt === 'dontAsk' ? 'dontAsk' : null,
        file: fileOf(stored.file),
        startedOver: stored.startedOver === true,
      };
    }
    return { tools: toolsOf(parsed), ...none };
  } catch {
    return { tools: null, ...none };
  }
}

/**
 * The column to store for these tools and this cap.
 *
 * @param tools - The refused tools, or `null` when none were recorded.
 * @param cappedAt - The cap, or `null`.
 * @param file - The file that capped it, kept only on a capped run.
 * @param startedOver - Whether the run's sticky task started over.
 */
export function refusedToolsColumnOf(
  tools: string[] | null | undefined,
  cappedAt: RunCap | null | undefined,
  file?: RunCapFile | null,
  startedOver?: boolean
): string | null {
  if (cappedAt || startedOver)
    return JSON.stringify({
      ...(cappedAt ? { cappedAt } : {}),
      tools: tools ?? null,
      ...(cappedAt && file ? { file } : {}),
      ...(startedOver ? { startedOver } : {}),
    });
  return tools ? JSON.stringify(tools) : null;
}
