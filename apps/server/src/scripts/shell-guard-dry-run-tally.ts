/**
 * The counting half of the shell guard's dry run (DOR-5469): what the guard answers today and
 * what its rule for writes it can't read exactly would answer, for one recorded shell call.
 *
 * Counts only. Nothing here keeps a command, a path, a name or an error message: every field of
 * {@link DryRunTally} is a number, keyed by day and by {@link UnclearWhy}.
 *
 * @module server/scripts/shell-guard-dry-run-tally
 */
import { namesCookieStore } from '../services/runtimes/claude-code/shell-guard/cookie-store-writes.js';
import { unclearWrite } from '../services/runtimes/claude-code/shell-guard/exact-targets.js';
import { protectedWrites } from '../services/runtimes/claude-code/shell-guard/protected-writes.js';
import {
  namesSetup,
  shellWriteVerdict,
  writtenWords,
  type ShellGuardRoots,
} from '../services/runtimes/claude-code/shell-guard/shell-check.js';
import { withNested } from '../services/runtimes/claude-code/shell-guard/shell-command.js';
import { parseShell } from '../services/runtimes/claude-code/shell-guard/shell-words.js';
import type { UnclearWhy } from '../services/runtimes/claude-code/shell-guard/word-exactness.js';

/** One day's counts. */
export interface DayTally {
  /** Shell calls read. */
  calls: number;
  /** Of those, calls that write anything at all. */
  writing: number;
  /** Calls the guard refuses today, as a setup write or as too much to read. */
  refusedToday: number;
  /** Calls the rule would newly refuse, by why. */
  unclear: Partial<Record<UnclearWhy, number>>;
  /** Of those, calls whose readable text names nothing on or near a protected path. */
  unclearFarFromProtected: number;
  /** Calls the guard measures from the wrong folder: the call started elsewhere and writes a relative path. */
  startFolderDiffers: number;
  /** Calls that write the protected-files list, which Claude Code's guard doesn't check today. */
  listWrites: number;
  /** PowerShell calls, which this POSIX reader doesn't cover. */
  powershell: number;
  /** Calls whose check threw. */
  failed: number;
}

/** Every day's counts. */
export type DryRunTally = Record<string, DayTally>;

/** One recorded shell call, as a transcript has it. */
export interface RecordedCall {
  /** The day, `YYYY-MM-DD`. */
  day: string;
  /** The tool that ran it: `Bash`, `Monitor` or `PowerShell`. */
  tool: string;
  command: string;
  /** The folder the call really started in, when the transcript says. */
  cwd?: string;
  /** The folder the session was launched in, which the guard measures from today. */
  launchCwd: string;
}

/** An empty day. */
function emptyDay(): DayTally {
  return {
    calls: 0,
    writing: 0,
    refusedToday: 0,
    unclear: {},
    unclearFarFromProtected: 0,
    startFolderDiffers: 0,
    listWrites: 0,
    powershell: 0,
    failed: 0,
  };
}

/**
 * Whether a command's readable text names something on or near a protected path: a setup name,
 * a browser sign-in store, or a name on the protected-files list.
 */
function nearProtected(command: string, roots: ShellGuardRoots): boolean {
  if (namesSetup(command) || namesCookieStore(command)) return true;
  const listed = protectedWrites({ ...roots, protectedWrites: true }, (folder) => [folder]);
  return command.split(/\s+/).some((word) => listed?.mayName(word, roots.cwd) === true);
}

/**
 * Add one recorded call to the tally.
 *
 * @param tally - The counts so far, changed in place.
 * @param call - The call.
 * @param roots - This computer's folders, with `cwd` set per call by this function.
 */
