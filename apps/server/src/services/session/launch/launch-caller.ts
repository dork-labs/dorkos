/**
 * Where a caller may start or feed a chat, asked the same way by every surface
 * that lets a caller choose (DOR-3644): the in-session `session_start` tool and
 * `POST /api/sessions/:id/messages`, plus the fork route's folder.
 *
 * A turn's identity is anchored to the folder it stands in
 * (`launch-resolver.ts`), so whoever picks the folder picks who the turn runs
 * as: its permission level, memory, connections, room seat and audit trail. A
 * person may pick any folder. An agent may pick its own home, a managed
 * workspace or worktree of it, or a folder no agent owns, and never another
 * agent's chat. A caller DorkOS cannot name as an agent may pick no agent's
 * folder or chat at all, since it could be any of them.
 *
 * One rule, in one place, so the tool and the route cannot drift apart again
 * (`session_start` refused this from DOR-790; the route never asked).
 *
 * @module services/session/launch/launch-caller
 */
import fs from 'node:fs';
import path from 'node:path';
import type { MeshCore } from '@dorkos/mesh';
import { homeRunLaterPlaces, xdgConfigHome } from '@dorkos/shared/run-later-places';
import { sessionAgentFacts } from '../turn-port/agent-facts.js';
import { expandTilde } from '../../../lib/boundary.js';
import { canonical, isProtectedPath } from '../../core/protected-paths/protected-path-check.js';
import { protectedPathRoots } from '../../core/protected-paths/protected-path-roots.js';

/**
 * Who chose where a chat runs. `person`: the person, at the app. `agent`: an
 * agent DorkOS verified, by its home. `program`: one of the person's API keys,
 * by its record id (spec `send-to-an-agent` §12.1), whose level is read when a
 * rule asks, never carried here. `unidentified`: anything else that is not the
 * person (a caller with no key once an owner exists, a revoked or expired token).
 *
 * Absent on a launch the server places itself (a schedule, a beat, a room
 * turn, a carry-over), where no caller chose the folder.
 */
export type SessionLauncher =
  | { readonly kind: 'person' }
  | { readonly kind: 'agent'; readonly agentPath: string }
  | { readonly kind: 'program'; readonly keyId: string }
  | { readonly kind: 'unidentified' };

/** Why {@link launchPlaceRefusal} refused, kept apart so `session_start` can keep its codes. */
export type LaunchPlaceRefusalCode =
  | 'NOT_THE_CALLER'
  | 'OTHER_AGENTS_FOLDER'
  | 'OTHER_AGENTS_CHAT'
  | 'UNIDENTIFIED_LAUNCHER'
  | 'PROTECTED_FOLDER';

/** A refused place, with the sentence the caller shows as-is. */
export interface LaunchPlaceRefusal {
  /** Which rule refused it. */
  code: LaunchPlaceRefusalCode;
  /** The sentence. */
  message: string;
}

/** The refusal for a session that would run as some other agent. */
export const NOT_THE_CALLER_MESSAGE =
  'An agent can start a session only as itself. Leave out agentPath, or give your own folder.';

/** The refusal for a folder that belongs to another agent. */
export const OTHER_AGENTS_HOME_MESSAGE =
  "That folder belongs to another agent. Start the session in a folder that is not another agent's.";

/** The refusal for a message into a chat another agent runs. */
export const OTHER_AGENTS_CHAT_MESSAGE =
  'That chat belongs to another agent. To reach it, send it a message with chat_send instead.';

/** The refusal for a caller DorkOS cannot name, asking for an agent's folder or chat. */
export const UNIDENTIFIED_LAUNCHER_MESSAGE =
  "DorkOS can't tell which agent is asking, so it can't start work in an agent's folder or chat.";

/** The refusal for starting a new chat in DorkOS's data folder, the home folder, or above either. */
export const PROTECTED_FOLDER_MESSAGE =
  "That folder holds DorkOS's private files, so no agent can start a chat there. Use your own folder.";

