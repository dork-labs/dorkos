/**
 * A forwarding runtime's `endSessionsWhere` (spec `space-computer-contract`
 * §6.2, proof O20; step W16): the chats of this runtime the computer's latest
 * status named live, picked by the caller, are ended on the computer with
 * `sessions.end`, which calls that computer's own runtime's
 * `endSessionsWhere` for them: their warm processes and background work end
 * there. The ids the computer answers are the ones that ended.
 *
 * - **No computer path is handed to the picker.** A computer's folder is a
 *   label on the home (§6.2, "No home path crosses"), so each chat is offered
 *   with no folder: the picker decides by the home's own record of the chat
 *   (a pause asks its run record whose chat it is), never by a path the
 *   computer reported.
 * - **Its runs are not stopped here.** A pause stops each live run of the
 *   agent through the turn port first (`pause-runs.ts`, `turn.stop`); this
 *   only ends the chats.
 * - **Away, it ends nothing** and answers `[]`: the pause records that, and
 *   the run's copy ends with its life.
 *
 * @module services/core/hub-relay/forwarding-runtime/end-sessions
 */
import { picksSession, type LiveSessionRef } from '@dorkos/shared/agent-runtime';
import type { ComputerStatusRuns } from '@dorkos/shared/wire/status';
import {
  SESSIONS_END_MAX,
  encodeTurnControlFrame,
  parseTurnControlAnswer,
  type SessionsEndRequest,
} from '@dorkos/shared/wire/turns';
import type { HubComputerConnection } from '../computer-connection.js';

/** What ending one computer's chats reads and sends through. */
export interface RemoteSessionEnds {
  /** The live chats the computer's latest status named, `[]` before one. */
  chats(): ComputerStatusRuns['chats'];
  /** The computer's live connection, or `null` while it is away. */
  connection(): Pick<HubComputerConnection, 'sendControl'> | null;
}

/**
 * End the chats of one runtime on its computer that the caller picks.
 *
 * @param ends - The computer's latest chats and its connection.
 * @param runtimeType - The runtime's type on the computer.
 * @param belongs - The caller's picker; offered each chat with no folder.
 * @returns The ids of the chats the computer ended.
 */
export async function endRemoteSessions(
  ends: RemoteSessionEnds | undefined,
  runtimeType: string,
  belongs: (session: LiveSessionRef) => boolean
): Promise<string[]> {
  const connection = ends?.connection() ?? null;
  if (!ends || connection === null) return [];
  const picked = ends
    .chats()
    .filter((chat) => chat.runtimeType === runtimeType)
    .map((chat) => chat.sessionId)
    .filter((sessionId) => picksSession(belongs, { sessionId, cwd: undefined }));
  const ended: string[] = [];
  for (let at = 0; at < picked.length; at += SESSIONS_END_MAX) {
    const request: SessionsEndRequest = {
      op: 'sessions.end',
      sessionIds: picked.slice(at, at + SESSIONS_END_MAX),
    };
    const answer = await connection.sendControl(
      ['sessions.end'],
      (id) => encodeTurnControlFrame(id, request),
      parseTurnControlAnswer(request)
    );
    if (answer.ok) ended.push(...(answer.body as { ended: string[] }).ended);
  }
  return ended;
}
