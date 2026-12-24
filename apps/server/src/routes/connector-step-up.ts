/**
 * The words the front-door bar uses when a person's change to a connected app gives access
 * (DOR-4355). A change that gives an agent or a mini app more waits for the owner to confirm it's
 * them (`routes/front-door-step-up.ts`); one that takes access away stays immediate
 * (`services/connectors/reconciliation/only-removes-access.ts`).
 *
 * @module routes/connector-step-up
 */

/** What a refused connected-app change names, as the front-door bar words it. */
export const CONNECTED_APPS = 'connected apps';
