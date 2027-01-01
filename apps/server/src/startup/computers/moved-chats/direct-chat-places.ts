/**
 * Where an agent's Direct chat stays, for the person's to-dos (spec
 * `space-computer-contract` §9; step W20): read from the rule every hand-over
 * asks (`remote-target.ts`), and from the mode saved on the chat's own row.
 *
 * @module startup/computers/moved-chats/direct-chat-places
 */
import type { Db } from '@dorkos/db';
import {
  staysForGood,
  type RemoteTargetSources,
} from '../../../services/runs/remote-runs/remote-target.js';
import { everyIdOf } from '../../../services/session/resolution/session-key-registry.js';
import type { DirectChatPlace } from '../../../services/todos/turns/direct-chat-place.js';
import { remoteTargetsNow } from '../remote-hand-over.js';
import { registeredModes, strictestModeOf, type ModesOf } from './chat-mode-level.js';

/**
 * Build {@link DirectChatPlace}.
 *
 * @param db - The database.
 * @param sources - What the target rule reads; `undefined` while no hand-over is composed.
 * @param modesOf - A runtime's declared modes; the runtime registry's by default.
 */
export function createDirectChatPlace(
  db: Db,
  sources: () => RemoteTargetSources | undefined = remoteTargetsNow,
  modesOf: ModesOf = registeredModes
): DirectChatPlace {
  return {
    staysBehind(sessionId, agentId) {
      const from = sources();
      return (
        from !== undefined &&
        everyIdOf(sessionId).some((id) => staysForGood(from, id, agentId) !== null)
      );
    },
    modeLevel: (sessionId) => strictestModeOf(db, [sessionId], modesOf),
  };
}
