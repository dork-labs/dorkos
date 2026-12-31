/**
 * Where an agent's beat chats stay, for the heartbeats (spec
 * `space-computer-contract` §9; step W20): read from the rule every hand-over
 * asks (`remote-target.ts`), and from the modes saved on the chats' own rows.
 *
 * @module startup/computers/moved-chats/beat-chat-places
 */
import { and, eq, gte, heartbeatBeats, type Db } from '@dorkos/db';
import { zonedDay } from '@dorkos/shared/working-hours';
import type { BeatChatPlaces } from '../../../services/heartbeats/moved-chat/moved-beat-chat.js';
import {
  staysForGood,
  type RemoteTargetSources,
} from '../../../services/runs/remote-runs/remote-target.js';
import { everyIdOf } from '../../../services/session/resolution/session-key-registry.js';
import { localBirthGuard } from '../agent-run-starts.js';
import { remoteTargetsNow } from '../remote-hand-over.js';
import { registeredModes, strictestModeOf, type ModesOf } from './chat-mode-level.js';

/** Longer than any local day, so a day's first beat is never missed. */
const A_DAY_AND_MORE_MS = 27 * 60 * 60_000;

/**
 * Build {@link BeatChatPlaces}.
 *
 * @param db - The database.
 * @param sources - What the target rule reads; `undefined` while no hand-over is composed.
 * @param modesOf - A runtime's declared modes; the runtime registry's by default.
 * @param now - The clock, epoch ms.
 * @internal Exported for testing.
 */
export function createBeatChatPlaces(
  db: Db,
  sources: () => RemoteTargetSources | undefined = remoteTargetsNow,
  modesOf: ModesOf = registeredModes,
  now: () => number = Date.now
): BeatChatPlaces {
  return {
    staysBehind(sessionId, agentId) {
      const from = sources();
      return (
        from !== undefined &&
        everyIdOf(sessionId).some((id) => staysForGood(from, id, agentId) !== null)
      );
    },
    heldTo({ agentId, sessionId, date, zone }) {
      const from = sources();
      if (!from) return undefined;
      const own = new Set(everyIdOf(sessionId));
      const earlier = db
        .select({ chat: heartbeatBeats.turnSessionId, at: heartbeatBeats.startedAt })
        .from(heartbeatBeats)
        .where(
          and(
            eq(heartbeatBeats.agentId, agentId),
            gte(heartbeatBeats.startedAt, new Date(now() - A_DAY_AND_MORE_MS).toISOString())
          )
        )
        .all()
        .flatMap(({ chat, at }) =>
          chat !== null && !own.has(chat) && zonedDay(new Date(at), zone) === date ? [chat] : []
        );
      if (earlier.length === 0) return undefined;
      const hostOf = (chat: string) => from.bindingOf(chat)?.hostId ?? null;
      // A chat not bound yet runs where its agent is placed now.
      const here = from.boundHere(sessionId)
        ? null
        : (hostOf(sessionId) ?? from.placementOf(agentId)?.hostId ?? null);
      if (earlier.every((chat) => hostOf(chat) === here)) return undefined;
      return strictestModeOf(db, earlier, modesOf);
    },
  };
}

/**
 * What the heartbeats check about a beat's chat: that a new one is fresh, and
 * where one stays once its agent moved.
 *
 * @param db - The database.
 */
export function beatChatRules(db: Db) {
  return { checkFreshChat: localBirthGuard(), chatPlaces: createBeatChatPlaces(db) };
}
