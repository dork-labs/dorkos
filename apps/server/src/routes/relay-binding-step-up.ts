/**
 * The claim feed's hold: claiming a chat for an agent at a looser permission
 * mode than a new route's default waits for the owner to confirm it's them
 * (DOR-4355). A claim at the default answers at once.
 *
 * The chat route writes themselves left for the capability mount (A1 ruling
 * R6): `relay.create_binding`, `relay.update_binding` and `relay.widen_binding`
 * (`services/relay/chat-routes/`). This mode test is the same rule's mode
 * field, judged against a new route (`lib/relay/chat-route-widening.ts`).
 *
 * @module routes/relay-binding-step-up
 */
import type { Context } from 'hono';
import type { ApiEnv } from '../http/api-chain.js';
import { CHAT_ROUTE_FIELD_RULES, NEW_CHAT_ROUTE } from '../lib/relay/chat-route-widening.js';
import { runFrontDoorWrite } from './front-door-step-up.js';

/**
 * Whether a new route's permission mode is looser than a new route's default.
 *
 * @param mode - The mode asked for, or none.
 */
export function modeStartsLooser(mode: string | undefined): boolean {
  return (
    mode !== undefined && CHAT_ROUTE_FIELD_RULES.permissionMode(NEW_CHAT_ROUTE.permissionMode, mode)
  );
}

/**
 * Run a claim now, or hold it for the owner when it raises.
 *
 * @param c - The request asking for the claim.
 * @param raises - Whether the claim raises what the new route may do.
 * @param held - What the hold records and the sheet says.
 * @param run - The claim, with its own answer.
 */
export function holdBindingRaise(
  c: Context<ApiEnv>,
  raises: boolean,
  held: { target: string; input: unknown; reason: string },
  run: () => Promise<Response>
): Promise<Response> {
  if (!raises) return run();
  return runFrontDoorWrite(c, {
    kind: 'relay.binding',
    ...held,
    subject: 'what a chat connection may do',
    run,
  });
}
