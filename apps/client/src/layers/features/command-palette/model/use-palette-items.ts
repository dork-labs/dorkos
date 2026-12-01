import { useMemo } from 'react';
import { useMeshAgentPaths } from '@/layers/entities/mesh';
import { useCommands } from '@/layers/entities/command';
import { useSessions, selectAgentSessions } from '@/layers/entities/session';
import { useMenuExtensionPages, useSlotContributions } from '@/layers/shared/model';
import { extensionPageHref, SETTINGS_TAB_DIRECTORY, settingsTabsFor } from '@/layers/shared/lib';
import { useIsHub } from '@/layers/entities/config';
import { useAppCatalogSnapshot, type AppTarget } from '@/layers/entities/extension';
import { useExtensionNames } from '@/layers/shared/lib/extension-names';
// Deep, because the day boundary is off the `shared/lib` barrel on purpose —
// see that barrel's note beside it.
import { overnightBoundary } from '@/layers/shared/lib/overnight-boundary';
import { hasUnread, roomDisplayTitle, type RoomSummary } from '@/layers/entities/room';
import { interactionKey } from '@/layers/entities/interactions';
import { roomIdsByOriginLabel, scopesOfSession } from './palette-scope';
import { usePaletteRooms, type PaletteRooms } from './use-palette-rooms';
import { usePaletteCommandCenter, type PaletteContinueRow } from './use-palette-command-center';
import { paletteRoomKeywords } from './palette-rooms';
import { PALETTE_NEW_ACTION_IDS, settingsTabForAction } from './palette-contributions';
import { useRemoteAccessPaletteItems } from './palette-remote-access';
import { paletteSessionKeywords, type PaletteSessionItem } from './palette-sessions';
import type { PaletteRecentEntry } from './palette-recent';
import type { SearchableItem } from './use-palette-search';
import type { AgentPathEntry } from '@dorkos/shared/mesh-schemas';
import { useExtensionSetPaletteItems } from '@/layers/entities/extension';

/** Quick actions that look through this computer's folders, which a hub has none of. */
const HUB_HIDDEN_ACTIONS: ReadonlySet<string> = new Set(['discover', 'browse']);

export interface FeatureItem {
  id: string;
  label: string;
  /** Lucide icon name */
  icon: string;
  shortcut?: string;
  /** Action identifier for the parent to dispatch */
  action: string;
  /** Extra search terms beyond `label` — see `CommandPaletteContribution.keywords`. */
  keywords?: string[];
  /**
   * The name of the app that added this command, from DorkOS's record of it,
   * drawn after the label. Absent on DorkOS's own commands.
   */
  appName?: string;
}

export interface QuickActionItem {
  id: string;
  label: string;
  icon: string;
  action: string;
  /** Extra search terms beyond `label` — see `CommandPaletteContribution.keywords`. */
  keywords?: string[];
}

/**
 * One app, as the palette's Apps rows list it (DOR-3970, spec §5): every app,
 * held and broken ones included, so ⌘K finds them all.
 */
export interface PaletteAddOnPage {
  /** A stable row id, `app:<extensionId>`. */
  id: string;
  /** The app's name. */
  label: string;
  /** Where choosing it goes when it is running, e.g. `/x/flow`. */
  href: string;
  /** The page's icon as the extension gave it; drawn through `ContributedIcon`. */
  icon?: unknown;
  /**
   * The app, for what choosing it does: a held app opens its approval card
   * and a broken one tries again, the same as its tile. ⌘K never approves.
   */
  app: AppTarget;
  /** The app's count of things waiting, or 0. */
  count: number;
}

export interface CommandItemData {
  name: string;
  description?: string;
}

export interface PaletteItems {
  allAgents: AgentPathEntry[];
  /**
   * The cockpit's own creation actions, for the zero-query "New" group. A
   * subset of the registered quick actions, in {@link PALETTE_NEW_ACTION_IDS}'
   * order.
   *
   * The only list of actions this hook hands out. Features, quick actions and
   * slash commands used to come back as three lists of their own, for a palette
   * that drew three groups from them; a typed query is one ranked list now, so
   * they reach the screen through {@link PaletteItems.searchableItems} and
   * nowhere else.
   */
  newActions: QuickActionItem[];
  /** Channels, direct messages and what is unread among them (spec `rooms` §13.2). */
  rooms: PaletteRooms;
  /** Every conversation in the search window — the corpus, automated runs included. */
  sessions: PaletteSessionItem[];
  /** Live conversations, for the zero-query Continue group. */
  continueRows: PaletteContinueRow[];
  /** The last things this person was in, for the zero-query Recent group. */
  recent: PaletteRecentEntry[];
  /** Flat list of all palette items for Fuse.js search */
  searchableItems: SearchableItem[];
  isLoading: boolean;
}

