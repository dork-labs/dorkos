/**
 * The headerless block at the head of the sidebar, and the door row every
 * page-opening row is built from. Split out of `build-sections.ts`, which
 * composes every section.
 *
 * @module features/dashboard-sidebar/model/rules/top-section
 */
import type {
  SidebarCommandId,
  SidebarIconId,
  SidebarRowModel,
  SidebarSectionModel,
} from '../build-sidebar-model';
import type { SidebarState } from '../sidebar-state';
import { appRows, appsNotice, heldDot } from './app-rows';
import { rowKey } from './targets';

/**
 * A door: a row that opens a page rather than a conversation.
 *
 * Never dragged, never muted, never unread — the page it opens is where those
 * things live.
 *
 * @param commandId - What pressing it does.
 * @param icon - The glyph it draws.
 * @param primary - What it says.
 * @param reason - Its provenance.
 */
export function doorRow(
  commandId: SidebarCommandId,
  icon: SidebarIconId,
  primary: string,
  reason: string
): SidebarRowModel {
  const target = { kind: 'command', commandId } as const;
  return {
    key: rowKey(target),
    target,
    glyph: { kind: 'icon', icon },
    primary,
    reservesVerbLine: false,
    unread: { tier: 'none' },
    muted: false,
    draggable: false,
    reason,
  };
}

/**
 * The headerless block at the head of the list: a door to each page that
 * holds what the list deliberately does not.
 *
 * **A top item never shows before its page exists.** Threads holds every thread
 * you are in, the Directory every agent and person; each is here because its
 * page is. To-dos stands between them only while to-dos are switched on, and
 * Published pages only while its experiment is (DOR-5302).
 *
 * **Apps always stands, with its pins under it** (DOR-3970). The door never
 * disappears, not even when the list failed to load: then a quiet notice
 * replaces the pins, so a failed load never reads as "no apps".
 *
 * @param state - The sidebar's state: the To-dos, Apps and Published pages doors.
 */
export function topSection(
  state: Pick<SidebarState, 'todos' | 'apps' | 'publishedPages'>
): SidebarSectionModel {
  const { todos, apps } = state;
  const appsDoor = doorRow('open-apps', 'apps', 'Apps', 'top:apps');
  const rows = [
    doorRow('open-threads', 'threads', 'Threads', 'top:threads'),
    heldDot(apps) ? { ...appsDoor, heldDot: true as const } : appsDoor,
    ...appRows(apps),
  ];
  const notice = appsNotice(apps);
  if (todos !== null) {
    const door = doorRow('open-todos', 'todos', 'To-dos', 'top:todos');
    rows.push(todos.badge > 0 ? { ...door, count: todos.badge } : door);
  }
  if (state.publishedPages) {
    rows.push(doorRow('open-pages', 'pages', 'Published pages', 'top:pages'));
  }
  rows.push(doorRow('open-directory', 'directory', 'Directory', 'top:directory'));
  return {
    id: 'top',
    label: null,
    collapsible: false,
    collapsed: false,
    rows,
    ...(notice ? { appsNotice: notice } : {}),
    reason: 'section:top',
  };
}
