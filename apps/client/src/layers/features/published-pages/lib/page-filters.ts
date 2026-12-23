/**
 * What the Published pages list filters, sorts and groups by (DOR-5778, the
 * designer's `published-pages-list` spec §2-§3): who published a page, the room
 * it came from, who can open it and when it changed.
 *
 * @module features/published-pages/lib/page-filters
 */
import type { PageRow } from '@dorkos/shared/publishing-schemas';
import {
  createFilterSchema,
  createSortOptions,
  enumFilter,
  textFilter,
  type EnumFilterDefinition,
} from '@/layers/shared/lib';

/** The agent filter's value for a page with no publisher on record. */
export const UNKNOWN_PUBLISHER = 'unknown';

/** The room filter's value for a page published from a direct chat. */
export const DIRECT_CHAT = 'direct';

/** Who can open a page, one value per way in. "Only you" is a page with none. */
export const ACCESS = ['only-you', 'password', 'list', 'link'] as const;

/** One of {@link ACCESS}. */
export type Access = (typeof ACCESS)[number];

/** What each access value is called, in the filter and in the row. */
export const ACCESS_LABELS: Readonly<Record<Access, string>> = {
  'only-you': 'Only you',
  password: 'Password',
  list: 'On its list',
  link: 'Anyone with the link',
};

