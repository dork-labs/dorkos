/**
 * A key's reach, held on every chat door of the HTTP chain (spec
 * `send-to-an-agent` §8.7, DOR-5325).
 *
 * In the chain after the session gate and the agent-identity step, before any
 * route, so it covers every router a chat door lives in: the session routes,
 * the capability routes and the person-only groups. It acts only for a program
 * key with `own` reach (`seatScopeOf`); everyone else passes through untouched,
 * a key with `all` reach included. For that key, a person-only door answers
 * `403 person_only` (or as a chat that does not exist, where the door takes a
 * chat id), a seat-checked door answers a chat without the key's seat as one
 * that does not exist, and a new chat by a name it chose is refused. The list
 * of chats filters itself (`sessions.list`).
 *
 * Ahead of that, a key of either reach without files is refused the routes that
 * read files or take a folder (`file-doors.ts`), with `403 forbidden`.
 *
 * @module middleware/program-reach-gate
 */
import type { MiddlewareHandler } from 'hono';
import { problem, readJsonBody } from '@dorkos/http-kit';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts } from '../http/request-facts.js';
import {
  chatDoorOf,
  chatIdOf,
  doorMatches,
  NEW_CHAT_DOOR,
  opensNamedChat,
  type ChatDoor,
} from '../lib/program-reach/chat-doors.js';
import { ownReachRefusal } from '../lib/program-reach/no-key-doors.js';
import { fileRouteAsk, filesRefusal } from '../lib/program-reach/file-doors.js';
import { requestKeyWrites } from '../lib/program-reach/key-level-gate.js';
import { holdsSeat, seatScopeOf } from '../lib/program-reach/program-reach.js';

/** The refusal a person-only door gives a seat-bound caller. */
function personOnly(c: Parameters<MiddlewareHandler<ApiEnv>>[0], door: ChatDoor): Response {
  return door.asMissingChat
    ? problem(c, 'session_not_found', { detail: 'No chat with that id.' })
    : problem(c, 'person_only', { detail: ownReachRefusal(door.door) });
}

/** The gate, as chain middleware. */
export const programReachGate: MiddlewareHandler<ApiEnv> = async (c, next) => {
  const method = c.req.method;
  const path = c.req.path;
  if (!path.startsWith('/api/')) return next();
  const ask = fileRouteAsk(method, path, () => readJsonBody(c));
  const hold = ask && (await requestKeyWrites(honoRequestFacts(c)))?.filesHold();
  if (ask && hold) return problem(c, 'forbidden', { detail: filesRefusal(ask, hold).error });
  const door = chatDoorOf(method, path);
  if (!door) return next();
  const scope = seatScopeOf(honoRequestFacts(c));
  if (!scope) return next();
  if (doorMatches(NEW_CHAT_DOOR, method, path) && opensNamedChat(readJsonBody(c))) {
    return personOnly(c, NEW_CHAT_DOOR);
  }
  if (door.answer === 'person') return personOnly(c, door);
  const chatId = chatIdOf(path);
  // The list names no chat: it filters itself to the caller's seats.
  if (chatId !== undefined && !holdsSeat(scope, chatId)) {
    return problem(c, 'session_not_found', { detail: 'No chat with that id.' });
  }
  return next();
};
