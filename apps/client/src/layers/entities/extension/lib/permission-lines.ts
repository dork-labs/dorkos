/**
 * What an extension can reach, as the lines every place that asks about it
 * shows (DOR-2686): the inbox row, the Settings card and the marketplace
 * install preview. One source, so a consent question is never worded two ways.
 *
 * Every line is one block of at most 15 words, the host and program names
 * aside: those are data, listed in full and never cut short.
 *
 * @module entities/extension/lib/permission-lines
 */
import {
  BRIDGE_WRITES,
  BRIDGE_WRITES_NONE,
  runsAnyProgram,
  type ExtensionApprovalAdditions,
  type ExtensionApprovalPermissions,
} from '@dorkos/shared/extension-approval-schemas';
import { contributionWords } from '@dorkos/extension-api';
import {
  connectionEventLines,
  eventsAddedSince,
  type ConnectionEvents,
} from './connection-event-lines';

/** One program an extension may start, as far as this surface knows it. */
export interface ExtensionPermissionProgram {
  /** The `allow.run` entry as written: a bare name or an absolute path. */
  name: string;
  /** Whether it was found on this computer. Absent where nobody looked (a package not installed yet). */
  found?: boolean;
  /** Why DorkOS refuses a file it found, in a plain sentence. */
  refusedReason?: string;
}

/** Where an extension runs and what it may reach, normalized across the three surfaces. */
export interface ExtensionPermissionView {
  /** `in-process`: inside DorkOS with full access. `subprocess`: limited to the lists. */
  runtime: 'in-process' | 'subprocess';
  /** Hosts it may connect to. */
  net: readonly string[];
  /** Programs it may start. */
  run: readonly ExtensionPermissionProgram[];
  /** Whether it may message agents and start chats. */
  agents: boolean;
  /** Whether it has screens. Absent where unknown. */
  hasPage?: boolean;
  /**
   * The other apps it calls (DOR-3293), with DorkOS's name for each and what
   * that app shares with it. Absent where unknown.
   */
  apps?: readonly ExtensionCalledApp[];
  /** What its screens can change through the bridge, as DorkOS's keys. Absent where unknown. */
  writes?: ExtensionApprovalPermissions['writes'];
  /**
   * Whether it has a server half (a server entry or a data proxy). `false`
   * means only screens, which run sealed off, so the card claims no "full
   * access". Absent where unknown: treated as having one, the wider claim.
   */
  hasServer?: boolean;
  /**
   * The places it declares in `contributions` (DOR-4282), as keys. Echoed
   * with a yes so an update that adds a place asks again. Absent where unknown.
   */
  slots?: readonly string[];
  /** Whether it may wake a chat that asks it to watch something (`allow.wakes`). */
  wakes?: boolean;
  /** Its tools that may register watches, echoed with a yes. */
  watchTools?: readonly string[];
  /** The connected apps' event types it accepts, by service, echoed with a yes. */
  connectionEvents?: ConnectionEvents;
}

/** One other app an extension calls, as the server named it. */
type ExtensionCalledApp = NonNullable<ExtensionApprovalPermissions['apps']>[number];

/** One app on the "It uses other apps:" line. */
export interface ExtensionCalledAppEntry {
  /** The app's id, for the list key. */
  id: string;
  /** DorkOS's name for it, or, when it is not installed, its declared id, cut short. */
  name: string;
  /** Whether `name` is DorkOS's name for it (`false`: an id, drawn as one). */
  installed: boolean;
  /** What it lets this app do, e.g. "reads and changes". */
  detail: string;
  /** Whether it is new since the last yes. */
  isNew: boolean;
}

/** How a line reads: plain, what is new since the last yes, or a caution. */
export type ExtensionPermissionTone = 'plain' | 'new' | 'warning';

/**
 * One piece of a line: copy, or a name the extension's author chose (a host,
 * a program), which is drawn isolated so it cannot reorder the copy around it.
 */
export type ExtensionPermissionPart = string | { name: string };

/** One line on the card. `items` are host or program names shown after the parts. */
export interface ExtensionPermissionLine {
  /** Stable key for the list. */
  key: string;
  /** The sentence, or the label before `items`, with any name kept apart. */
  parts: readonly ExtensionPermissionPart[];
  /** Names listed after the label, in full. */
  items?: readonly string[];
  /** Other apps it calls, one per row under the label. */
  apps?: readonly ExtensionCalledAppEntry[];
  /** Plain rows under the label, one per thing. */
  rows?: readonly string[];
  /** How it reads. */
  tone: ExtensionPermissionTone;
}

