/**
 * What the permissions list shows, worked out from the server's answer: which
 * group an area sits in, which actions are exceptions to it, what order its
 * actions come in, and what a search or "Show changes" leaves on the page. Pure,
 * so Everyone's list and one agent's list cannot sort or count two ways.
 *
 * @module features/permissions/lib/permission-list-view
 */
import {
  SKIP_WAIT_ID,
  type AppRows,
  type PermissionActionEntry,
  type PermissionAreaEntry,
  type PermissionState,
  type PermissionsResponse,
} from '@dorkos/shared/permissions';
import { STATE_LABEL } from './permission-copy';

/** An area as the list needs it, at either layer. */
export type ListedArea = Pick<
  PermissionAreaEntry,
  'id' | 'label' | 'description' | 'floor' | 'resolved'
> & {
  readonly actions: readonly PermissionActionEntry[];
};

/** The areas and actions with a setting of their own at the layer being shown. */
export interface OwnSettings {
  readonly areas: ReadonlySet<string>;
  readonly actions: ReadonlySet<string>;
}

/** What is narrowing the list right now. */
export interface ListFilter {
  /** The search text, as typed. */
  query: string;
  /** Show only what has a setting of its own. */
  onlyChanges: boolean;
}

/** An area with more actions than this folds its reads. */
const FOLD_READS_OVER = 12;

/** "Everyday work", in display order. Every other area goes in "Setup and tools". */
const EVERYDAY_AREAS: readonly string[] = [
  'rooms',
  'tasks',
  'todos',
  'messages',
  'own_chat',
  'pages',
];

/**
 * Split the server's areas into the two groups. An area this build has no group
 * for lands in setup, so a new one always shows.
 *
 * @param areas - Every area, in the server's order.
 */
export function groupAreas<T extends { id: string }>(
  areas: readonly T[]
): { everyday: T[]; setup: T[] } {
  return {
    everyday: EVERYDAY_AREAS.flatMap((id) => areas.filter((area) => area.id === id)),
    setup: areas.filter((area) => !EVERYDAY_AREAS.includes(area.id)),
  };
}

/**
 * The areas and actions a layer's stored settings name.
 *
 * @param stored - The default layer's changes, or one agent's overrides.
 */
export function ownSettings(stored: {
  areas?: Record<string, unknown>;
  actions?: Record<string, unknown>;
}): OwnSettings {
  return {
    areas: new Set(Object.keys(stored.areas ?? {})),
    actions: new Set(Object.keys(stored.actions ?? {})),
  };
}

/**
 * Whether an action is a read that Ask never stops, so its switch offers Block and Allow.
 *
 * @param action - The action.
 */
export function neverAsks(action: PermissionActionEntry): boolean {
  return action.tier === 'observe' && !action.alwaysAsks && !action.readMayAsk;
}

/**
 * The state an action's row shows: what will happen. Under Ask a read runs, so it says Allowed.
 *
 * @param action - The action, resolved at one layer.
 */
export function shownState(action: PermissionActionEntry): PermissionState {
  const { state } = action.resolved;
  return state === 'ask' && neverAsks(action) ? 'allowed' : state;
}

/**
 * The actions that end up in a different state from their area, whoever or
 * whatever decided it. Under Ask, a read that is Allowed is no exception: Ask
 * never stops a read.
 *
 * @param area - The area and its actions, resolved at one layer.
 */
export function exceptionsIn(area: {
  resolved: ListedArea['resolved'];
  actions: readonly PermissionActionEntry[];
}): PermissionActionEntry[] {
  const { state } = area.resolved;
  return area.actions.filter(
    (action) =>
      shownState(action) !== state &&
      !(state === 'ask' && neverAsks(action) && shownState(action) === 'allowed')
  );
}

/**
 * The quiet line under a closed area: the one exception by name, or how many,
 * then any action set by hand that is no exception, like an agent's own Allowed
 * where the area is Allowed too. `null` when every action just follows the area.
 *
 * @param area - The area and its actions, resolved at one layer.
 * @param own - What has a setting of its own at that layer.
 * @param layer - Whose settings those are.
 */
export function quietLine(
  area: ListedArea,
  own: OwnSettings,
  layer: 'default' | 'agent'
): string | null {
  const exceptions = exceptionsIn(area);
  const [first] = exceptions;
  const unsaid = area.actions.filter(
    (action) => own.actions.has(action.id) && !exceptions.includes(action)
  ).length;
  const parts: string[] = [];
  if (first) {
    parts.push(
      exceptions.length === 1
        ? `Except ${first.title}: ${STATE_LABEL[shownState(first)]}`
        : `Except ${exceptions.length} actions`
    );
  }
  if (unsaid > 0) {
    const noun = first ? 'more' : unsaid === 1 ? 'action' : 'actions';
    parts.push(`${unsaid} ${noun} ${layer === 'agent' ? 'set for this agent' : 'changed'}`);
  }
  return parts.join(' · ') || null;
}

/**
 * Whether an area set to Ask holds a read that still runs, so the open row can
 * say that reads don't ask.
 *
 * @param area - The area and its actions, resolved at one layer.
 */
export function readsRunUnderAsk(area: ListedArea): boolean {
  return (
    area.resolved.state === 'ask' &&
    !area.actions.some((action) => action.readMayAsk) &&
    area.actions.some((action) => neverAsks(action) && action.resolved.state !== 'blocked')
  );
}

