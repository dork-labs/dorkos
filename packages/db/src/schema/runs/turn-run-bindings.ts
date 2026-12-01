import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Which run each loopback turn binding belongs to (spec
 * `computer-side-starts-alone` §5.1, step C10-2).
 *
 * A runtime opens a binding for its DorkOS tools after its run has started,
 * and never knows the run's id. The `bound` run fact names the chat, and the
 * space side links the binding to that chat's one live run, in the transaction
 * that checks it. A run may hold several bindings (a relaunch after a pause, a
 * runtime's own turn folded into a live run); a binding belongs to at most one
 * run, ever. The primary key is what makes a link permanent: a second link of
 * the same binding is a constraint error, never a move.
 *
 * `binding_id` is `connector_runtime_bindings.id`, a random id that names the
 * row. It is never the bearer, and a bearer cannot be rebuilt from it.
 *
 * Only `apps/server/src/services/runs/run-bindings.ts` reads or writes this
 * table.
 */
export const turnRunBindings = sqliteTable(
  'turn_run_bindings',
  {
    /** `connector_runtime_bindings.id`. */
    bindingId: text('binding_id').primaryKey(),
    /** The run it belongs to, `turn_runs.id`. */
    runId: text('run_id').notNull(),
    /** When the space side linked it, ISO 8601. */
    linkedAt: text('linked_at').notNull(),
  },
  (t) => [index('turn_run_bindings_run_idx').on(t.runId)]
);