/** What its last approval did not cover, per list (the `added` payload shape). */
export type ExtensionPermissionAdditions = ExtensionApprovalAdditions;

/** The permission set a card shows and an approval records, as plain lists. */
export interface ExtensionPermissionSet {
  runtime: ExtensionApprovalPermissions['runtime'];
  net: string[];
  run: string[];
  agents: boolean;
  /** The other apps it calls. */
  apps?: string[];
  /** What each of those apps shares with it. */
  appAccess?: Record<string, 'reads' | 'changes' | 'both'>;
  /** The apps whose pages it opens. */
  appOpens?: string[];
  /** The places it declares (DOR-4282). */
  slots?: string[];
  /** Whether it may wake chats (spec `one-wake-and-watchers` §7.3). */
  wakes?: boolean;
  /** The tools that may register watches. */
  watchTools?: string[];
  /** The connected apps' event types it accepts, by service (§10.3). */
  connectionEvents?: Record<string, string[]>;
}

export { runsAnyProgram };
export {
  approvedSetOf,
  permissionViewFromApproval,
  permissionViewFromRecord,
} from './permission-view';

/**
 * A line's words as a person reads them, names included, items after.
 *
 * @param line - One line.
 * @internal Exported for testing.
 */
export function permissionLineText(line: ExtensionPermissionLine): string {
  const body = line.parts.map((part) => (typeof part === 'string' ? part : part.name)).join('');
  if (line.apps) {
    return [body, ...line.apps.map((app) => `${app.name}${APP_ROW_SEPARATOR}${app.detail}`)].join(
      ' '
    );
  }
  if (line.rows) return [body, ...line.rows].join(' ');
  return line.items ? `${body} ${line.items.join(', ')}` : body;
}

/** A line of copy only. */
function plain(key: string, text: string, tone: ExtensionPermissionTone = 'plain') {
  return { key, parts: [text], tone };
}

/**
 * The lines for one extension, in reading order: what is new since the last
 * yes first (a re-ask), then where it runs, then what it may reach.
 *
 * @param permissions - What it declares.
 * @param added - What its last approval did not cover, or `null`.
 */
export function extensionPermissionLines(
  permissions: ExtensionPermissionView,
  added?: ExtensionPermissionAdditions | null
): ExtensionPermissionLine[] {
  const writes = screenWritesLine(permissions.writes);
  const apps = calledAppsLine(permissions.apps, added?.apps);
  const events = connectionEventLines(permissions.connectionEvents, added?.connectionEvents);
  return [
    ...reachLines(permissions, added),
    ...events,
    ...(writes ? [writes] : []),
    ...(apps ? [apps] : []),
  ];
}

/** The card's words for one write, from `BRIDGE_WRITES`. */
function wordsFor(write: (typeof BRIDGE_WRITES)[number]['key']): string {
  return BRIDGE_WRITES.find(({ key }) => key === write)?.words ?? write;
}

/**
 * "It can change:", one row per thing its screens can change through the
 * bridge, in DorkOS's words: never the app's own description of itself. An
 * app that can change nothing says "It can't change anything." rather than
 * dropping the block. Absent `writes` (unknown) draws no block.
 *
 * @param writes - What its screens can change.
 */
function screenWritesLine(
  writes: ExtensionPermissionView['writes']
): ExtensionPermissionLine | null {
  if (!writes) return null;
  return {
    key: 'writes',
    parts: ['It can change:'],
    tone: 'plain',
    // The words come from the same table the bridge gate enforces.
    rows: writes.length > 0 ? writes.map(wordsFor) : [BRIDGE_WRITES_NONE],
  };
}

/** How many characters of a missing app's id the card shows before cutting it short. */
const SHOWN_ID_LENGTH = 32;

/**
 * A missing app's id as the card draws it: as declared, cut short. The
 * manifest is refused unless every id it lists is a valid id, so it can hold
 * only id characters by the time it reaches the card (DOR-3293, Security).
 *
 * @param id - The id the asking app listed.
 */
function shownAppId(id: string): string {
  return id.length > SHOWN_ID_LENGTH ? `${id.slice(0, SHOWN_ID_LENGTH)}…` : id;
}

/**
 * The dot between the parts of one "It uses other apps:" row. The space
 * before it does not break (U+00A0), so the dot stays with the word before it
 * and never starts a line on a phone (designer, 2026-11-12).
 */