/**
 * The refusal for a message into a chat no agent runs, standing in one of those folders.
 *
 * @internal Exported for testing.
 */
export const PROTECTED_CHAT_MESSAGE =
  'That chat stands where DorkOS keeps private files, so only the person can post there.';

/** The same refusal when the caller named no folder and the default is one of them. */
export const PROTECTED_DEFAULT_FOLDER_MESSAGE =
  'No folder was named, and the default holds private files. Name a folder with `cwd`.';

/**
 * The refusal for a key below Full autonomy, in a folder whose files run on their own.
 *
 * @internal Exported for testing.
 */
export const KEY_NEEDS_FULL_FOLDER_MESSAGE =
  'A key needs Full autonomy to use a chat in that folder.';

/** Where the launch would run, as far as the caller named it. */
export interface LaunchPlace {
  /** The folder the turn would stand in. */
  cwd?: string;
  /** The agent the request names as the chat's owner. */
  agentPath?: string;
  /** The agent an existing chat already runs as. */
  chatAgent?: string | null;
  /** True when the caller named no folder and `cwd` is the server's default. */
  defaulted?: boolean;
}

/** Whether `dir` is `root` or inside it. */
function isWithin(root: string, dir: string): boolean {
  const rel = path.relative(root, dir);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * The folder a chat given `dir` really stands in: each link is followed before
 * the `..` after it, as the system does when it opens the folder, and a part
 * that doesn't exist yet is kept as written. Throws when it can't be told.
 *
 * @param dir - The folder, as given.
 */
function realFolder(dir: string): string {
  const real = canonical(dir, process.cwd());
  const missing: string[] = [];
  // The disk's own spelling (a Mac's disk ignores case) of the part that exists.
  for (let at = real; ; at = path.dirname(at)) {
    try {
      return path.join(fs.realpathSync.native(at), ...missing);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || at === path.dirname(at)) {
        throw error;
      }
      missing.unshift(path.basename(at));
    }
  }
}

/**
 * A folder's real path ({@link realFolder}), or its resolved spelling when it
 * can't be told. Both sides of a containment check go through this, because the
 * boundary check hands back `cwd` real-pathed while Mesh keeps each home as
 * registered: a home under a symlink (macOS's `/tmp`) would otherwise never
 * contain a `cwd` that is inside it.
 *
 * @param dir - The folder.
 */
export function realOr(dir: string): string {
  try {
    return realFolder(dir);
  } catch {
    return path.resolve(dir);
  }
}

/** The folders `dir` can name: itself, and the one a leading `~` stands for. */
function namedFolders(dir: string): string[] {
  return [...new Set([dir, expandTilde(dir)])].map(realFolder);
}

/** The innermost registered home `cwd` sits in, real-pathed, if any. */
function owningHome(meshCore: Pick<MeshCore, 'listWithPaths'> | undefined, cwd: string) {
  const target = realOr(cwd);
  return (
    (meshCore?.listWithPaths() ?? [])
      .map((agent) => realOr(agent.projectPath))
      .filter((home) => isWithin(home, target))
      // The innermost home is the folder's owner: an agent may keep another's
      // home inside its own, and the one closer to `cwd` is the one standing there.
      .sort((a, b) => b.length - a.length)[0]
  );
}

/**
 * Whether `cwd` belongs to an agent other than `callerPath`: it resolves to
 * another agent's home (its home, a managed workspace or a linked worktree of
 * it), or it sits inside a registered agent's home that is not the caller's.
 *
 * @param meshCore - Mesh, which lists the registered homes.
 * @param cwd - The folder the session would work in.
 * @param callerPath - The calling agent's own home.
 */
export function isOtherAgentsFolder(
  meshCore: Pick<MeshCore, 'listWithPaths'> | undefined,
  cwd: string,
  callerPath: string
): boolean {
  if (sessionAgentFacts().home(cwd, callerPath).kind === 'refused') return true;
  const owner = owningHome(meshCore, cwd);
  return owner !== undefined && owner !== realOr(callerPath);
}