/**
 * The ranking fields of a row nothing keeps a history for.
 *
 * Actions and slash commands are not places you have been: nothing records
 * opening one, they have no last activity, nothing waits inside them, none of
 * them is archived, and none of them lives inside an agent or a channel. So
 * they rank on relevance alone.
 *
 * **Say the cost out loud: this is a structural handicap, not a neutral
 * default.** Every boost is multiplicative on top of relevance, so a row with no
 * history can never score above `relevance / 2` while a hot unread room reaches
 * `relevance × 1` — an action whose name you typed in full can lose to a room
 * that only nearly matched. That is a deliberate trade and it is defensible for
 * a **recall** front door: the room is where work is actually happening, and
 * §15's whole premise is that ⌘K is for finding your way back to things, not for
 * launching. It is worth revisiting the day the palette becomes somebody's main
 * way of running actions.
 *
 * **The cheap escape was considered and rejected**, so nobody has to re-derive
 * it: recording action opens in the same key space would ALSO put them in front
 * of the sidebar's "While you were away…" digest, which dissolves on the newest
 * record of any kind — toggling the theme from ⌘K would put away a summary of
 * the night's work. The reasoning lives beside the store's own
 * {@link InteractionKind}, which is where the next person will look.
 */
const UNTRACKED = {
  usageKey: null,
  lastActivityAt: null,
  waiting: false,
  demoted: false,
  scopes: [],
} as const;

/**
 * What ranking needs to know about a room.
 *
 * Both facts come from the room itself rather than from the palette's own
 * lists, so a channel and a direct message answer them the same way. `hasUnread`
 * decides `waiting` rather than `unreadCount`, because `null` means "you are not
 * in this room" and is not zero — see its own doc.
 *
 * @param room - The room being turned into a searchable row.
 */
function roomRanking(room: RoomSummary) {
  return {
    usageKey: interactionKey('room', room.id),
    lastActivityAt: room.lastActivityAt,
    waiting: hasUnread(room),
    demoted: room.archived,
    // A room is a thing you scope BY, never a thing inside a scope — so
    // picking `#shipping` does not leave `#shipping` itself in the list.
    scopes: [],
  };
}

/** No rows, one shared value so a memo that reads it stays put. */
const NO_ROWS: ReturnType<typeof useRemoteAccessPaletteItems> = [];

/**
 * Assemble all content groups for the command palette.
 *
 * Combines mesh agent paths, conversations, rooms, slash commands, and
 * registry-sourced feature/action contributions into a single object consumed
 * by CommandPaletteDialog.
 *
 * @param activeCwd - Current working directory to identify the active agent and pin it first
 * @param now - The instant to reason about time from, epoch ms — the caller's
 *   clock, never this module's. Only the day boundary is derived from it, and
 *   that changes once a day, so a corpus built here survives the minute ticks
 *   the ranker needs.
 */