export const APP_ROW_SEPARATOR = '\u00a0· ';

/** What each app shares, in the designer's words (DOR-3293). */
const ACCESS_WORDS = { reads: 'reads', changes: 'changes', both: 'reads and changes' } as const;

/**
 * What one row says after the app's name, in the designer's words (DOR-3293,
 * Nov 11): what it shares, then "can open its pages" only when that applies.
 * `null` for an installed app that gives it no power at all: no row.
 *
 * @param app.installed - Whether DorkOS has the app.
 * @param app.access - What it shares with this one, from its own exports.
 * @param app.opensPages - Whether this app can open its pages.
 * @internal Exported for testing.
 */
export function calledAppDetail(app: {
  installed: boolean;
  access: ExtensionCalledApp['access'];
  opensPages: boolean;
}): string | null {
  if (!app.installed) return 'not installed, so this part won’t work';
  if (app.access === null) return app.opensPages ? 'can only open its pages' : null;
  const shared = ACCESS_WORDS[app.access];
  return app.opensPages ? `${shared}${APP_ROW_SEPARATOR}can open its pages` : shared;
}

/**
 * "It uses other apps:", one row per app: DorkOS's name for it, what it
 * shares, from that app's own exports, and whether this app opens its pages,
 * from this app's own `navigate: true`. An app that is not installed or not
 * on says this part won't work. One that gives no power is left off, and with
 * no rows left there is no line (designer, Nov 11).
 *
 * @param apps - The apps it calls.
 * @param added - The ids new since the last yes, marked New.
 */
function calledAppsLine(
  apps: readonly ExtensionCalledApp[] | undefined,
  added: readonly string[] | undefined
): ExtensionPermissionLine | null {
  const rows = (apps ?? []).flatMap((app) => {
    const detail = calledAppDetail({
      installed: app.name !== null,
      access: app.access,
      opensPages: app.opens === true,
    });
    if (detail === null) return [];
    return [
      {
        id: app.id,
        name: app.name ?? shownAppId(app.id),
        installed: app.name !== null,
        detail,
        isNew: added?.includes(app.id) ?? false,
      },
    ];
  });
  if (rows.length === 0) return null;
  return { key: 'apps', parts: ['It uses other apps:'], tone: 'plain', apps: rows };
}

/**
 * "Shows in:", one row per place it declares, in DorkOS's fixed words, never
 * the app's. On a re-ask the new places are on the "Now also shows in:" line
 * instead, so no place is listed twice. `null` when it shows nowhere else.
 *
 * @param slots - The places it declares, as keys.
 * @param added - The places new since the last yes, as keys.
 */
function showsInLine(
  slots: readonly string[] | undefined,
  added: readonly string[] | undefined
): ExtensionPermissionLine | null {
  const places = contributionWords((slots ?? []).filter((key) => !(added ?? []).includes(key)));
  if (places.length === 0) return null;
  return { key: 'slots', parts: ['Shows in:'], rows: places, tone: 'plain' };
}

/** The lines for where it runs, what it may reach and where it shows. */
function reachLines(
  permissions: ExtensionPermissionView,
  added?: ExtensionPermissionAdditions | null
): ExtensionPermissionLine[] {
  const showsIn = showsInLine(permissions.slots, added?.slots);
  return [...runLines(permissions, added), ...(showsIn ? [showsIn] : [])];
}

