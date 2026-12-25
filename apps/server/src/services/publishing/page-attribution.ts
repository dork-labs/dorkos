/**
 * Who published a page, from which room, and what kind of page it is
 * (DOR-5777), as the owner's list shows them. All three come from the app's
 * own record of the page (`page-records.ts`), whose stamps the server took
 * from the turn that saved each version (`provenanceOf`), never from a tool's
 * input. DorkOS Publish knows none of them.
 *
 * The page's first saver is the earliest version the app recorded: version 1,
 * unless DorkOS Publish deleted it since. A page the app has no record of
 * answers `null` for all three: its kind is not guessed.
 *
 * The room is the one stamped on that version, a stamped "none" included; its
 * name is read now. A version saved before rooms were stamped has its room
 * worked out here, the same way a stamp is.
 *
 * @module services/publishing/page-attribution
 */
import type { PublishPage } from '@dork-labs/cloud-api';
import { parseDorkReference } from '@dorkos/shared/dork-ref';
import type { PageAttribution, PageRow } from '@dorkos/shared/publishing-schemas';

import { logError, logger } from '../../lib/logger.js';
import type { PageRecord, VersionProvenance } from './page-records.js';
import type { PublishingDeps } from './publishing-deps.js';
import { pageRowOf } from './page-view.js';

/** The name lookups attribution reads. */
export type AttributionDeps = Pick<PublishingDeps, 'agentNameOf' | 'pageRoomIdOf' | 'channelNamed'>;

/** No record: nothing is known. */
const UNKNOWN: PageAttribution = { publisher: null, room: null, kind: null };

/** The id inside a `dork:<kind>:<id>` reference, or `undefined` for another kind. */
function idOf(ref: string | null, kind: 'agent' | 'chat' | 'room'): string | undefined {
  if (!ref) return undefined;
  const parsed = parseDorkReference(ref, kind);
  return parsed.ok ? parsed.value.id : undefined;
}

/**
 * The room a version counts for: its stamp, or the same lookup for one saved without a stamp.
 * A lookup that fails only leaves the row without a room.
 */
function roomOf(deps: AttributionDeps, saved: VersionProvenance): PageAttribution['room'] {
  const chatId = idOf(saved.chat, 'chat');
  try {
    const roomId =
      saved.room === undefined ? chatId && deps.pageRoomIdOf(chatId) : idOf(saved.room, 'room');
    return (roomId && deps.channelNamed(roomId)) || null;
  } catch (error) {
    logger.warn('[publishing] could not read which room a page counts for', logError(error));
    return null;
  }
}

/**
 * A page's attribution from its record.
 *
 * @param deps - The agent and room name lookups.
 * @param record - The app's half of the page, when it has one.
 */
export function attributionOf(
  deps: AttributionDeps,
  record: PageRecord | undefined
): PageAttribution {
  if (!record) return UNKNOWN;
  const kind = record.source.kind === 'doc' ? 'doc' : 'site';
  const first = Object.entries(record.versions).sort(([a], [b]) => Number(a) - Number(b))[0]?.[1];
  if (!first) return { ...UNKNOWN, kind };
  // A person, or an agent no longer registered here, is no publisher the list can name.
  const agentId = idOf(first.savedBy, 'agent');
  const name = agentId ? deps.agentNameOf(agentId) : undefined;
  return {
    publisher: agentId && name ? { agentId, name } : null,
    room: roomOf(deps, first),
    kind,
  };
}

/** A lookup that asks once for each id. */
function once<T>(read: (id: string) => T): (id: string) => T {
  const known = new Map<string, T>();
  return (id) => {
    if (!known.has(id)) known.set(id, read(id));
    return known.get(id) as T;
  };
}

/**
 * The attribution for a list of pages from one read of the records, each
 * agent, chat and room looked up once.
 *
 * @param deps - The agent and room name lookups.
 * @param records - Every record, by page id.
 */
export function attributionLookup(
  deps: AttributionDeps,
  records: Readonly<Record<string, PageRecord>>
): (pageId: string) => PageAttribution {
  const cached: AttributionDeps = {
    agentNameOf: once(deps.agentNameOf),
    pageRoomIdOf: once(deps.pageRoomIdOf),
    channelNamed: once(deps.channelNamed),
  };
  return (pageId) => attributionOf(cached, records[pageId]);
}

/**
 * One page's row, its record read for the attribution. A record that cannot
 * be read only leaves the row unattributed: the page itself is what answers.
 *
 * @param deps - The records and the name lookups.
 * @param page - The page as DorkOS Publish answered it.
 */
export async function pageRowFor(
  deps: AttributionDeps & Pick<PublishingDeps, 'records'>,
  page: PublishPage
): Promise<PageRow> {
  const record = await deps.records.get(page.id).catch(() => undefined);
  return pageRowOf(page, attributionOf(deps, record));
}