/** How long each Updated choice reaches back. */
const UPDATED_WINDOWS: Readonly<Record<string, number>> = {
  today: 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

/**
 * Every way in a page has, as {@link ACCESS} values. A page with none is "only-you".
 *
 * @param page - The page.
 */
export function accessOf(page: Pick<PageRow, 'waysIn'>): Access[] {
  const ways = (['password', 'list', 'link'] as const).filter((way) => page.waysIn[way]);
  return ways.length > 0 ? ways : ['only-you'];
}

/**
 * The way in a row names: the most open one, because that is who can reach it.
 *
 * @param page - The page.
 */
export function widestAccess(page: Pick<PageRow, 'waysIn'>): Access {
  const ways = accessOf(page);
  return ways.includes('link') ? 'link' : ways.includes('list') ? 'list' : ways[0]!;
}

/**
 * The agent filter's value for a page: its publisher's id, or {@link UNKNOWN_PUBLISHER}.
 *
 * @param page - The page.
 */
export function publisherKey(page: Pick<PageRow, 'publisher'>): string {
  return page.publisher?.agentId ?? UNKNOWN_PUBLISHER;
}

/**
 * The room filter's value for a page: its room's id, or {@link DIRECT_CHAT}.
 *
 * @param page - The page.
 */
export function roomKey(page: Pick<PageRow, 'room'>): string {
  return page.room?.roomId ?? DIRECT_CHAT;
}

/** The time a page sorts and groups by: when it changed, else when it was made. */
function changedAt(page: Pick<PageRow, 'lastChangedAt'>): number {
  const time = Date.parse(page.lastChangedAt);
  return Number.isNaN(time) ? 0 : time;
}

/**
 * The agents and rooms the pages came from, as filter options with their names,
 * the backfill gaps last.
 *
 * @param pages - Every page in view.
 */
export function pageOrigins(pages: readonly PageRow[]) {
  const agents = new Map<string, string>();
  const rooms = new Map<string, string>();
  for (const page of pages) {
    agents.set(publisherKey(page), page.publisher?.name ?? 'Unknown');
    rooms.set(roomKey(page), page.room?.name ?? 'Direct chat');
  }
  const ordered = (map: Map<string, string>, last: string) =>
    [...map.keys()].sort((a, b) =>
      a === last ? 1 : b === last ? -1 : map.get(a)!.localeCompare(map.get(b)!)
    );
  return {
    agents: ordered(agents, UNKNOWN_PUBLISHER),
    agentLabels: Object.fromEntries(agents),
    rooms: ordered(rooms, DIRECT_CHAT),
    roomLabels: Object.fromEntries(rooms),
  };
}

/**
 * The list's filters, with the agent and room options the pages hold.
 *
 * @param pages - Every page in view, for the agent and room options.
 */
export function pageFilterSchema(pages: readonly PageRow[]) {
  const origins = pageOrigins(pages);
  const access = enumFilter<PageRow>({
    field: widestAccess,
    options: [...ACCESS],
    multi: true,
    label: 'Who can open',
    labels: ACCESS_LABELS,
  });
  const updated = enumFilter<PageRow>({
    field: () => null,
    options: Object.keys(UPDATED_WINDOWS),
    label: 'Updated',
    labels: { today: 'Today', '7d': 'Past 7 days', '30d': 'Past 30 days' },
  });
  return createFilterSchema<PageRow>({
    search: textFilter({
      fields: [(p) => p.title, (p) => p.publisher?.name ?? '', (p) => p.room?.name ?? ''],
    }),
    agent: enumFilter({
      field: publisherKey,
      options: origins.agents,
      multi: true,
      dynamic: true,
      label: 'Agent',
      labels: origins.agentLabels,
    }),
    room: enumFilter({
      field: roomKey,
      options: origins.rooms,
      multi: true,
      dynamic: true,
      label: 'Room',
      labels: origins.roomLabels,
    }),
    // A page matches if any of its ways in is chosen, not only the widest.
    access: {
      ...access,
      match: (page, value) => {
        const chosen = value as string[];
        return chosen.length === 0 || accessOf(page).some((way) => chosen.includes(way));
      },
    } satisfies EnumFilterDefinition<PageRow>,
    // One choice, "Any time" being none.
    updated: {
      ...updated,
      match: (page, value) => {
        const window = UPDATED_WINDOWS[value as string];
        return window === undefined || Date.now() - changedAt(page) < window;
      },
    } satisfies EnumFilterDefinition<PageRow>,
  });
}

/**
 * The list's sorts. Each reads in its natural order ascending, so the default
 * direction is the one people expect: newest first for times, A–Z for titles.
 */
export const pageSortOptions = createSortOptions<PageRow>({
  updated: { label: 'Recently updated', accessor: (p) => -changedAt(p) },
  newest: { label: 'Newest', accessor: (p) => -(Date.parse(p.createdAt) || 0) },
  title: { label: 'Title A–Z', accessor: (p) => p.title.toLocaleLowerCase() },
});

/** The sort when the address names none. */
export const PAGE_DEFAULT_SORT = 'updated';

/** One group of rows under a heading, or `heading: null` for a flat list. */
export interface PageGroup {
  heading: string | null;
  pages: PageRow[];
}

/**
 * Sorted pages in Today / This week / Earlier groups, by the time the sort
 * reads. A title sort is one flat group.
 *
 * @param pages - The pages, already sorted.
 * @param sort - The sort in use.
 * @param now - The current time, for tests.
 */
export function groupPages(pages: PageRow[], sort: string, now = Date.now()): PageGroup[] {
  if (sort === 'title') return [{ heading: null, pages }];
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const weekAgo = midnight.getTime() - 6 * 24 * 60 * 60 * 1000;
  const groups: PageGroup[] = [
    { heading: 'Today', pages: [] },
    { heading: 'This week', pages: [] },
    { heading: 'Earlier', pages: [] },
  ];
  for (const page of pages) {
    const time = sort === 'newest' ? Date.parse(page.createdAt) || 0 : changedAt(page);
    const index = time >= midnight.getTime() ? 0 : time >= weekAgo ? 1 : 2;
    groups[index]!.pages.push(page);
  }
  return groups.filter((group) => group.pages.length > 0);
}

/** How each way in reads at the end of an empty-filter sentence. */
const ACCESS_PHRASES: Readonly<Record<Access, string>> = {
  'only-you': 'only you can open',
  password: 'shared by password',
  list: 'shared with a list',
  link: 'shared by link',
};

/**
 * The sentence under "No pages match": built from one agent and one way in
 * when that is all that is set, else a plain nudge.
 *
 * @param values - The active filter values.
 * @param agentLabels - Each agent value's name.
 */
export function noMatchText(
  values: {
    agent?: string[];
    access?: string[];
    room?: string[];
    updated?: string;
    search?: string;
  },
  agentLabels: Readonly<Record<string, string>>
): string {
  const agents = values.agent ?? [];
  const access = (values.access ?? []) as Access[];
  const other = (values.room?.length ?? 0) > 0 || !!values.updated || !!values.search;
  if (other || agents.length !== 1 || access.length > 1) return 'Try fewer filters.';
  const agent = agents[0]!;
  const name = agent === UNKNOWN_PUBLISHER ? null : (agentLabels[agent] ?? null);
  if (!name) return 'Try fewer filters.';
  const way = access[0];
  return way
    ? `${name} hasn’t published a page ${ACCESS_PHRASES[way]}.`
    : `${name} hasn’t published a page.`;
}
