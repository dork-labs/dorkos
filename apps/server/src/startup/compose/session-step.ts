/**
 * The session step (spec `computer-side-starts-alone` §7.1): the session
 * services, the permission gate and the notification pipeline, composed by
 * `index.ts` `start()`.
 *
 * Its own home, apart from `computer.ts`, because it still wires space-side
 * services (chat messages, to-dos, extensions, notifications, program keys)
 * beside the computer's, and reaches `core/auth` doing so. The computer entry
 * composes `computer.ts` alone (§7.3, E3b), so this step stays off its import
 * graph until C23b splits it into a computer half and a space half.
 *
 * @module startup/compose/session-step
 */
import { wireSessionServices, type WireSessionServicesInput } from '../steps/session-services.js';
import type { ServerRefs } from '../server-refs.js';
import type { ComputerRulesInputs } from './computer-rules.js';

/**
 * Wire the session services, permission gate and notification pipeline.
 *
 * @param refs - The server's live references, which shutdown reads.
 * @param built - What the steps before this one built.
 * @param rules - What the permission gate reads from the space side.
 */
export function startSessionServices(
  refs: ServerRefs,
  built: Omit<WireSessionServicesInput, 'rules'>,
  rules: ComputerRulesInputs
) {
  return wireSessionServices(refs, { ...built, rules });
}