/** The lines for where it runs and what it may reach. */
function runLines(
  permissions: ExtensionPermissionView,
  added?: ExtensionPermissionAdditions | null
): ExtensionPermissionLine[] {
  const lines: ExtensionPermissionLine[] = [];

  if (added) {
    if (added.runtime) {
      lines.push(plain('added-runtime', 'Now wants to run inside DorkOS with full access.', 'new'));
    }
    if (added.net.length > 0) {
      lines.push({
        key: 'added-net',
        parts: ['Now also wants to connect to:'],
        items: added.net,
        tone: 'new',
      });
    }
    if (added.run.length > 0) {
      lines.push({
        key: 'added-run',
        parts: ['Now also wants to run:'],
        items: added.run,
        tone: 'new',
      });
    }
    if (added.agents) {
      lines.push(plain('added-agents', 'Now also wants to message your agents.', 'new'));
    }
    if (added.wakes || (added.watchTools ?? []).length > 0) {
      lines.push(plain('added-wakes', 'Now also wants to wake chats.', 'new'));
    }
    // DorkOS's words for each place, never the app's (DOR-4282).
    const places = contributionWords(added.slots ?? []);
    if (places.length > 0) {
      // Plain rows, not names: these are DorkOS's words, never the app's.
      lines.push({ key: 'added-slots', parts: ['Now also shows in:'], rows: places, tone: 'new' });
    }
  }

  if (permissions.runtime === 'in-process') {
    // Screens run sealed off, with no access of their own (DOR-3293): what
    // they can do is the "It can change:" block, so screens alone add no line
    // here. A server half inside DorkOS has full access, and says so.
    if (permissions.hasServer !== false) {
      lines.push(plain('in-process', 'Runs inside DorkOS with full access to this computer.'));
    }
    return lines;
  }

  lines.push(plain('separate', 'Runs separately from DorkOS.'));
  lines.push(
    permissions.net.length > 0
      ? { key: 'net', parts: ['Can connect to:'], items: permissions.net, tone: 'plain' }
      : plain('net', 'Can’t connect to the internet.')
  );

  // A refused program never runs, so it is named only with why; a shell or
  // interpreter gets its own caution, because allowing it allows everything.
  const refused = permissions.run.filter((program) => program.refusedReason !== undefined);
  const allowed = permissions.run.filter((program) => program.refusedReason === undefined);
  const plainRun = allowed.filter((program) => !runsAnyProgram(program.name));
  if (plainRun.length > 0) {
    lines.push({
      key: 'run',
      parts: ['Can run:'],
      items: plainRun.map((program) => program.name),
      tone: 'plain',
    });
  }
  for (const program of allowed.filter((p) => runsAnyProgram(p.name))) {
    lines.push({
      key: `run-anything:${program.name}`,
      parts: ['Can run ', { name: program.name }, ', which can run any program.'],
      tone: 'warning',
    });
  }
  for (const program of allowed.filter((p) => p.found === false)) {
    lines.push({
      key: `missing:${program.name}`,
      parts: [{ name: program.name }, ' isn’t on this computer.'],
      tone: 'plain',
    });
  }
  for (const program of refused) {
    lines.push({
      key: `refused:${program.name}`,
      parts: [{ name: program.name }, ` can’t be allowed: ${program.refusedReason}`],
      tone: 'warning',
    });
  }

  if (permissions.agents) {
    lines.push(plain('agents', 'Can message your agents and start chats.'));
  }
  if (permissions.wakes) {
    lines.push(plain('wakes', 'Can wake chats that ask it to watch.'));
  }
  return lines;
}

/**
 * What a set asks for that an earlier one did not, compared on the app: the
 * set a person saw against the one an extension declares now, after their
 * yes was refused as stale. Exact entries, so a host written differently
 * counts as new (the server's coverage check is the one that decides).
 *
 * @param seen - The set the person was shown.
 * @param now - What it declares now.
 * @returns What is new, or `null` when nothing is.
 */
export function permissionsAddedSince(
  seen: ExtensionPermissionSet,
  now: ExtensionPermissionSet
): ExtensionPermissionAdditions | null {
  const added = {
    net: now.net.filter((host) => !seen.net.includes(host)),
    run: now.run.filter((name) => !seen.run.includes(name)),
    agents: now.agents && !seen.agents,
    runtime: now.runtime === 'in-process' && seen.runtime === 'subprocess',
  };
  const apps = (now.apps ?? []).filter(
    (id) =>
      !(seen.apps ?? []).includes(id) ||
      ((now.appOpens ?? []).includes(id) && !(seen.appOpens ?? []).includes(id))
  );
  const slots = (now.slots ?? []).filter((key) => !(seen.slots ?? []).includes(key));
  const watchTools = (now.watchTools ?? []).filter(
    (name) => !(seen.watchTools ?? []).includes(name)
  );
  const wakes = now.wakes === true && seen.wakes !== true;
  const connectionEvents = eventsAddedSince(seen.connectionEvents, now.connectionEvents);
  const extra = {
    ...(connectionEvents ? { connectionEvents } : {}),
    ...(apps.length > 0 ? { apps } : {}),
    ...(slots.length > 0 ? { slots } : {}),
    ...(wakes ? { wakes } : {}),
    ...(watchTools.length > 0 ? { watchTools } : {}),
  };
  if (Object.keys(extra).length > 0) return { ...added, ...extra };
  return added.net.length > 0 || added.run.length > 0 || added.agents || added.runtime
    ? added
    : null;
}