export function tallyCall(tally: DryRunTally, call: RecordedCall, roots: ShellGuardRoots): void {
  const day = (tally[call.day] ??= emptyDay());
  day.calls += 1;
  if (call.tool === 'PowerShell') {
    day.powershell += 1;
    return;
  }
  try {
    const launched = { ...roots, cwd: call.launchCwd };
    const segments = withNested(parseShell(call.command));
    if (segments.some((segment, i) => writtenWords(segment, segments[i - 1]).length > 0)) {
      day.writing += 1;
    }
    const today = shellWriteVerdict(call.command, launched);
    if (today !== 'none') {
      day.refusedToday += 1;
      return;
    }
    // The rule, measured from the folder the call really started in (M1).
    const why = unclearWrite(call.command, launched, {
      ...(call.cwd ? { start: call.cwd } : {}),
      zsh: true,
    });
    if (why) {
      day.unclear[why] = (day.unclear[why] ?? 0) + 1;
      if (!nearProtected(call.command, launched)) day.unclearFarFromProtected += 1;
    }
    if (
      call.cwd !== undefined &&
      call.cwd !== call.launchCwd &&
      unclearWrite(call.command, launched, { start: null }) === 'unclear-folder'
    ) {
      day.startFolderDiffers += 1;
    }
    if (shellWriteVerdict(call.command, { ...launched, protectedWrites: true }) === 'writes') {
      day.listWrites += 1;
    }
  } catch {
    // Never the error: its message could carry a path from the command.
    day.failed += 1;
  }
}

/**
 * The shell calls in one transcript line, or none. Reads Claude Code's JSONL: an assistant
 * message whose content holds `tool_use` blocks for the shell tools.
 *
 * @param line - One line of a transcript.
 * @param launchCwd - The folder the session started in.
 */
export function callsInLine(line: string, launchCwd: string): RecordedCall[] {
  if (!line.includes('"tool_use"')) return [];
  let entry: {
    timestamp?: unknown;
    cwd?: unknown;
    message?: { content?: unknown };
  };
  try {
    entry = JSON.parse(line) as typeof entry;
  } catch {
    return [];
  }
  const content = Array.isArray(entry.message?.content) ? entry.message.content : [];
  const day = typeof entry.timestamp === 'string' ? entry.timestamp.slice(0, 10) : 'unknown';
  return content.flatMap((block: unknown) => {
    const use = block as { type?: unknown; name?: unknown; input?: { command?: unknown } };
    if (use.type !== 'tool_use' || typeof use.input?.command !== 'string') return [];
    if (use.name !== 'Bash' && use.name !== 'Monitor' && use.name !== 'PowerShell') return [];
    return [
      {
        day,
        tool: use.name,
        command: use.input.command,
        launchCwd,
        ...(typeof entry.cwd === 'string' ? { cwd: entry.cwd } : {}),
      },
    ];
  });
}

/**
 * The verdict on a tally: whether the rule refuses few enough commands that write nowhere near a
 * protected path to be turned on, by the numbers the architect set.
 *
 * @param tally - Every day's counts.
 */
export function summarise(tally: DryRunTally): {
  days: number;
  calls: number;
  unclear: number;
  unclearFarFromProtected: number;
  farPerDay: number;
  farShareOfWrites: number;
  overThreshold: boolean;
} {
  const days = Object.values(tally);
  const sum = (pick: (day: DayTally) => number) => days.reduce((all, day) => all + pick(day), 0);
  const calls = sum((day) => day.calls);
  const writing = sum((day) => day.writing);
  const far = sum((day) => day.unclearFarFromProtected);
  const farPerDay = days.length ? far / days.length : 0;
  const farShareOfWrites = writing ? far / writing : 0;
  return {
    days: days.length,
    calls,
    unclear: sum((day) => Object.values(day.unclear).reduce((all, n) => all + (n ?? 0), 0)),
    unclearFarFromProtected: far,
    farPerDay,
    farShareOfWrites,
    // More than about one a day, or more than 0.5% of writing calls, goes back before enforcing.
    overThreshold: farPerDay > 1 || farShareOfWrites > 0.005,
  };
}