/**
 * Whether `cwd` belongs to any agent at all: it resolves to a home, or sits
 * inside a registered one.
 *
 * @param meshCore - Mesh, which lists the registered homes.
 * @param cwd - The folder the session would work in.
 */
export function isAnyAgentsFolder(
  meshCore: Pick<MeshCore, 'listWithPaths'> | undefined,
  cwd: string
): boolean {
  return sessionAgentFacts().home(cwd).kind !== 'none' || owningHome(meshCore, cwd) !== undefined;
}

/**
 * Whether `cwd` is surely a registered agent's folder: its home, a managed
 * workspace or a linked worktree of it, or a folder inside its home. Unlike
 * {@link isAnyAgentsFolder}, a folder whose owner can't be settled is not one,
 * since here a yes lets a caller in.
 *
 * @param meshCore - Mesh, which lists the registered homes.
 * @param cwd - The folder the caller named.
 */
export function isRegisteredAgentsFolder(
  meshCore: Pick<MeshCore, 'listWithPaths'> | undefined,
  cwd: string
): boolean {
  const { kind } = sessionAgentFacts().home(cwd);
  if (kind === 'refused') return false;
  return kind !== 'none' || owningHome(meshCore, cwd) !== undefined;
}

/**
 * Whether a caller other than the person may not start a new chat in `cwd`, or
 * post into a chat there that no agent runs (DOR-4060, DOR-5235), since every
 * file tool trusts a chat's own folder:
 *
 * - a folder on the protected-files list, always;
 * - DorkOS's data folder, or anything inside it but an agent's home or a
 *   managed workspace;
 * - the home folder, or any folder above it or the data folder, unless it is
 *   the caller's own folder or inside it (a dev data folder sits in its repo).
 *
 * Every spelling is judged by the folder it leads to ({@link realFolder}).
 *
 * @param cwd - The folder the chat stands in, or a new one would.
 * @param ownFolder - The calling agent's own home, when DorkOS knows it.
 */
export function isProtectedLaunchFolder(cwd: string, ownFolder?: string): boolean {
  try {
    return namedFolders(cwd).some((target) => isProtectedTarget(target, ownFolder));
  } catch {
    // A folder that cannot be checked is not a folder to start in.
    return true;
  }
}

/** {@link isProtectedLaunchFolder} for one real folder. Throws when it can't be checked. */
function isProtectedTarget(target: string, ownFolder?: string): boolean {
  const roots = protectedPathRoots(target);
  if (isProtectedPath(target, 'read', roots)) return true;
  const data = realOr(roots.data);
  if (isWithin(data, target)) {
    return !['agents', 'workspaces'].some(
      (place) => isWithin(path.join(data, place), target) && target !== path.join(data, place)
    );
  }
  if (!isWithin(target, data) && !isWithin(target, realOr(roots.home))) return false;
  return ownFolder === undefined || !isWithin(realOr(ownFolder), target);
}

/**
 * Whether `cwd` is, is inside, or holds a place whose files run later on their
 * own (`homeRunLaterPlaces`): a chat may edit its own folder's files, so
 * a key below Full autonomy runs none there. True when it can't be checked.
 *
 * @param cwd - The folder the chat stands in, or a new one would.
 */
export function touchesRunLaterPlace(cwd: string): boolean {
  try {
    // Compared without case, so a place that doesn't exist yet matches any spelling.
    const places = homeRunLaterPlaces(expandTilde('~'), xdgConfigHome()).map((place) =>
      realOr(place).toLowerCase()
    );
    return namedFolders(cwd)
      .map((folder) => folder.toLowerCase())
      .some((folder) => places.some((place) => isWithin(place, folder) || isWithin(folder, place)));
  } catch {
    return true;
  }
}

