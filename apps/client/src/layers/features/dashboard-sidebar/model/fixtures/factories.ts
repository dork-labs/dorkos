/**
 * The small builders the four journey fixtures are assembled from.
 *
 * @module features/dashboard-sidebar/model/fixtures/factories
 */
import { agentAuthorRef, type RoomSummary } from '@dorkos/shared/room-schemas';
import type { Session } from '@dorkos/shared/types';
import type {
  AgentRosterEntry,
  SidebarApps,
  SidebarModelPrefs,
  SidebarPinnedApp,
  SidebarState,
} from '../sidebar-state';

/**
 * The instant every fixture reasons from: 09:15 on 9 August 2026, **local**.
 *
 * Local rather than a fixed epoch so a timestamp in a fixture reads the same
 * on every machine that runs it.
 */
export const FIXTURE_NOW = new Date(2026, 7, 9, 9, 15, 0, 0).getTime();

/** One hour, in milliseconds. Fixture timestamps are all offsets from now. */
export const HOUR = 60 * 60 * 1000;

/** One minute, in milliseconds. */
export const MINUTE = 60 * 1000;

/**
 * An ISO-8601 timestamp `hours` before {@link FIXTURE_NOW}.
 *
 * @param hours - How long ago, in hours. Fractions are fine.
 */
export function hoursAgo(hours: number): string {
  return new Date(FIXTURE_NOW - hours * HOUR).toISOString();
}

/**
 * A session, with everything a fixture does not care about filled in.
 *
 * @param overrides - What this particular session is.
 */
export function session(overrides: Partial<Session> & Pick<Session, 'id' | 'title'>): Session {
  return {
    createdAt: hoursAgo(24),
    updatedAt: hoursAgo(1),
    permissionMode: 'default',
    runtime: 'claude-code',
    ...overrides,
  };
}

/**
 * A room, with everything a fixture does not care about filled in.
 *
 * @param overrides - What this particular room is.
 */
export function room(
  overrides: Partial<RoomSummary> & Pick<RoomSummary, 'id' | 'kind' | 'title'>
): RoomSummary {
  return {
    slug: overrides.kind === 'dm' ? null : overrides.title.replace(/^#/, ''),
    topic: null,
    archived: false,
    ambientMaxEntries: 50,
    wellKnown: null,
    createdAt: hoursAgo(72),
    lastActivityAt: hoursAgo(2),
    unreadCount: 0,
    participants: overrides.kind === 'dm' ? [] : null,
    working: 0,
    ...overrides,
  };
}

/**
 * One person on a direct message's roster.
 *
 * @param id - Their author id.
 * @param displayName - What they are called.
 */
export function person(
  id: string,
  displayName: string
): NonNullable<RoomSummary['participants']>[number] {
  return { id, kind: 'human', displayName, handle: null };
}

/**
 * An agent on a direct message's roster, under the handle the server gives it.
 *
 * @param path - The agent's directory.
 * @param displayName - What it is called.
 */
export function agentMember(
  path: string,
  displayName: string
): NonNullable<RoomSummary['participants']>[number] {
  return {
    id: `agent:${path}`,
    kind: 'agent',
    displayName,
    handle: null,
    agentRef: agentAuthorRef(path),
  };
}

/**
 * An agent's direct message: the operator and the one agent, which the
 * sidebar draws as the agent's own row.
 *
 * @param id - The room id.
 * @param path - The agent's directory.
 * @param displayName - What the agent is called.
 * @param overrides - Anything else particular about the room.
 */
export function agentDm(
  id: string,
  path: string,
  displayName: string,
  overrides: Partial<RoomSummary> = {}
): RoomSummary {
  return room({
    id,
    kind: 'dm',
    title: displayName,
    participants: [person('person:ikechi', 'Ikechi'), agentMember(path, displayName)],
    ...overrides,
  });
}

/**
 * A roster entry, with everything a fixture does not care about filled in.
 *
 * @param path - The agent's directory.
 * @param overrides - What is particular about it.
 */
export function agent(
  path: string,
  overrides: Partial<Omit<AgentRosterEntry, 'path'>> = {}
): AgentRosterEntry {
  return {
    path,
    runtime: 'claude-code',
    namespace: null,
    isSystem: false,
    lastActivityAt: FIXTURE_NOW - 2 * HOUR,
    attention: 'active',
    ...overrides,
  };
}

/**
 * One pinned app, running and with nothing waiting unless told otherwise.
 *
 * @param id - The extension id.
 * @param name - What the row says.
 * @param overrides - Its state, count or path.
 */
export function pinnedApp(
  id: string,
  name: string,
  overrides: Partial<SidebarPinnedApp> = {}
): SidebarPinnedApp {
  return {
    id,
    name,
    path: '',
    pageId: `${id}:`,
    state: 'ok',
    count: 0,
    accessibleName: name,
    ...overrides,
  };
}

/**
 * The Apps door's state: answered, with these pins.
 *
 * @param overrides - Its status, pins or held flag.
 */
export function appsState(overrides: Partial<SidebarApps> = {}): SidebarApps {
  return { status: 'ready', pinned: [], heldUnpinned: false, storedPinCount: 0, ...overrides };
}

/**
 * Sidebar preferences with nothing set — the shape a first run has.
 *
 * @param overrides - What this operator has changed.
 */
export function prefs(overrides: Partial<SidebarModelPrefs> = {}): SidebarModelPrefs {
  return {
    pinned: [],
    groups: [],
    muted: [],
    sections: {},
    pinnedApps: null,
    ...overrides,
  };
}

/**
 * A complete {@link SidebarState} with every field at its empty value.
 *
 * Fixtures spread over this rather than repeating every field each, which
 * is also what keeps them honest when the state type grows: a new field lands
 * here once and every fixture stays complete.
 *
 * @param overrides - What this journey looks like.
 */
export function emptyState(overrides: Partial<SidebarState> = {}): SidebarState {
  return {
    now: FIXTURE_NOW,
    sessions: [],
    workingSessionIds: [],
    blockedSessionIds: [],
    liveSessionCwds: {},
    rooms: [],
    agents: [],
    displayNames: {},
    prefs: prefs(),
    mentions: {},
    apps: appsState(),
    todos: { badge: 0 },
    activeTarget: null,
    ...overrides,
  };
}
