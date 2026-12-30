/**
 * The one trusted-source check (spec `fewer-asks` §7.2): whether a read came from a place the owner
 * says only the team can write to, so it does not mark the turn. Every reader names its source
 * (`mark-source.ts`); this alone decides. No reader decides on its own.
 *
 * ## Read at call time
 *
 * The list is read each time it is asked, never copied into a turn's record, so trusting a place
 * later stops it marking and removing it marks again (§8.2.1, option 1). The carried-hold check
 * calls the same function when it judges a carried source.
 *
 * ## Fails toward marking
 *
 * Nothing is trusted when:
 *
 * - no list is set (before boot, and in tests), or it cannot be read;
 * - the agent is not named, or is not one the owner made (§7.3, from the owner-made record, never a
 *   manifest): an agent from anywhere else takes no global trusted source;
 * - the source's kind is not one an entry can name (a room, a chat, memory, a start, `unknown`);
 * - an MCP read whose endpoint this turn's own launch did not report (`mcp-endpoint-capture.ts`),
 *   or whose endpoint is not the one its entry was added with, or an entry with no endpoint: a
 *   server's name alone never matches;
 * - the source lacks what its match needs: a shell command or page that may have reached another
 *   host too (`soleHost`), a repo it did not name alone (`soleRepo`), a file whose real path is
 *   not known;
 * - the entry is narrowed to a place inside a connection, and the read's source carries no proven
 *   `scope` for that same place (kind and value): only the connector read sets one, after proving
 *   it in the same call (`connectors/execution/read-scope/`);
 * - the source is part of an app agents wrote issues or comments in without asking, through any
 *   connection to it or a page on its own site: what an agent wrote there can hold words from
 *   elsewhere, so while any such write is on record ({@link TrustedSourcesPort.unaskedWritesIn})
 *   a read of that app marks, whatever the list says;
 * - the read is of a room's attachments, which anyone in the room can write, whatever folder
 *   entry would cover the path.
 *
 * Trust is by source only. Nothing here reads who wrote the text (bar 5), and no host or app is
 * treated specially (D2).
 *
 * @module services/core/turn-power/mark-record/trusted-sources
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  connectionScopeValue,
  TrustedSourceSchema,
  type NewTrustedSource,
  type TrustedSource,
} from '@dorkos/shared/permissions';
import { logger } from '../../../../lib/logger.js';
import type { MarkRecordSource } from './mark-source.js';

/** Each app's own web host; its subdomains are the same app. */
const APP_HOSTS: Readonly<Record<string, string>> = { 'linear.app': 'linear' };

/**
 * The app a web host belongs to, or `undefined` for any other host.
 *
 * @param host - The host, e.g. `linear.app`.
 */
function appOfHost(host: string): string | undefined {
  const name = host.toLowerCase();
  return Object.entries(APP_HOSTS).find(([own]) => name === own || name.endsWith(`.${own}`))?.[1];
}

/** Where the check reads the list and asks who made an agent. Set once at boot. */
export interface TrustedSourcesPort {
  /** The stored list, read fresh. */
  list: () => readonly unknown[];
  /**
   * Whether the owner made the agent at this home (the owner-made record, spec §7.3). `false`
   * when it can't be told.
   */
  ownerMadeAt: (agentPath: string) => boolean;
  /** The app a connection belongs to, lower-case, or `undefined` when it can't be told. */
  appOf: (connectionId: string) => string | undefined;
  /**
   * Whether any issue or comment write that showed no card is on record for an app, lower-case;
   * for `undefined`, an app that can't be told, whether any is on record at all. A throw counts as
   * yes.
   */
  unaskedWritesIn: (app: string | undefined) => boolean;
  /**
   * Whether the "Outside text" switch is Off for the agent right now (spec `fewer-asks` §7.1), with
   * §7.3 applied: an agent the owner did not make takes no global Off, only one a person set on its
   * own page. Phase 3 sets it; absent, nothing is Off. Read by the carried-hold check
   * (`source-blocks.ts`), where an Off agent's named reads pass as if trusted (§8.2).
   */
  outsideTextOff?: (agentPath: string) => boolean;
}

let port: TrustedSourcesPort | undefined;

/**
 * Set where the check reads from, or `undefined` to trust nothing. Called once at startup.
 *
 * @param next - The port.
 */