/**
 * Why this caller may not run a chat at this place, or `null` when it may.
 * A person is never refused here. The protected-folder rule asks of a new chat
 * (no `chatAgent`) and of a chat no agent runs (`chatAgent: null`), so in such a
 * folder only an agent's own chat, like its schedule's, takes its messages. A key
 * below Full autonomy is also asked where the turn stands, whoever runs the chat
 * ({@link touchesRunLaterPlace}).
 *
 * @param meshCore - Mesh, which lists the registered homes.
 * @param launcher - Who chose the place.
 * @param place - The folder, the named owner and an existing chat's agent.
 */
export function launchPlaceRefusal(
  meshCore: Pick<MeshCore, 'listWithPaths'> | undefined,
  launcher: SessionLauncher,
  place: LaunchPlace
): LaunchPlaceRefusal | null {
  if (launcher.kind === 'person') return null;
  const ownFolder = launcher.kind === 'agent' ? launcher.agentPath : undefined;
  if (
    place.cwd !== undefined &&
    place.chatAgent == null &&
    isProtectedLaunchFolder(place.cwd, ownFolder)
  ) {
    // Joining an existing chat names no folder of its own, so it never gets the
    // "name a folder" sentence.
    const message =
      place.chatAgent === null
        ? PROTECTED_CHAT_MESSAGE
        : place.defaulted
          ? PROTECTED_DEFAULT_FOLDER_MESSAGE
          : PROTECTED_FOLDER_MESSAGE;
    return { code: 'PROTECTED_FOLDER', message };
  }
  // A program feeds the chats its reach allows (the chain's gate holds it) at
  // its own level, marked unless trusted: no agent's folder is its own to guard.
  if (launcher.kind === 'program') {
    // With no folder known, the turn stands in its agent's home.
    const folder = place.cwd ?? place.chatAgent ?? place.agentPath;
    return folder !== undefined &&
      touchesRunLaterPlace(folder) &&
      !sessionAgentFacts().keyHasFullAutonomy(launcher.keyId)
      ? { code: 'PROTECTED_FOLDER', message: KEY_NEEDS_FULL_FOLDER_MESSAGE }
      : null;
  }
  if (launcher.kind === 'unidentified') {
    const agents =
      place.agentPath !== undefined ||
      !!place.chatAgent ||
      (place.cwd !== undefined && isAnyAgentsFolder(meshCore, place.cwd));
    return agents
      ? { code: 'UNIDENTIFIED_LAUNCHER', message: UNIDENTIFIED_LAUNCHER_MESSAGE }
      : null;
  }
  const own = realOr(launcher.agentPath);
  if (place.agentPath !== undefined && realOr(place.agentPath) !== own) {
    return { code: 'NOT_THE_CALLER', message: NOT_THE_CALLER_MESSAGE };
  }
  if (place.chatAgent && realOr(place.chatAgent) !== own) {
    return { code: 'OTHER_AGENTS_CHAT', message: OTHER_AGENTS_CHAT_MESSAGE };
  }
  if (place.cwd !== undefined && isOtherAgentsFolder(meshCore, place.cwd, launcher.agentPath)) {
    return { code: 'OTHER_AGENTS_FOLDER', message: OTHER_AGENTS_HOME_MESSAGE };
  }
  return null;
}

/**
 * What the chat's binding records as having launched it: the agent's Mesh id,
 * its home when Mesh cannot name it, `program:<key id>` for a program, or
 * `unidentified`. `undefined` for a
 * person, whose own chat needs no such note.
 *
 * @param meshCore - Mesh, which names each registered home.
 * @param launcher - Who chose the place.
 */
export function launchedByOf(
  meshCore: Pick<MeshCore, 'listWithPaths'> | undefined,
  launcher: SessionLauncher
): string | undefined {
  if (launcher.kind === 'person') return undefined;
  if (launcher.kind === 'unidentified') return 'unidentified';
  if (launcher.kind === 'program') return `program:${launcher.keyId}`;
  const own = realOr(launcher.agentPath);
  const agent = (meshCore?.listWithPaths() ?? []).find((a) => realOr(a.projectPath) === own);
  return agent?.id ?? launcher.agentPath;
}
