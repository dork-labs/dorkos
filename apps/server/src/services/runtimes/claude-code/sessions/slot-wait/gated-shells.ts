/**
 * The background shells whose command waited its turn in the load gate.
 *
 * A heavy command sent to the background gives its slot back at once
 * (`tool-gate/load-gate-hook.ts`), so the line no longer knows it while it runs. Ending it
 * would still cost the agent the whole wait again, so its shell is remembered
 * here, for the warm-slot reclaim (`gate-jobs.ts`). A heavy command that never
 * ends (`tsc --watch`) is remembered too: which of the two it is cannot be told,
 * and `last-resort.ts` bounds both.
 *
 * @module services/runtimes/claude-code/sessions/slot-wait/gated-shells
 */

/** How many shells one session remembers; the oldest go first. */
const REMEMBERED_SHELLS = 256;

/** Each session's gated shells, by the CLI's task id. */
const shellsOf = new WeakMap<object, Set<string>>();

/**
 * Remember the shell a finished heavy call left running, if it left one.
 *
 * @param session - The chat's session
 * @param toolResponse - The `Bash` result, which names the task when the command
 *   went to the background, at once or part-way through
 */
export function noteGatedShell(session: object, toolResponse: unknown): void {
  const taskId = (toolResponse as { backgroundTaskId?: unknown } | null | undefined)
    ?.backgroundTaskId;
  if (typeof taskId !== 'string') return;
  const shells = shellsOf.get(session) ?? new Set<string>();
  shellsOf.set(session, shells.add(taskId));
  if (shells.size > REMEMBERED_SHELLS) shells.delete(shells.values().next().value!);
}

/**
 * Whether any of these live tasks is a shell that waited its turn in the gate.
 *
 * @param session - The chat's session
 * @param liveTaskIds - The tasks its process names as live now
 */
export function hasGatedShell(session: object, liveTaskIds: readonly string[]): boolean {
  const shells = shellsOf.get(session);
  return shells !== undefined && liveTaskIds.some((id) => shells.has(id));
}
