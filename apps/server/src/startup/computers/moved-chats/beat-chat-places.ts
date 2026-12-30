/**
 * Where an agent's beat chats stay, for the heartbeats (spec
 * `space-computer-contract` §9; step W20): read from the rule every hand-over
 * asks (`remote-target.ts`), and from the modes saved on the chats' own rows.
 *
 * @module startup/computers/moved-chats/beat-chat-places
 */
import { and, eq, gte, heartbeatBeats, inArray, sessionMetadata, type Db } from '@dorkos/db';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { READ_ONLY_LEVEL, levelOfMode, stricterLevel } from '@dorkos/shared/permission-semantics';
import type { DeclaredModes } from '@dorkos/shared/permission-semantics';
import { forwardedRuntimeOf } from '@dorkos/shared/wire/reads';
import { zonedDay } from '@dorkos/shared/working-hours';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import type { BeatChatPlaces } from '../../../services/heartbeats/moved-chat/moved-beat-chat.js';
import {
  staysForGood,
  type RemoteTargetSources,
} from '../../../services/runs/remote-runs/remote-target.js';
import { everyIdOf } from '../../../services/session/resolution/session-key-registry.js';
import { localBirthGuard } from '../agent-run-starts.js';
import { remoteTargetsNow } from '../remote-hand-over.js';

/** Longer than any local day, so a day's first beat is never missed. */
const A_DAY_AND_MORE_MS = 27 * 60 * 60_000;

/** A runtime's declared modes from this home's registry. */
function registeredModes(type: string): DeclaredModes | undefined {
  return runtimeRegistry.has(type)
    ? runtimeRegistry.get(type).getCapabilities().permissionModes
    : undefined;
}

/**
 * Build {@link BeatChatPlaces}.
 *
 * @param db - The database.
 * @param sources - What the target rule reads; `undefined` while no hand-over is composed.
 * @param modesOf - A runtime's declared modes; the runtime registry's by default.
 * @param now - The clock, epoch ms.
 */
export function createBeatChatPlaces(
  db: Db,
  sources: () => RemoteTargetSources | undefined = remoteTargetsNow,
  modesOf: (type: string) => DeclaredModes | undefined = registeredModes,
  now: () => number = Date.now
): BeatChatPlaces {
  /** The level of the mode set on a chat, `undefined` for none; one that can't be read is the strictest. */
  const levelOf = (row: { runtime: string | null; mode: string | null }) => {
    if (row.mode === null) return undefined;
    const type = row.runtime && (forwardedRuntimeOf(row.runtime)?.runtimeType ?? row.runtime);
    const modes = type ? modesOf(type) : undefined;
    return (modes && levelOfMode(modes, row.mode)) ?? READ_ONLY_LEVEL;
  };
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
      return db
        .select({ runtime: sessionMetadata.runtime, mode: sessionMetadata.permissionMode })
        .from(sessionMetadata)
        .where(inArray(sessionMetadata.sessionId, earlier.flatMap(everyIdOf)))
        .all()
        .map(levelOf)
        .filter((level): level is TurnPermissionLevel => level !== undefined)
        .reduce<TurnPermissionLevel | undefined>(
          (strictest, level) => (strictest ? stricterLevel(strictest, level) : level),
          undefined
        );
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
