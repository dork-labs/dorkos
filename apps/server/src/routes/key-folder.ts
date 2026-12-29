/**
 * Whether a program's key may name this folder for a chat (spec
 * `send-to-an-agent` §8.7, DOR-5325).
 *
 * A key without files (`filesHoldOf`) starts chats only in the folders of
 * registered agents. Only a folder the request names is judged. A chat that
 * already has a folder of its own stays in it whatever the request says, so
 * naming one there is not refused, and a chat that names none starts in the
 * default folder as before.
 *
 * @module routes/key-folder
 */
import path from 'node:path';
import type { MeshCore } from '@dorkos/mesh';
import { problemBody } from '@dorkos/http-kit';
import type { Problem } from '@dorkos/shared/problem';
import type { RequestFacts } from '../http/request-facts.js';
import { resolveCanonicalPath } from '../lib/boundary.js';
import { filesRefusal } from '../lib/program-reach/file-doors.js';
import { requestKeyWrites } from '../lib/program-reach/key-level-gate.js';
import { isRegisteredAgentsFolder } from '../services/session/launch/launch-caller.js';
import { ownChatFolder } from '../services/session/launch/resolve-chat-place.js';

/** Mesh, which lists the registered homes. */
type AgentHomes = Pick<MeshCore, 'listWithPaths'> | undefined;

/**
 * Whether a folder, as it is written, is surely a registered agent's. The name
 * goes on as the caller wrote it, so only a full path with no `~`, `.` or `..`
 * counts: every reader takes that one the same way. The folder judged is the
 * real one behind any link.
 *
 * @param meshCore - Mesh, which lists the registered homes.
 * @param folder - The folder, as the request names it.
 */
async function isPlainlyAnAgentsFolder(meshCore: AgentHomes, folder: string): Promise<boolean> {
  if (!path.isAbsolute(folder)) return false;
  const { root } = path.parse(folder);
  const bare = folder.length > root.length ? folder.replace(/[/\\]$/, '') : folder;
  if (path.resolve(folder) !== bare) return false;
  try {
    return isRegisteredAgentsFolder(meshCore, await resolveCanonicalPath(folder));
  } catch {
    return false;
  }
}

/**
 * Why this caller may not name these folders, or `undefined` when it may: a key
 * without files, and one of them is no registered agent's.
 *
 * @param facts - The request's facts.
 * @param meshCore - Mesh, which lists the registered homes.
 * @param folders - The folders the request names; an absent one is skipped.
 */
export async function keyFolderRefusal(
  facts: RequestFacts,
  meshCore: AgentHomes,
  folders: readonly (string | undefined)[]
): Promise<Problem | undefined> {
  const named = folders.filter((folder): folder is string => !!folder);
  if (named.length === 0) return undefined;
  const hold = (await requestKeyWrites(facts))?.filesHold();
  if (!hold) return undefined;
  const agents = await Promise.all(named.map((one) => isPlainlyAnAgentsFolder(meshCore, one)));
  if (agents.every(Boolean)) return undefined;
  return problemBody('forbidden', { detail: filesRefusal('folder', hold).error });
}

/**
 * {@link keyFolderRefusal} for a request about one chat, which passes when the
 * chat has a folder of its own: that one is used, never the one named.
 *
 * @param facts - The request's facts.
 * @param meshCore - Mesh, which lists the registered homes.
 * @param sessionId - The chat.
 * @param folders - The folders the request names; an absent one is skipped.
 */
export async function keyChatFolderRefusal(
  facts: RequestFacts,
  meshCore: AgentHomes,
  sessionId: string,
  folders: readonly (string | undefined)[]
): Promise<Problem | undefined> {
  const refused = await keyFolderRefusal(facts, meshCore, folders);
  return refused && (await ownChatFolder(sessionId)) === undefined ? refused : undefined;
}
