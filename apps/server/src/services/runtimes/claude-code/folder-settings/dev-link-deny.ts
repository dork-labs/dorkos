/**
 * Keep a held turn's file tools out of every dev-linked folder (DOR-4896).
 *
 * A dev link runs whatever its working folder holds, approved by path, so an edit there runs
 * with no click (DOR-2696). That is the point for a person working on their own package, and
 * the same shape as an agent's own mini apps folder, which a held turn may not write
 * (`agent-extensions-deny.ts`, Security S1 on #3280). So a turn that read words from someone
 * other than the owner (the outsider mark or the outside-words note, `turnReadOutsideWords`, the
 * predicate the permission gate uses) or runs under a ceiling may not write a dev-linked folder
 * either. Every other turn is unchanged. Claude Code only, like the own mini apps rule.
 *
 * Two layers, as for the own mini apps folder: deny rules added at launch, which hold at every
 * permission level, and a `PreToolUse` hook (`tool-gate/dev-link-hook.ts`) that re-reads the
 * turn and the links at each call, so a mark that lands after launch, or a link made after
 * launch, is covered too, and the agent is told why. The shell is the guard's: a held turn's
 * shell write there that the guard can read from the command is refused too
 * ({@link heldShellFolders}, DOR-5023). The guard reads command text, so a program that writes a
 * path the command never names is past it (`shell-path-guard.ts` names those limits).
 *
 * Each link is named by its working folder and its slot (the link in the package's normal
 * place), each as written and through its real path, so a write through either reaches the
 * rule. A registry DorkOS cannot read names no folder: then no slot counts as dev-linked and
 * nothing in one runs (`dev-links/registry.ts`).
 *
 * The shell guard names these folders from the registry at each call; the file-tool deny rules
 * name them at launch (a scope Security agreed for DOR-5023).
 *
 * @module services/runtimes/claude-code/folder-settings/dev-link-deny
 */
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { expandTilde } from '../../../../lib/boundary.js';
import { resolveDorkHome } from '../../../../lib/dork-home.js';
import { logger } from '../../../../lib/logger.js';
import { readDevLinks } from '../../../marketplace/dev-links/registry.js';
import {
  onRunningTurnOutsider,
  keptOutsideWordsHold,
} from '../../../core/turn-power/outsider-turn.js';
import {
  ceilingCarriesOutsider,
  ceilingHoldsForOutsider,
} from '@dorkos/shared/permission-semantics';
import { reportMarkRefused } from '../../shared/policy/mark-refusal-report.js';
import type { heldToACeiling } from '../turn-permission.js';
import { addLaunchDenyRules, writeDenyRules } from '../messaging/directory-grants.js';
import {
  applyLaunchExtensionsDeny,
  extensionFolderNames,
  ownExtensionsDeniable,
  storedAgentHomesOf,
} from './agent-extensions-deny.js';

/** The session's ceilings, as `heldToACeiling` reads them. */
type CeilingedSession = Parameters<typeof heldToACeiling>[0];

/**
 * A file tool's path with a leading `~`, `$HOME` or `${HOME}` opened to the person's home, the
 * way the held-folder hooks read it before matching (DOR-5023).
 *
 * @param target - The path a file tool was aimed at.
 */
export function openHomePath(target: string): string {
  return expandTilde(target.replace(/^\$(?:HOME|\{HOME\})(?=\/|$)/, '~'));
}

/** The real path of `target`, or `undefined` when it does not exist. */
async function realpathOrUndefined(target: string): Promise<string | undefined> {
  try {
    return await realpath(target);
  } catch {
    return undefined;
  }
}

/**
 * Every spelling of every dev-linked folder: each link's working folder and slot, as recorded
 * and through their real paths.
 *
 * @param dorkHome - DorkOS's data directory.
 */
export async function devLinkFolderNames(dorkHome: string): Promise<string[]> {
  const reading = await readDevLinks(dorkHome);
  if (!('links' in reading)) return [];
  const names = new Set<string>();
  for (const link of reading.links) {
    for (const folder of [link.target, link.slot]) {
      names.add(path.resolve(folder));
      const real = await realpathOrUndefined(folder);
      if (real) names.add(real);
    }
  }
  return [...names];
}

/**
 * What holds a turn out of these folders, as its audit line names it: its outsider mark, the
 * outside-words note, a stranger's hold, background work an earlier limited turn left running,
 * or any other ceiling (the agent's own level and another agent's look the same here).
 */
export type FolderHold = 'mark' | 'note' | 'stranger' | 'background' | 'limit';

/** The held-only folders as the shell guard takes them: every spelling, by what each one is. */
export interface HeldFolders {
  /** What holds the turn, for the refusal's audit line. */
  heldBy: FolderHold;
  /** Every spelling of every dev-linked folder ({@link devLinkFolderNames}). */
  devLinks: readonly string[];
  /** Every spelling of the turn's own agent's mini apps folder. */
  ownMiniApps: readonly string[];
  /** Every spelling of every other agent's mini apps folder. */
  otherMiniApps: readonly string[];
}

