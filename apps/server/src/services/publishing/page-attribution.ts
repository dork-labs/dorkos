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
 * worked out here, from when it was saved, and then kept as its stamp.
 *
 * @module services/publishing/page-attribution
 */
import type { PublishPage } from '@dork-labs/cloud-api';
import { dorkReferenceOrNull, parseDorkReference } from '@dorkos/shared/dork-ref';
import type { PageAttribution, PageRow } from '@dorkos/shared/publishing-schemas';

import { logError, logger } from '../../lib/logger.js';
import type { FoundRoom, PageRecord, VersionProvenance } from './page-records.js';
import type { PublishingDeps } from './publishing-deps.js';
import { pageRowOf } from './page-view.js';

/** What attribution reads, and where it keeps a room it worked out. */
export type AttributionDeps = Pick<
  PublishingDeps,
  'agentNameOf' | 'pageRoomIdOf' | 'channelNamed'
> & { readonly records: Pick<PublishingDeps['records'], 'keepRooms'> };

/** No record: nothing is known. */
const UNKNOWN: PageAttribution = { publisher: null, room: null, kind: null };

/** The id inside a `dork:<kind>:<id>` reference, or `undefined` for another kind. */
function idOf(ref: string | null | undefined, kind: 'agent' | 'chat' | 'room'): string | undefined {
  if (!ref) return undefined;
  const parsed = parseDorkReference(ref, kind);
  return parsed.ok ? parsed.value.id : undefined;
}

/** What a lookup answers, or `undefined`, logged, when it fails: the row then names no room. */
function orNone<T>(read: () => T | undefined): T | undefined {
  try {
    return read();
  } catch (error) {
    logger.warn('[publishing] could not read which room a page counts for', logError(error));
    return undefined;
  }
}

/** The earliest version the app recorded, with its number. */
function firstOf(record: PageRecord | undefined): [string, VersionProvenance] | undefined {
  return Object.entries(record?.versions ?? {}).sort(([a], [b]) => Number(a) - Number(b))[0];
}

/** The `dork:room:` reference of a version saved without a stamp, or `undefined` for none. */
function foundRoomOf(deps: AttributionDeps, saved: VersionProvenance): string | undefined {
  const chatId = idOf(saved.chat, 'chat');
  const roomId = chatId && orNone(() => deps.pageRoomIdOf(chatId, saved.at));
  return (roomId && dorkReferenceOrNull('room', roomId)) || undefined;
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
 * The attribution of some pages, from their records, each agent and room
 * looked up once. A room worked out for a version without a stamp is kept as
 * its stamp, all of them in one write, so it is found once per page and a seat
 * that moves later cannot take it away. Rooms that will not save still show.
 *
 * @param deps - The lookups, and the records to keep a found room in.
 * @param records - The pages' records, by page id; `undefined` for none.
 */
export async function attributionsOf(
  deps: AttributionDeps,
  records: Readonly<Record<string, PageRecord | undefined>>
): Promise<(pageId: string) => PageAttribution> {
  const found: Record<string, FoundRoom> = {};
  for (const [pageId, record] of Object.entries(records)) {
    const [version, saved] = firstOf(record) ?? [];
    if (!version || !saved || saved.room !== undefined) continue;
    const room = foundRoomOf(deps, saved);
    if (room) found[pageId] = { version, chat: saved.chat, room };
  }
  if (Object.keys(found).length > 0) {
    await deps.records.keepRooms(found).catch((error: unknown) => {
      logger.warn('[publishing] could not keep the room a page counts for', logError(error));
    });
  }

  const agentNameOf = once(deps.agentNameOf);
  const channelNamed = once((roomId) => orNone(() => deps.channelNamed(roomId)));
  return (pageId) => {
    const record = records[pageId];
    if (!record) return UNKNOWN;
    const kind = record.source.kind === 'doc' ? 'doc' : 'site';
    const saved = firstOf(record)?.[1];
    if (!saved) return { ...UNKNOWN, kind };
    // A person, or an agent no longer registered here, is no publisher the list can name.
    const agentId = idOf(saved.savedBy, 'agent');
    const name = agentId ? agentNameOf(agentId) : undefined;
    const roomId = idOf(saved.room === undefined ? found[pageId]?.room : saved.room, 'room');
    return {
      publisher: agentId && name ? { agentId, name } : null,
      room: (roomId && channelNamed(roomId)) || null,
      kind,
    };
  };
}

/**
 * One page's row, from its record.
 *
 * @param deps - The records and the name lookups.
 * @param page - The page as DorkOS Publish answered it.
 * @param record - The app's half of the page, when it has one.
 */
export async function pageRowWith(
  deps: AttributionDeps,
  page: PublishPage,
  record: PageRecord | undefined
): Promise<PageRow> {
  return pageRowOf(page, (await attributionsOf(deps, { [page.id]: record }))(page.id));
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
  return pageRowWith(deps, page, await deps.records.get(page.id).catch(() => undefined));
}