export function usePaletteItems(activeCwd: string | null, now: number): PaletteItems {
  const { data: agentPathsData, isLoading: agentsLoading } = useMeshAgentPaths();
  const rooms = usePaletteRooms();
  const { sessions: cwdSessions } = useSessions();

  /**
   * The conversation the active directory is on — newest first, by the
   * canonical membership rule (DOR-203). The slash commands below are that
   * RUNTIME's, so the palette has to name it.
   */
  const activeSession = useMemo(() => {
    if (!cwdSessions || !activeCwd) return null;
    return selectAgentSessions(cwdSessions, activeCwd)[0] ?? null;
  }, [cwdSessions, activeCwd]);

  // Which runtime's commands, said out loud. Asking with no context at all left
  // the server to cold-discover the DEFAULT runtime, so a Codex conversation on
  // screen was offered claude-code's list (DOR-1051). Same three arguments the
  // chat composer's own slash palette passes, for the same reason.
  const { data: commandsData } = useCommands(activeCwd, activeSession?.id, activeSession?.runtime);

  const allPaletteItems = useSlotContributions('command-palette.items');

  // Apps, one row each (DOR-3970). Searched, never drawn before a query:
  // the empty palette is Continue, Recent and New and nothing else, and every
  // action lives one keystroke away (PaletteCommandCenter).
  const menuPages = useMenuExtensionPages();
  const apps = useAppCatalogSnapshot();
  const addOnPages = useMemo<PaletteAddOnPage[]>(() => {
    const iconOf = new Map(menuPages.map((page) => [page.id, page.icon]));
    return apps
      .filter((app) => app.state !== 'off')
      .map((app) => ({
        id: `app:${app.id}`,
        label: app.name,
        href: extensionPageHref(app.id, app.path),
        icon: app.pageId === null ? undefined : iconOf.get(app.pageId),
        app: { id: app.id, path: app.path, state: app.state },
        count: app.count,
      }));
  }, [apps, menuPages]);

  // On a hub, no row leads to a Settings tab that is not there.
  const isHub = useIsHub();
  // An app's command carries the app's name, looked up by the id DorkOS stamped
  // on it (DOR-4282), from the names the loader keeps. Until a name is known
  // the row shows none, never the raw id.
  const appNames = useExtensionNames();
  const features = useMemo<FeatureItem[]>(() => {
    const shown = new Set<string>(settingsTabsFor(isHub).map((tab) => tab.id));
    const hidden = new Set<string>(
      SETTINGS_TAB_DIRECTORY.map((tab) => tab.id).filter((id) => !shown.has(id))
    );
    return allPaletteItems
      .filter((item) => {
        if (item.category !== 'feature') return false;
        const tab = settingsTabForAction(item.action);
        return tab === null || !hidden.has(tab);
      })
      .map((item) => {
        const id = item.extensionId;
        const appName = id && Object.hasOwn(appNames, id) ? appNames[id].trim() : '';
        return appName ? { ...item, appName } : item;
      });
  }, [allPaletteItems, isHub, appNames]);

  // Remote access contributes rows that only make sense while it is in a
  // particular state, so they are derived per render rather than registered
  // once at startup — see `palette-remote-access.ts`.
  // A hub has no remote access of its own to turn on or off.
  const remoteAccessRows = useRemoteAccessPaletteItems();
  const remoteAccessActions = isHub ? NO_ROWS : remoteAccessRows;
  // "Review {plugin} extensions" opens the Allow all card (DOR-3583).
  const extensionSetRows = useExtensionSetPaletteItems();

  const quickActions = useMemo(
    () => [
      ...allPaletteItems.filter(
        (item) => item.category === 'quick-action' && !(isHub && HUB_HIDDEN_ACTIONS.has(item.id))
      ),
      ...remoteAccessActions,
      ...extensionSetRows,
    ],
    [allPaletteItems, remoteAccessActions, extensionSetRows, isHub]
  );

  const newActions = useMemo(
    () =>
      PALETTE_NEW_ACTION_IDS.flatMap((id) => {
        const action = quickActions.find((item) => item.id === id);
        return action ? [action] : [];
      }),
    [quickActions]
  );

  const allAgents = useMemo(() => agentPathsData?.agents ?? [], [agentPathsData]);

  const unreadRoomIds = useMemo(() => new Set(rooms.unread.map((room) => room.id)), [rooms.unread]);

  // One list for the mix, because Recent is about places you have been and a
  // channel and a DM are both places. The `#`/`@` split lives in the search
  // prefixes, which address them differently on purpose.
  const allRooms = useMemo(() => [...rooms.channels, ...rooms.dms], [rooms.channels, rooms.dms]);

  // When "today" last began, so a conversation older than it can say so. One
  // number for the whole corpus, and it holds still for a day — see the
  // parameter's own doc for why that matters more than it looks.
  const archivedBefore = useMemo(() => overnightBoundary(now), [now]);

  const { sessions, continueRows, recent, agentActivity } = usePaletteCommandCenter(
    allAgents,
    allRooms,
    unreadRoomIds,
    archivedBefore
  );

  // Every room this cockpit can see, keyed by the label the server stamps on a
  // conversation that room started. Built once here rather than per session,
  // because the corpus below turns it inside out for every row.
  const roomIdByOriginLabel = useMemo(() => roomIdsByOriginLabel(allRooms), [allRooms]);

  const commands: CommandItemData[] = useMemo(() => {
    if (!commandsData) return [];
    return commandsData.commands
      .filter((cmd) => !cmd.packageCommandReference)
      .map((cmd) => ({
        name: cmd.fullCommand,
        description: cmd.description,
      }));
  }, [commandsData]);

  const searchableItems: SearchableItem[] = useMemo(() => {
    const items: SearchableItem[] = [];

    for (const agent of allAgents) {
      items.push({
        id: agent.id,
        name: agent.name,
        type: 'agent',
        keywords: [agent.projectPath, agent.id],
        // Keyed by the DIRECTORY, not the mesh id: that is what the interaction
        // store records when a person opens an agent anywhere in the cockpit,
        // and a key nothing writes ranks every agent as never used.
        usageKey: interactionKey('agent', agent.projectPath),
        lastActivityAt: agentActivity[agent.projectPath] ?? null,
        waiting: false,
        demoted: false,
        // An agent is a thing you scope BY, not a thing inside a scope.
        scopes: [],
        data: agent,
      });
    }

    // Conversations, searched by what they are CALLED. The name is the title
    // and nothing else — an agent's name and a directory ride in the keywords,
    // and a message body rides nowhere: ⌘K finds things, not words (§15).
    for (const session of sessions) {
      items.push({
        id: session.id,
        name: session.title,
        type: 'session',
        keywords: paletteSessionKeywords(session),
        usageKey: interactionKey('session', session.id),
        lastActivityAt: session.lastActivityAt,
        waiting: false,
        // Not even when it is archived, and that is the deliberate difference
        // from a room. `demoted` is a hard partition below EVERY live row of
        // every kind; applied to conversations it would put yesterday's work
        // under today's slash commands. An archived conversation is labelled
        // and left in the ranking, where recency already seats it below an
        // equally-relevant live one (`PaletteSessionItem.archived`).
        demoted: false,
        // The only rows a scope chip admits: a conversation is what lives
        // inside an agent and inside the channel that started it.
        scopes: scopesOfSession(session, roomIdByOriginLabel),
        data: session,
      });
    }

    for (const f of features) {
      items.push({
        id: f.id,
        name: f.label,
        type: 'feature',
        keywords: f.keywords,
        ...UNTRACKED,
        data: f,
      });
    }

    for (const cmd of commands) {
      items.push({
        id: `cmd-${cmd.name}`,
        name: cmd.name,
        type: 'command',
        keywords: cmd.description ? [cmd.description] : undefined,
        ...UNTRACKED,
        data: cmd,
      });
    }

    for (const qa of quickActions) {
      items.push({
        id: qa.id,
        name: qa.label,
        type: 'quick-action',
        keywords: qa.keywords,
        ...UNTRACKED,
        data: qa,
      });
    }

    // Rooms enter the flat list as two types, because the two prefixes address
    // them differently — `#` a channel by its name, `@` a DM by who is in it.
    for (const room of rooms.channels) {
      items.push({
        id: room.id,
        name: roomDisplayTitle(room),
        type: 'room',
        keywords: paletteRoomKeywords(room),
        ...roomRanking(room),
        data: room,
      });
    }

    for (const room of rooms.dms) {
      items.push({
        id: room.id,
        name: room.title,
        type: 'dm',
        keywords: paletteRoomKeywords(room),
        ...roomRanking(room),
        data: room,
      });
    }

    for (const page of addOnPages) {
      items.push({
        id: page.id,
        name: page.label,
        type: 'page',
        keywords: ['app', 'add-on', 'extension'],
        ...UNTRACKED,
        data: page,
      });
    }

    return items;
  }, [
    allAgents,
    agentActivity,
    sessions,
    commands,
    features,
    quickActions,
    rooms.channels,
    rooms.dms,
    roomIdByOriginLabel,
    addOnPages,
  ]);

  return {
    allAgents,
    newActions,
    rooms,
    sessions,
    continueRows,
    recent,
    searchableItems,
    isLoading: agentsLoading,
  };
}