/**
 * Whether this turn may not write a dev-linked folder or a mini apps folder: it runs under a
 * ceiling, or read words from someone other than the owner (its outsider mark, which is every
 * mark that holds, or the outside-words note). The one test every held-folder rule reads, file
 * tools and shell alike (DOR-5023): the mini apps rules once read the mark alone and missed the
 * note.
 *
 * @param session - The session's ceilings.
 * @param sessionId - The calling session.
 * @param agentHome - The turn's agent's home, when it runs as one.
 */
export function turnHoldsFolders(
  session: CeilingedSession,
  sessionId: string,
  agentHome: string | undefined
): boolean {
  return folderHold(session, sessionId, agentHome) !== undefined;
}

/**
 * What holds this turn out of these folders ({@link turnHoldsFolders}), or `undefined` when nothing
 * does: this turn's ceiling first, then background work's, then the outsider mark, then the
 * outside-words note.
 *
 * @param session - The session's ceilings.
 * @param sessionId - The calling session.
 * @param agentHome - The turn's agent's home, when it runs as one.
 */
export function folderHold(
  session: CeilingedSession,
  sessionId: string,
  agentHome: string | undefined
): FolderHold | undefined {
  const ceiling = session.turnPermissionCeiling;
  if (ceiling !== undefined) {
    if (ceilingHoldsForOutsider(ceiling)) return 'stranger';
    return ceilingCarriesOutsider(ceiling) ? 'mark' : 'limit';
  }
  if (session.backgroundPermissionCeiling !== undefined) return 'background';
  // Setup folders: a gate the Outside text switch never lifts (D9).
  return keptOutsideWordsHold(sessionId, agentHome);
}

/**
 * Every id a running turn's marks may be kept under: the id it launched with and the runtime's
 * id once known, so a mark recorded under either holds the turn (as `cross-agent.ts` reads them).
 *
 * @param session - The session, with the runtime's id once known.
 * @param sessionId - The id the turn launched with.
 */
export function heldTurnIds(session: { sdkSessionId?: string }, sessionId: string): string[] {
  return [...new Set([session.sdkSessionId, sessionId])].filter(
    (id): id is string => typeof id === 'string' && id !== ''
  );
}

/**
 * {@link folderHold} over every id the turn is known by ({@link heldTurnIds}): the first hold
 * any of them reads, or `undefined` when none does.
 *
 * @param session - The session's ceilings, with the runtime's id once known.
 * @param sessionId - The id the turn launched with.
 * @param agentHome - The turn's agent's home, when it runs as one.
 */
export function folderHoldOfTurn(
  session: CeilingedSession & { sdkSessionId?: string },
  sessionId: string,
  agentHome: string | undefined
): FolderHold | undefined {
  for (const id of heldTurnIds(session, sessionId)) {
    const held = folderHold(session, id, agentHome);
    if (held !== undefined) return held;
  }
  return undefined;
}

/** The holds a mark placed: a stranger's start, a carried mark, the mark, the outside-words note. */
const MARK_HOLDS: ReadonlySet<FolderHold> = new Set(['stranger', 'mark', 'note']);

/**
 * Record a tool call a held folder refused because the turn was marked (spec `fewer-asks` §5.3).
 * A hold for any other reason (a limit, background work) writes nothing here.
 *
 * @param sessionId - The calling session.
 * @param toolName - The tool refused, by name; never its input.
 * @param heldBy - What held the turn, when it could be read.
 */
export function recordHeldFolderRefusal(
  sessionId: string,
  toolName: string,
  heldBy: FolderHold | undefined
): void {
  if (heldBy !== undefined && MARK_HOLDS.has(heldBy)) {
    reportMarkRefused(sessionId, toolName, 'held-folders');
  }
}

/**
 * Call `onMarked` each time the running turn of `sessionId` is marked as one that read outside
 * text, under any id of its chat, the one way a hold lands while a turn runs
 * (`markRunningTurnOutsider`). For a runtime whose
 * folder rules are fixed when the turn launches (Codex, DOR-5023).
 *
 * @param sessionId - The turn's session.
 * @param onMarked - Called after the mark is recorded.
 * @returns Stops watching.
 */
export function watchRunningTurnMark(sessionId: string, onMarked: () => void): () => void {
  return onRunningTurnOutsider(sessionId, onMarked);
}

/**
 * What an agent is told when a dev-linked folder is read-only this turn: the rule and why, so
 * it never guesses or asks someone to copy the change in by hand. A person may read it in the
 * chat, so each sentence keeps to the app-copy length (`writing-app-copy`).
 *
 * @param folder - The dev-linked folder the write was aimed at, when known.
 */
