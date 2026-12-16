/**
 * What the packaged app's own output must, and must not, say on its fresh-home
 * boot. Read by `smoke-packaged.ts` once the server answers.
 *
 * @module smoke-boot-log
 */

/**
 * Log lines that are a failed boot on their own, whatever else went right.
 *
 * Both were on every launch of 0.61.0, and neither made the app fail to start —
 * which is exactly why they need asserting here rather than being left to
 * whoever reads the log.
 */
const FORBIDDEN_LOG_LINES: ReadonlyArray<{ pattern: string; why: string }> = [
  {
    pattern: 'Compilation failed for marketplace',
    why: "the bundled marketplace extension could not be compiled — esbuild's per-platform binary is missing or unspawnable",
  },
  {
    pattern: 'runtime listing degraded',
    why: 'the session list was refused — almost always a default working directory outside the boundary (DORKOS_DEFAULT_CWD)',
  },
  {
    pattern: 'so the data update runs on the main thread',
    why: "the data update's worker (dist/server/data-update-worker.mjs) did not load, so an update blocks the server's main thread and sends no progress between steps",
  },
];

/**
 * Log lines a fresh-home boot must print.
 *
 * A fresh home has every migration pending, so the server tells the shell a data
 * update started and finished (`src/main/server-process.ts`). Seeing both proves
 * what no unit test can: the server and the bundled entry agree on the hook's
 * symbol, the entry installs it before the server migrates, and the message
 * crosses the real UtilityProcess channel. Without it, a long update on a big
 * install kills the server at every launch.
 *
 * The server's own `[Boot] ready in` line (`boot-progress.ts`) proves its boot
 * beat ran in the bundle and stopped once listening. It reaches this output as the
 * server's forbidden lines above do, through the shell's `[server:stdout]` log.
 */
const REQUIRED_LOG_LINES: ReadonlyArray<{ pattern: string; why: string }> = [
  {
    pattern: '[server] Data update started (',
    why: "the shell never heard the server's data update begin, so a long one would be killed at boot",
  },
  {
    pattern: '[server] Data update finished.',
    why: "the shell never heard the server's data update end",
  },
  {
    pattern: '[Boot] ready in ',
    why: 'the server never said how its start went, so its boot beat may not have run',
  },
];

/** One claim about the app's output: its label, and what went wrong or `null`. */
export interface BootLogCheck {
  label: string;
  failure: string | null;
}

/**
 * Check the app's output against both lists.
 *
 * @param logs - Everything the app has written so far, joined by newlines.
 */
export function bootLogChecks(logs: string): BootLogCheck[] {
  return [
    ...FORBIDDEN_LOG_LINES.map(({ pattern, why }) => ({
      label: `no "${pattern}" in the app's output`,
      failure: logs.includes(pattern) ? why : null,
    })),
    ...REQUIRED_LOG_LINES.map(({ pattern, why }) => ({
      label: `"${pattern}" in the app's output`,
      failure: logs.includes(pattern) ? null : why,
    })),
  ];
}
