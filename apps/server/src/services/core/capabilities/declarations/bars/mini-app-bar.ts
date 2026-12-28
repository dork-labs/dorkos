/**
 * What a capability behind the `mini-app` bar may declare (DOR-4978, `routes/mini-app-bar.ts`).
 *
 * The bar is about one mini app's own page, and an agent may pass it, so the declaration takes
 * nothing that would read it as proof of a person or open it another way.
 *
 * @module services/core/capabilities/declarations/bars/mini-app-bar
 */
import { MINI_APP_DOORS, type MiniAppDoor } from '@dorkos/shared/capabilities';
import type { CapabilityDefinition } from '../../capability-definition.js';

/** The hold each door may declare; every other door holds nothing. */
const HOLD_AT: Readonly<Partial<Record<MiniAppDoor, 'setting' | 'hold'>>> = {
  'own-write': 'setting',
  'forward-allow': 'hold',
  'forward-agents': 'hold',
};

/**
 * Refuse a `mini-app` bar without a door from the closed list and a path that names the mini app,
 * or with an audience, a hint, an MCP surface, a CLI verb, a confirm-first hold, a network mode
 * other than `handler-rules`, or a "Confirm it's you" hold that is not a `setting` one (which runs
 * the owner's front-door bar itself) on the `own-write` door, or a `hold` one on a door that only
 * the person passes and that checks the confirming person too. The bar's own path is its only door
 * (`routes/own-path-only.ts`).
 *
 * @param capability - The capability being composed, declaring the bar.
 * @param fail - Throws naming what the declaration may not have.
 */
export function assertMiniAppBar(
  capability: Pick<CapabilityDefinition, 'network' | 'confirmFirst' | 'surfaces'>,
  fail: (why: string) => never
): void {
  const { surfaces, network, confirmFirst } = capability;
  const http = surfaces.http!;
  const has = 'has the mini-app bar, so it';
  if (!MINI_APP_DOORS.some((door) => door === http.miniAppDoor)) {
    fail(`${has} names its door from the closed list`);
  }
  if (!http.path?.includes('{id}')) fail(`${has} names the mini app as {id} in its path`);
  if (http.audience !== undefined) fail(`${has} has no audience`);
  if (http.agentsUse !== undefined) fail(`${has} names no hint`);
  if (surfaces.mcp !== undefined) fail(`${has} has no MCP surface`);
  if (surfaces.cli !== undefined) fail(`${has} has no CLI verb`);
  if (network !== undefined && network !== 'handler-rules') {
    fail(`${has} takes no network mode but handler-rules`);
  }
  if (confirmFirst !== undefined) fail(`${has} has no confirm-first hold`);
  if (http.stepUp !== undefined && http.stepUp.kind !== HOLD_AT[http.miniAppDoor!]) {
    fail(`${has} holds only what its door may hold`);
  }
}