export function setTrustedSourcesPort(next: TrustedSourcesPort | undefined): void {
  port = next;
}

/**
 * Whether the owner made the agent at this home ({@link TrustedSourcesPort.ownerMadeAt}): `false`
 * before boot, for an agent nobody named, and when it cannot be read.
 *
 * @param agentPath - The agent's home, from its verified identity.
 */
export function ownerMadeAgentAt(agentPath: string | undefined): boolean {
  try {
    return agentPath !== undefined && port?.ownerMadeAt(agentPath) === true;
  } catch {
    return false;
  }
}

/** Who is reading. */
export interface TrustedSourceContext {
  /** The agent's home, from its verified identity. Absent: nothing is trusted. */
  agentPath?: string | undefined;
}

/** Lowercase, for the names a reader compares without case. */
function lower(value: string | undefined): string | undefined {
  return value?.toLowerCase();
}

/** A path's real form, or its plain resolved form when it can't be read. */
function realOrResolved(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

/** Whether `target` is `folder` or inside it. Both absolute. */
function isAtOrInside(target: string, folder: string): boolean {
  const relative = path.relative(folder, target);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
}

/** Whether a host entry's `owner` or `owner/name` covers the repo a read named. */
function pathCovers(entryPath: string, repo: string): boolean {
  const want = entryPath.toLowerCase().split('/');
  const have = repo.toLowerCase().split('/');
  return want.every((piece, i) => have[i] === piece);
}

/** Whether one entry covers one source. */
function covers(entry: TrustedSource, source: MarkRecordSource): boolean {
  switch (source.kind) {
    case 'connector': {
      if (entry.kind !== 'connection' || entry.connectionId !== source.connectionId) return false;
      if (entry.scope === undefined) return true;
      // A narrowed entry matches only the place the server proved this read came from.
      const want = connectionScopeValue(entry.scope.kind, entry.scope.value);
      return (
        want !== undefined &&
        source.scope !== undefined &&
        source.scope.kind === entry.scope.kind &&
        source.scope.value === want
      );
    }
    case 'shell-network':
    case 'web': {
      if (entry.kind !== 'host' || source.soleHost !== true || !source.host) return false;
      if (lower(source.host) !== entry.host) return false;
      if (entry.path === undefined) return true;
      const repo = source.kind === 'shell-network' ? source.repo : undefined;
      return (
        source.kind === 'shell-network' &&
        source.soleRepo === true &&
        repo !== undefined &&
        pathCovers(entry.path, repo)
      );
    }
    case 'mcp':
      // A name alone can't say which server ran: a project's own MCP config can define one by the
      // same name. The endpoint this turn's launch reported must be the one the entry was added with.
      return (
        entry.kind === 'mcp-server' &&
        source.server !== undefined &&
        entry.server === source.server &&
        source.endpoint !== undefined &&
        entry.endpoint !== undefined &&
        entry.endpoint === source.endpoint
      );
    case 'file-place':
      // A room's attachments are files anyone in the room put there: no folder entry covers them.
      return (
        entry.kind === 'local-path' &&
        source.place !== 'room-attachments' &&
        source.path !== undefined &&
        path.isAbsolute(source.path) &&
        isAtOrInside(source.path, realOrResolved(entry.path))
      );
    default:
      return false;
  }
}

/** Whether a source is part of an app agents wrote in without asking. Throws when it can't be read. */
function agentsWroteUnasked(source: MarkRecordSource, from: TrustedSourcesPort): boolean {
  if (source.kind === 'connector') return from.unaskedWritesIn(from.appOf(source.connectionId));
  if (source.kind !== 'web' && source.kind !== 'shell-network') return false;
  const app = source.host === undefined ? undefined : appOfHost(source.host);
  return app !== undefined && from.unaskedWritesIn(app);
}

/**
 * The ids of the entries whose reads mark again because agents wrote in that app without asking,
 * for the owner's own list. It decides nothing: {@link isTrustedSource} does. An app that can't be
 * told is left out, since nothing true could be said about it.
 *
 * @param entries - The entries to check.
 */
export function trustEndedIds(entries: readonly TrustedSource[]): string[] {
  return entries.flatMap((entry) => {
    try {
      const app =
        entry.kind === 'connection'
          ? port?.appOf(entry.connectionId)
          : entry.kind === 'host'
            ? appOfHost(entry.host)
            : undefined;
      return app !== undefined && port?.unaskedWritesIn(app) === true ? [entry.id] : [];
    } catch (err) {
      logger.debug('[trusted-sources] could not tell whether trust ended', { err: String(err) });
      return [];
    }
  });
}

/** The entry on the list, with `added` on it too, that covers a read: the one check. */
function coveringEntry(
  source: MarkRecordSource,
  context: TrustedSourceContext,
  added: readonly TrustedSource[]
): TrustedSource | undefined {
  try {
    if (!port || !context.agentPath) return undefined;
    // Ask the list first: an empty one, the usual case, needs no answer about the agent.
    const list = [...port.list(), ...added];
    if (list.length === 0) return undefined;
    if (!port.ownerMadeAt(context.agentPath)) return undefined;
    for (const raw of list) {
      // An entry that no longer fits its shape (a hand edit) is skipped, never guessed at.
      const entry = TrustedSourceSchema.safeParse(raw);
      if (entry.success && covers(entry.data, source)) {
        return agentsWroteUnasked(source, port) ? undefined : entry.data;
      }
    }
    return undefined;
  } catch (err) {
    logger.debug('[trusted-sources] could not check a source; it marks', { err: String(err) });
    return undefined;
  }
}

/**
 * The trusted source that covers a read, or `undefined` when none does. See the module note for
 * every case that answers `undefined`.
 *
 * @param source - What the read read.
 * @param context - Who read it.
 */
export function trustedSourceFor(
  source: MarkRecordSource,
  context: TrustedSourceContext
): TrustedSource | undefined {
  return coveringEntry(source, context, []);
}

/**
 * Whether a read would come from a trusted source with one more entry on the list, by the same
 * check as {@link trustedSourceFor}, who made the agent included. Reads only: the list stays as
 * it is.
 *
 * @param candidate - The entry, as an add would store it.
 * @param source - What the read read.
 * @param context - Who read it.
 */
export function wouldBeTrustedWith(
  candidate: NewTrustedSource,
  source: MarkRecordSource,
  context: TrustedSourceContext
): boolean {
  const added = { ...candidate, id: 'ts_candidate', addedAt: new Date(0).toISOString() };
  return coveringEntry(source, context, [added]) !== undefined;
}

/**
 * Whether the owner trusted any folder at or after a moment: for a card that names a folder read
 * and keeps no path to judge it by. Yes when the list can't be read.
 *
 * @param since - The moment, ISO 8601.
 */
export function folderTrustedSince(since: string): boolean {
  try {
    return (port?.list() ?? []).some((raw) => {
      const entry = TrustedSourceSchema.safeParse(raw);
      return (
        entry.success &&
        entry.data.kind === 'local-path' &&
        Date.parse(entry.data.addedAt) >= Date.parse(since)
      );
    });
  } catch {
    return true;
  }
}

/**
 * Whether any entry narrows this connection to a place inside it, read now: a connector read only
 * spends the extra reads that prove its place when one could match. Answers no when the list can't
 * be read.
 *
 * @param connectionId - The connection the server verified.
 */
export function connectionIsNarrowed(connectionId: string): boolean {
  try {
    return (port?.list() ?? []).some((raw) => {
      const entry = TrustedSourceSchema.safeParse(raw);
      return (
        entry.success &&
        entry.data.kind === 'connection' &&
        entry.data.connectionId === connectionId &&
        entry.data.scope !== undefined
      );
    });
  } catch {
    return false;
  }
}

/**
 * Whether the "Outside text" switch is Off for an agent now ({@link TrustedSourcesPort}). A port
 * that has no answer, or throws, answers no.
 *
 * @param agentPath - The agent's home, from its verified identity.
 */
export function outsideTextOffFor(agentPath: string | undefined): boolean {
  try {
    return agentPath !== undefined && port?.outsideTextOff?.(agentPath) === true;
  } catch {
    return false;
  }
}

/**
 * Whether a read came from a trusted source (spec `fewer-asks` §7.2): the one check every reader,
 * and the carried-hold check, uses.
 *
 * @param source - What the read read.
 * @param context - Who read it.
 * @internal The seam the carried-hold check (fewer-asks 5b, 5d) calls; tests use it today.
 */
export function isTrustedSource(source: MarkRecordSource, context: TrustedSourceContext): boolean {
  return trustedSourceFor(source, context) !== undefined;
}