/** Where an action sits in its area: changed, then different, then the rest, then reads. */
type ActionRank = 0 | 1 | 2 | 3;

/**
 * Every action's place in an open area. Taken once, when the area opens, so a
 * row never jumps away from the person changing it.
 *
 * @param area - The area and its actions, resolved at one layer.
 * @param own - What has a setting of its own at that layer.
 */
export function rankActions(area: ListedArea, own: OwnSettings): ReadonlyMap<string, ActionRank> {
  const different = new Set(exceptionsIn(area).map((action) => action.id));
  return new Map(
    area.actions.map((action) => {
      if (own.actions.has(action.id)) return [action.id, 0];
      if (different.has(action.id)) return [action.id, 1];
      return [action.id, action.tier === 'observe' ? 3 : 2];
    })
  );
}

/**
 * Put actions in order, and say which reads a long area folds away. A read with
 * a setting of its own never folds, even one changed since the area opened.
 *
 * @param actions - The actions to show.
 * @param ranks - Their places, from {@link rankActions}.
 * @param own - What has a setting of its own at this layer.
 * @param canFold - Off while something narrows the list, so a match is never hidden.
 */
export function layOutActions(
  actions: readonly PermissionActionEntry[],
  ranks: ReadonlyMap<string, ActionRank>,
  own: OwnSettings,
  canFold: boolean
): { ordered: PermissionActionEntry[]; foldable: ReadonlySet<string> } {
  // An action that arrived while the area was open goes with the ordinary ones.
  const rank = (action: PermissionActionEntry) => ranks.get(action.id) ?? 2;
  const ordered = [...actions].sort((a, b) => rank(a) - rank(b));
  const folds = canFold && actions.length > FOLD_READS_OVER;
  const foldable = folds
    ? ordered.filter((action) => rank(action) === 3 && !own.actions.has(action.id))
    : [];
  return { ordered, foldable: new Set(foldable.map((action) => action.id)) };
}

/**
 * Whether every word of the search is in the text, in any order.
 *
 * @param text - What is being searched.
 * @param query - The search text, as typed.
 */
export function matchesQuery(text: string, query: string): boolean {
  const haystack = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}

/**
 * What a search leaves of one area's actions, or `null` for no match. The words
 * are looked for across the area's name and description and the action together,
 * so "rooms archive" finds one action. The area's name keeps all of it; so does
 * its description, when no action is named by the same words.
 */
function searchArea(
  area: ListedArea,
  actions: readonly PermissionActionEntry[],
  query: string
): readonly PermissionActionEntry[] | null {
  if (matchesQuery(area.label, query)) return actions;
  const areaText = `${area.label} ${area.description}`;
  const actionText = (action: PermissionActionEntry) =>
    `${action.title} ${action.source?.name ?? ''}`;
  const named = actions.filter((action) => matchesQuery(actionText(action), query));
  if (matchesQuery(areaText, query)) return named.length > 0 ? named : actions;
  const together = actions.filter((action) =>
    matchesQuery(`${areaText} ${actionText(action)}`, query)
  );
  return together.length > 0 ? together : null;
}

/**
 * The actions of one area that stay on the page, or `null` when the area itself
 * goes.
 *
 * @param area - The area and its actions.
 * @param own - What has a setting of its own at this layer.
 * @param filter - What is narrowing the list.
 */
export function visibleActions(
  area: ListedArea,
  own: OwnSettings,
  filter: ListFilter
): readonly PermissionActionEntry[] | null {
  let { actions } = area;
  if (filter.onlyChanges) {
    actions = actions.filter((action) => own.actions.has(action.id));
    if (actions.length === 0 && !own.areas.has(area.id)) return null;
  }
  return filter.query.trim() ? searchArea(area, actions, filter.query) : actions;
}

/**
 * How many of the preset's changes the Files & commands row stands for: the stop
 * everyone has, and each program set apart from the preset.
 *
 * @param files - The default layer's Files & commands.
 */
export function filesChangeCount(files: PermissionsResponse['filesAndCommands']): number {
  return (
    (files.stop === files.presetStop ? 0 : 1) +
    files.runtimes.filter((entry) => entry.stop !== files.presetStop).length
  );
}

/**
 * How many of the counted changes the connected-app rows show.
 *
 * @param apps - The server's answer, or `undefined` from a server without these rows.
 * @param own - What everyone's settings name.
 */
function appChangesListed(apps: AppRows | undefined, own: OwnSettings): number {
  if (!apps) return 0;
  const listed = [apps.every, ...apps.accounts.map((account) => account.rows)].flat();
  const ids = new Set([...listed.map((row) => row.id), SKIP_WAIT_ID]);
  return [...own.actions].filter((id) => ids.has(id)).length;
}

/**
 * How many counted changes have no row to show them, like one for a tool whose
 * extension is off. The count beside the preset includes them, so the list says so.
 *
 * @param overview - The default layer.
 */
export function changesWithoutRow(overview: PermissionsResponse): number {
  const own = ownSettings(overview.defaults);
  const areas = overview.areas.filter((area) => area.kind === 'state');
  const listed =
    areas.filter((area) => own.areas.has(area.id)).length +
    areas.flatMap((area) => area.actions).filter((action) => own.actions.has(action.id)).length +
    filesChangeCount(overview.filesAndCommands) +
    appChangesListed(overview.apps, own);
  return Math.max(0, overview.changeCount - listed);
}