export function devLinkReadOnlyMessage(folder?: string): string {
  return (
    `${folder ? `${folder} is linked for development` : 'This folder is linked for development'}` +
    ', so it’s read-only in this turn. ' +
    'This turn read words from outside your team, or runs under a limit. ' +
    'Tell your owner the change instead. Don’t ask anyone to copy files in.'
  );
}

/**
 * Add deny rules for every dev-linked folder to a held launch's settings, beside any rules
 * already there. A launch that is not held is left as it is.
 *
 * @param sdkOptions - The launch options, mutated in place.
 * @param turn - The session's ceilings, its id, the turn's agent home and DorkOS's data directory.
 * @internal Exported for testing.
 */
export async function applyLaunchDevLinkDeny(
  sdkOptions: Options,
  turn: {
    session: CeilingedSession;
    sessionId: string;
    agentHome: string | undefined;
    dorkHome: string;
  }
): Promise<void> {
  if (!turnHoldsFolders(turn.session, turn.sessionId, turn.agentHome)) return;
  const rules = new Set<string>();
  for (const folder of await devLinkFolderNames(turn.dorkHome)) {
    const denied = writeDenyRules(folder, 'folder');
    if (!denied) {
      // The hook still refuses writes there; only the launch rule is missing.
      logger.warn(
        `[claude-code] Could not add a launch rule for the dev-linked folder ${folder}: its ` +
          `path has a character file rules cannot match`
      );
      continue;
    }
    for (const rule of denied) rules.add(rule);
  }
  addLaunchDenyRules(sdkOptions, [...rules]);
}

/**
 * Every launch's rules for the folders a held turn may not write: other agents' mini apps and,
 * when held, its own (`applyLaunchExtensionsDeny`), and every dev-linked folder
 * ({@link applyLaunchDevLinkDeny}).
 *
 * @param sdkOptions - The launch options, mutated in place.
 * @param turn - The session's ceilings, its id, the turn's agent home and the agent registry.
 */
export async function applyLaunchHeldFolderDeny(
  sdkOptions: Options,
  turn: Parameters<typeof applyLaunchExtensionsDeny>[1]
): Promise<void> {
  applyLaunchExtensionsDeny(sdkOptions, turn);
  await applyLaunchDevLinkDeny(sdkOptions, { ...turn, dorkHome: resolveDorkHome() });
}

/**
 * The folders a held turn's shell may not write (DOR-5023), or `undefined` for a turn that is not
 * held. Read at each shell call, so a mark that lands mid-turn, a link made since launch and an
 * agent registered since launch are all covered. A home whose mini apps folder is DorkOS's global
 * one is left out, as the file-tool rules leave it out (`ownExtensionsDeniable`).
 *
 * Held is read under every id the turn is known by ({@link folderHoldOfTurn}): the one it
 * launched with and the session's runtime id once known.
 *
 * @param turn - The session's ceilings and runtime id, the id the turn launched with, the turn's
 *   agent home, the agent registry and DorkOS's data directory.
 */
export async function heldShellFolders(turn: {
  session: CeilingedSession & { sdkSessionId?: string };
  sessionId: string;
  agentHome: string | undefined;
  registry: Parameters<typeof storedAgentHomesOf>[0];
  dorkHome: string;
  /** What held an earlier call in this launch, which holds this one too. */
  held?: FolderHold;
}): Promise<HeldFolders | undefined> {
  const heldBy = folderHoldOfTurn(turn.session, turn.sessionId, turn.agentHome) ?? turn.held;
  if (!heldBy) return undefined;
  return { heldBy, ...(await heldFolderNames(turn)) };
}

/**
 * The folders a held turn may not write, whether or not this turn is held: what
 * {@link heldShellFolders} returns without the hold. A home whose mini apps folder is DorkOS's
 * global one is left out (`ownExtensionsDeniable`).
 *
 * @param turn - The turn's agent home, the agent registry and DorkOS's data directory.
 */
export async function heldFolderNames(turn: {
  agentHome: string | undefined;
  registry: Parameters<typeof storedAgentHomesOf>[0];
  dorkHome: string;
}): Promise<Omit<HeldFolders, 'heldBy'>> {
  const deniable = (home: string) => ownExtensionsDeniable(home, turn.dorkHome);
  const own = turn.agentHome && deniable(turn.agentHome) ? turn.agentHome : undefined;
  const others = storedAgentHomesOf(turn.registry).filter(
    (home) => deniable(home) && (!own || path.resolve(home) !== path.resolve(own))
  );
  return {
    devLinks: await devLinkFolderNames(turn.dorkHome),
    ownMiniApps: own ? extensionFolderNames(own) : [],
    otherMiniApps: [...new Set(others.flatMap(extensionFolderNames))],
  };
}
