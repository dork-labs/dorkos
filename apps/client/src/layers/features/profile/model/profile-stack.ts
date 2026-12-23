/**
 * The push-in stack: what a profile can have on top of it, and how a home
 * moves through it (spec `profile-unification` §1.3).
 *
 * The state is data, not a store, because the two homes hold it in two places:
 * the sheet keeps it in the URL (`?profile=` + `?profilePage=`), and the docked
 * panel will keep it in a Zustand store (W2.3). Both drive the same reducers
 * below, so "what push means" is written once.
 *
 * @module features/profile/model/profile-stack
 */

/**
 * Every page a profile row can push.
 *
 * The whole set is named here even though this slice only registers some of
 * them (`ui/pages/registry.ts`): the row model is the contract with §1.4 and is
 * complete from the first slice, so W2.2 registers components rather than
 * re-deriving which rows exist.
 */
export type ProfilePageId =
  | 'about'
  | 'sessions'
  | 'pull-requests'
  | 'published-pages'
  | 'tasks'
  | 'todos'
  | 'heartbeat'
  | 'notifications'
  | 'activity'
  | 'rooms'
  | 'skills'
  | 'tools'
  | 'permissions'
  | 'connections'
  | 'instructions'
  | 'boundaries'
  | 'memory'
  | 'told'
  | 'manages'
  | 'appearance'
  | 'name'
  | 'handle'
  | 'photo';

/** Every value {@link ProfilePageId} admits, for parsing one off a URL. */
const PROFILE_PAGE_IDS: readonly ProfilePageId[] = [
  'about',
  'sessions',
  'pull-requests',
  'published-pages',
  'tasks',
  'todos',
  'heartbeat',
  'notifications',
  'activity',
  'rooms',
  'skills',
  'tools',
  'permissions',
  'connections',
  'instructions',
  'boundaries',
  'memory',
  'told',
  'manages',
  'appearance',
  'name',
  'handle',
  'photo',
];

/**
 * Pages folded into another, by their old id, so an old link opens the page that took them in.
 * The Work queue became the To-dos page's switches and order (DOR-5705).
 */
const RENAMED_PAGES: Readonly<Record<string, ProfilePageId>> = { 'work-queue': 'todos' };

/**
 * Read a `?profilePage=` value as a page id, or `null` when it names none.
 *
 * A link carrying a page this build has never heard of lands on the root rather
 * than on nothing — the same self-healing the stale `?profile=` link gets. A
 * page folded into another opens that one.
 *
 * @param raw - The raw search-param value.
 * @returns The page id, or `null`.
 */
export function asProfilePageId(raw: string | null | undefined): ProfilePageId | null {
  if (!raw) return null;
  const renamed = RENAMED_PAGES[raw];
  if (renamed) return renamed;
  return PROFILE_PAGE_IDS.includes(raw as ProfilePageId) ? (raw as ProfilePageId) : null;
}

/**
 * One thing pushed on top of a profile: a page of it, or a whole other profile
 * (the owner above it, an agent it manages).
 */
export type ProfileStackEntry =
  { kind: 'page'; page: ProfilePageId } | { kind: 'profile'; memberId: string };

/** A profile and everything pushed on top of it. */
export interface ProfileStackState {
  /** Whose profile is at the bottom of the stack. */
  rootMemberId: string;
  /** What sits on top of it, oldest first. */
  entries: ProfileStackEntry[];
}

/**
 * The stack a home starts with — one identity, nothing on top.
 *
 * @param rootMemberId - Whose profile this is.
 * @param entries - What is already pushed (a deep link's page).
 */
export function profileStack(
  rootMemberId: string,
  entries: ProfileStackEntry[] = []
): ProfileStackState {
  return { rootMemberId, entries };
}

/**
 * Push an entry.
 *
 * A profile entry **clears the pages above it**: pushing an owner from inside
 * the Sessions page means you are looking at the owner, not at their sessions.
 *
 * @param stack - The stack to push onto.
 * @param entry - What to push.
 */
export function pushEntry(stack: ProfileStackState, entry: ProfileStackEntry): ProfileStackState {
  if (entry.kind === 'profile') {
    const trimmed = stack.entries.filter((row) => row.kind === 'profile');
    return { ...stack, entries: [...trimmed, entry] };
  }
  return { ...stack, entries: [...stack.entries, entry] };
}

/**
 * Pop the top entry. Popping an empty stack is a no-op — the root has no back.
 *
 * @param stack - The stack to pop.
 */
export function popEntry(stack: ProfileStackState): ProfileStackState {
  if (stack.entries.length === 0) return stack;
  return { ...stack, entries: stack.entries.slice(0, -1) };
}

/**
 * Which page is showing, or `null` when the stack is on a profile root.
 *
 * Only the **top** entry counts: a page under a chained profile is not on
 * screen, it is history.
 *
 * @param stack - The stack to read.
 */
export function currentPage(stack: ProfileStackState): ProfilePageId | null {
  const top = stack.entries.at(-1);
  return top?.kind === 'page' ? top.page : null;
}

/**
 * Whose profile is one level down, or `null` when the current one is the root.
 *
 * What the back bar names. A chained profile — an owner, an agent somebody
 * manages — is a frame like any other, so it needs a visible way back and the
 * name of the place it goes; only the browser's own Back button knew this
 * before.
 *
 * @param stack - The stack to read.
 */
export function beneathMemberId(stack: ProfileStackState): string | null {
  const profiles = stack.entries.filter((entry) => entry.kind === 'profile');
  if (profiles.length === 0) return null;
  return profiles.at(-2)?.memberId ?? stack.rootMemberId;
}

/**
 * The frame key a chained profile is drawn under.
 *
 * Qualified with a prefix so it can never collide with a page id — the two
 * share one namespace, because the control that pushes either tags itself with
 * the key (`data-profile-return`) and takes focus back when it is popped.
 *
 * @param memberId - Whose profile is being drawn.
 */
export function profileFrameKey(memberId: string): string {
  return `profile:${memberId}`;
}

/**
 * Whose profile the stack is currently about — the last profile pushed onto it,
 * or the root when none has been.
 *
 * This is what a home resolves against the roster before rendering: the member
 * a page belongs to is the profile below it, not the root underneath everything.
 *
 * @param stack - The stack to read.
 */
export function stackMemberId(stack: ProfileStackState): string {
  for (let i = stack.entries.length - 1; i >= 0; i--) {
    const entry = stack.entries[i];
    if (entry.kind === 'profile') return entry.memberId;
  }
  return stack.rootMemberId;
}
