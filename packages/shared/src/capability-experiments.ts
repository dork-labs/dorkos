/**
 * The experiments a capability's HTTP surface may be gated on
 * (`HttpSurface.experiment`, DOR-4978). Re-exported by `capabilities.ts`.
 *
 * @module capability-experiments
 */

/**
 * The experiments a capability may be gated on, by the Settings path of each
 * switch (Settings → Advanced → Experiments). A closed list: while the switch
 * is off, both HTTP doors answer the `/api` 404 before anything else, and the
 * registry refuses a name off this list when it is built. The server pins
 * every entry to its experiments list, so one cannot outlive its switch.
 */
export const HTTP_EXPERIMENTS = ['docs.enabled'] as const;

/** One experiment a capability may be gated on. See {@link HTTP_EXPERIMENTS}. */
export type HttpExperiment = (typeof HTTP_EXPERIMENTS)[number];
