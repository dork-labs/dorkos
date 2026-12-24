/**
 * The live list of installed extensions waiting for a person to let them run,
 * and the emitter that turns changes to it into Activity inbox rows (DOR-2517,
 * spec `flow-multiproject` §5.1).
 *
 * ## Why this exists
 *
 * An extension a person has not approved runs none of its code (DOR-516), and
 * until this module the only place that said so was its card in Settings →
 * Extensions. Installing a plugin that carries an extension therefore looked
 * like it had done nothing, and nothing told the person there was one click
 * left. Now each waiting extension raises one row in the Activity inbox, with
 * the same consent the card asks for.
 *
 * ## One rule for every way an extension comes to wait
 *
 * An extension is waiting when ALL of these hold:
 *
 * - it is `origin: 'user'` (DorkOS's own extensions never ask),
 * - it may not run ({@link mayRunExtensionCode} says no), or its screen half
 *   may not load ({@link mayLoadClientHalf}: a copy that keeps path trust
 *   whose client bundle changed since the yes, DOR-3068), or it runs but
 *   declares places its approval does not cover ({@link waitingPlacesOf},
 *   DOR-4282: those stay off while the rest keeps running),
 * - it is not turned off, invalid or incompatible (someone who turned it off
 *   is not asked), and
 * - the person has not said "Not now" to this copy at this version
 *   ({@link isDismissedCopy}).
 *
 * That one rule covers a fresh install, an update that arrived from somewhere
 * else (the path-bound approval no longer matches), and an extension that was
 * enabled but never approved. An update from the SAME approved source keeps its
 * approval, so it never waits.
 *
 * ## Storage
 *
 * `extension.approval` is a `standing` kind: nothing is stored while it waits
 * (this module and the extension manager ARE the "is it still waiting?" store),
 * and one history row is written when the person answers — `approved` or
 * `dismissed`. A copy that simply vanished (uninstalled, turned off, became
 * invalid) writes nothing: nobody answered anything, so there is nothing to
 * record. Its escalation clock is disarmed and its arrival retired all the same.
 * A copy the person had put off ("Not now", or "Stop it") that they later turn
 * on from anywhere writes its own `approved` row, so the history never goes on
 * saying "off for now" about something that is on.
 *
 * ## Restarts
 *
 * The first pass after boot learns what is already waiting without announcing
 * it: those rows were announced when they began, the bell reads the list on
 * load, and a restart must not raise a fresh banner for every one of them.
 *
 * @module services/extensions/extension-approval-queue
 */
import fs from 'fs/promises';
import path from 'path';
import {
  CONTRIBUTION_WORDS,
  declaredContributions,
  type ExtensionRecord,
} from '@dorkos/extension-api';
import {
  extensionApprovalSubjectId,
  type ExtensionApprovalAdditions,
  type ExtensionApprovalPermissions,
  type PendingExtensionApproval,
} from '@dorkos/shared/extension-approval-schemas';
import { configManager } from '../core/config-manager.js';
import { expandTilde } from '../../lib/boundary.js';
import { logger } from '../../lib/logger.js';
import { readInstallMetadata } from '../marketplace/installed-metadata.js';
import { readProjectInstalls } from '../marketplace/lib/project-install-index.js';
import { cancelEscalationByKey } from '../notifications/escalation-service.js';
import {
  notificationEntry,
  type NotificationPayload,
} from '../notifications/notification-registry.js';
import { resolveStanding } from '../notifications/notification-service.js';
import { broadcastStandingResolved, raiseStanding } from '../notifications/standing-events.js';
import type { ExtensionManager } from './extension-manager.js';
import { presentExtensionCopies } from './copies/extension-copy-presence.js';
import type { ExtensionsConfig } from './extension-enable-resolution.js';
import {
  sharesApprovedOrigin,
  isDismissedCopy,
  mayLoadClientHalf,
  mayRunExtensionCode,
  namesThisCopy,
  type ExtensionApprovals,
} from './extension-load-policy.js';
import { addedSince, cardGrantsOf, declaredSet } from './isolation/permission-coverage.js';
import { waitingPlacesOf } from './isolation/place-grace.js';
import { calledAppsView } from './isolation/called-apps.js';
import { screenWrites } from './isolation/screen-writes.js';
import {
  approvedVersionOf,
  awaitsNextScan,
  changedFilesSince,
} from './pin/extension-content-pin.js';
import { PROGRAM_NOT_FOUND } from './isolation/resolve-program.js';
import { PER_BUILD_LINE } from './connections/mini-app-words.js';
import {
  alsoWantsSentence,
  approvedVersionBefore,
  changedFilesList,
  cut,
  joinPlainly,
  newerThan,
  updatedSentence,
} from './pin/update-approval-words.js';

/** The longest the second line of an approval row may be. */
export const APPROVAL_WHY_MAX_LENGTH = 300;

/**
 * The longest a name (an extension's, a plugin's, a project's, a source's) may
 * be inside the row. The manifest and the folder names are written by whoever
 * wrote the extension, so the title and the fixed parts of the why line cap
 * them rather than trust them.
 */
export const APPROVAL_NAME_MAX_LENGTH = 60;

/** The one sentence every why line ends with. Never cut. */
const RUNS_AS_YOU = 'It runs as you.';

/**
 * The never-cut end of a copy's why line. A copy one of our agents built
 * (`create_extension`'s own pin) also says that a yes covers this build only
 * (spec `one-wake-and-watchers` §10.5): fixed host words, never the manifest's.
 *
 * @param record - The extension record.
 */
function whyTail(record: ExtensionRecord): string {
  const source = configManager.get('extensions').approvedSources?.[record.id];
  return source?.autoApprovedBy === 'create_extension'
    ? `${PER_BUILD_LINE} ${RUNS_AS_YOU}`
    : RUNS_AS_YOU;
}

/** Statuses of an extension a person is not asked about. */
const NOT_ASKED_STATUSES = new Set(['disabled', 'invalid', 'incompatible']);

/** The part of the extension manager this module reads. */
export type ApprovalQueueSource = Pick<ExtensionManager, 'listRecords' | 'onChange' | 'dorkHome'>;

/**
 * A copy's facts with the one extra its history row needs: what it added, in
 * the past tense ("Flow tab added"). Kept off the wire shape. `path` is always
 * present here; only the agent-facing listing drops it.
 */
interface ApprovalFacts extends PendingExtensionApproval {
  path: string;
  /** What it added, past tense, for the history row's `added` field. */
  addedNouns: string | null;
}

/**
 * When each copy was first seen waiting, keyed by its identity. In memory on
 * purpose: it only orders rows, and after a restart "first seen at boot" is as
 * honest an order as any. Pruned on every pass to the copies still waiting.
 */
const firstSeen = new Map<string, string>();

/**
 * Whether a person is being asked about this extension right now. Pure apart
 * from the stored config it is handed and whether its pin missed since its
 * scan (`awaitsNextScan`).
 *
 * @param record - The extension record.
 * @param extensions - `config.extensions`.
 */
export function isPendingApproval(
  record: ExtensionRecord,
  extensions: ExtensionApprovals & Pick<ExtensionsConfig, 'dismissedApprovals'>
): boolean {
  if (record.origin !== 'user') return false;
  if (NOT_ASKED_STATUSES.has(record.status)) return false;
  // Its pin missed between scans: paused, and the next scan decides.
  if (awaitsNextScan(record)) return false;
  if (isFullyAllowed(record, extensions)) return false;
  return !isDismissedCopy(record, extensions);
}

/**
 * Whether nothing about this copy waits: it runs, its screen half loads, and
 * every place it declares is allowed (DOR-4282).
 */
function isFullyAllowed(record: ExtensionRecord, extensions: ExtensionApprovals): boolean {
  return mayLoadClientHalf(record, extensions) && waitingPlacesOf(record, extensions).length === 0;
}

/**
 * Whether the copy runs and only new places wait (DOR-4282): its row asks
 * about those places alone, and saying no leaves the app running without them.
 */
function waitsOnlyForPlaces(record: ExtensionRecord, extensions: ExtensionApprovals): boolean {
  return mayLoadClientHalf(record, extensions) && waitingPlacesOf(record, extensions).length > 0;
}

/**
 * A copy the person put off: turned on by nobody, and declined ("Not now" or
 * "Stop it") at exactly this path, plugin and version.
 */
function isPutOff(
  record: ExtensionRecord,
  extensions: ExtensionApprovals & Pick<ExtensionsConfig, 'dismissedApprovals'>
): boolean {
  return (
    record.origin === 'user' &&
    !isFullyAllowed(record, extensions) &&
    isDismissedCopy(record, extensions)
  );
}

/**
 * Cut a name that came from the extension's side to a length a row can hold.
 *
 * @param text - The name.
 * @param max - The longest it may be.
 */
function capped(text: string, max = APPROVAL_NAME_MAX_LENGTH): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1).trimEnd()}…` : trimmed;
}

/**
 * The text with its first letter capitalized.
 *
 * @param text - The text.
 */
function capitalized(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/**
 * Every place the manifest declares, in DorkOS's words and card order, each
 * with its article ("a Flow tab", "⌘K commands"), or nothing when it declares
 * none.
 *
 * The `contributions` map is binding (DOR-4282): DorkOS shows the app only in
 * these places, so this list is all of them. The panel tab and Settings page
 * carry the app's name, as they always have; every other place is DorkOS's
 * own words, never the app's.
 *
 * @param name - The extension's (capped) name.
 * @param record - The extension record.
 * @param only - Keep just these places (an update's new ones), when given.
 */
function contributedNouns(
  name: string,
  record: ExtensionRecord,
  only?: readonly string[]
): string[] {
  const keys = declaredContributions(record.manifest);
  return (only ? keys.filter((key) => only.includes(key)) : keys).map((key) =>
    key === 'right-panel'
      ? `a ${name} tab`
      : key === 'settings.tabs'
        ? `a ${name} settings page`
        : CONTRIBUTION_WORDS[key]
  );
}

/** A place without its article, for "Flow tab and ⌘K commands added". */
function bareNoun(noun: string): string {
  return noun.replace(/^an? /, '');
}

/**
 * How a copy came to be on this machine, as far as DorkOS can say.
 *
 * `installer` only when DorkOS's own installer recorded it: a plugin under
 * `{dorkHome}/plugins` with its install sidecar, or a project plugin the
 * installer entered in `{dorkHome}/marketplace/project-installs.json` (a
 * sidecar inside a project proves nothing — any file can be written there).
 * Everything else arrived some other way: a folder an agent wrote with
 * `create_extension`, or one somebody copied in by hand. DorkOS cannot tell
 * those apart, so the row says only that it was added, not who added it.
 */
export type Provenance = { kind: 'installer'; from: string } | { kind: 'added'; place: string };

/**
 * The folder a project-scoped path belongs to, as a short name.
 *
 * @param projectRoot - The project folder.
 */
function projectName(projectRoot: string): string {
  return capped(path.basename(projectRoot) || projectRoot);
}

/**
 * Work out a copy's {@link Provenance}.
 *
 * @param record - The extension record.
 * @param dorkHome - DorkOS's data directory.
 */
export async function provenanceOf(record: ExtensionRecord, dorkHome: string): Promise<Provenance> {
  const copyPath = path.resolve(record.path);
  // `<root>/.dork/extensions/<id>` for a project copy; `<root>/.dork/plugins/
  // <plugin>/.dork/extensions/<id>` for a project plugin's.
  const place =
    record.scope === 'local'
      ? projectName(path.resolve(copyPath, record.sourcePlugin ? '../../../../..' : '../../..'))
      : 'DorkOS';
  if (!record.sourcePlugin) return { kind: 'added', place };

  const installRoot = path.resolve(copyPath, '..', '..', '..');
  if (record.scope === 'local') {
    let recorded = false;
    try {
      const installs = await readProjectInstalls(dorkHome);
      recorded = installs.some((install) => path.resolve(install.installRoot) === installRoot);
    } catch {
      // An index that does not parse proves nothing either way.
    }
    if (!recorded) return { kind: 'added', place };
  }
  const metadata = await readInstallMetadata(installRoot);
  if (!metadata) return { kind: 'added', place };
  return {
    kind: 'installer',
    from: capped(metadata.sourceRepo ?? metadata.installedFrom ?? 'a folder on this computer', 80),
  };
}

/**
 * The second line of the row: how it got here, what it adds and why, and that
 * it runs as the person.
 *
 * The first and last sentences are DorkOS's own words. The middle comes from
 * the manifest, which the extension's author wrote, so it is the part that is
 * cut: the whole line stays within {@link APPROVAL_WHY_MAX_LENGTH} and always
 * ends "It runs as you."
 *
 * @param record - The extension record.
 * @param name - The extension's (capped) name.
 * @param nouns - What it adds, from {@link contributedNouns}.
 * @param provenance - How it got here.
 * @param change - What changed since the person approved it, or null on a
 *   first ask (DOR-3068). Leads the line when present.
 * @param added - What it asks for beyond its last approval, for an update's
 *   line (DOR-4984).
 */
function whyLine(
  record: ExtensionRecord,
  name: string,
  nouns: readonly string[],
  provenance: Provenance,
  change: ApprovalChange | null = null,
  added: ExtensionApprovalAdditions | null = null
): string {
  const subject = record.sourcePlugin ? `the ${capped(record.sourcePlugin)} plugin` : name;
  const Subject = `${subject.charAt(0).toUpperCase()}${subject.slice(1)}`;
  // The screen-only row is one short block of its own (app copy: at most 15 words).
  if (change?.screenOnly) return SCREEN_CHANGED;
  const tail = whyTail(record);
  // A changed copy says what changed and nothing else: the person already
  // knows what it adds (DOR-3068).
  if (change) return `${changeOpening(name, record, change, added, tail)} ${tail}`;
  const opening =
    provenance.kind === 'installer'
      ? `You installed ${subject} from ${provenance.from}.`
      : `${Subject} was added to ${provenance.place}.`;

  const { purpose, description } = record.manifest;
  let middle = '';
  if (nouns.length > 0) {
    const what = joinPlainly(nouns);
    const trimmedPurpose = purpose?.trim().replace(/\.+$/, '');
    middle = `This adds ${what}${trimmedPurpose ? ` that ${trimmedPurpose}` : ''}.`;
  } else if (description?.trim()) {
    const text = description.trim();
    middle = /[.!?]$/.test(text) ? text : `${text}.`;
  }

  const fixed = opening.length + tail.length + 1;
  const room = APPROVAL_WHY_MAX_LENGTH - fixed - 1;
  if (middle.length > room) middle = room > 1 ? `${middle.slice(0, room - 1).trimEnd()}…` : '';
  return [opening, middle, tail].filter(Boolean).join(' ');
}

/**
 * The whole second line of a row whose screen code changed while its server
 * half keeps path trust (DOR-3068): two sentences, each under 15 words.
 */
export const SCREEN_CHANGED =
  'Its screen code changed since you approved it. The rest keeps running.';

/** What changed in a copy since the person approved it (DOR-3068). */
interface ApprovalChange {
  /** The changed files, by path; empty when they cannot be named. */
  files: string[];
  /** The version approved, when an update moved it to another. */
  updatedFrom: string | null;
  /** Only the screen code changed; the server half keeps running. */
  screenOnly: boolean;
}

/**
 * The opening of a changed copy's row. An update names the version the person
 * last allowed and the new one, then what the new one asks for beyond it, or,
 * asking for nothing more, the files it changed (DOR-4984); any other change
 * names the files. (A screen-code change has a line of its own,
 * {@link SCREEN_CHANGED}.)
 *
 * @param name - The extension's (capped) name.
 * @param record - The extension record.
 * @param change - What changed.
 * @param added - What it asks for beyond its last approval.
 * @param tail - The never-cut end the line closes with, from {@link whyTail}.
 */
function changeOpening(
  name: string,
  record: ExtensionRecord,
  change: ApprovalChange,
  added: ExtensionApprovalAdditions | null,
  tail: string
): string {
  if (change.updatedFrom) {
    const opening = updatedSentence(change.updatedFrom, record.manifest.version);
    const files = changedFilesList(change.files, record.id);
    // The hosts and programs are the author's: the part after the versions is
    // cut so the whole line, "It runs as you." included, stays in the cap.
    const room = APPROVAL_WHY_MAX_LENGTH - opening.length - tail.length - 2;
    const rest = alsoWantsSentence(added) ?? (files ? `Changed${files}.` : '');
    return [opening, cut(rest, room)].filter(Boolean).join(' ');
  }
  return `${name} changed since you approved it${changedFilesList(change.files, record.id)}.`;
}

/**
 * What a copy changed since the person approved it, when the stored yes names
 * this copy and is pinned to other files, or keeps path trust and its client
 * bundle is not the one approved (DOR-3068); null otherwise.
 *
 * @param record - The extension record.
 * @param dorkHome - DorkOS's data directory.
 */
async function changeSinceApproval(
  record: ExtensionRecord,
  dorkHome: string
): Promise<ApprovalChange | null> {
  const extensions = configManager.get('extensions');
  // The version the person last allowed, when an update moved past it: kept
  // on the approval, so it still reads as an update after an approved update
  // carried the pin to the new files and only a wider reach waits (DOR-4984).
  const before = approvedVersionBefore(record, extensions);
  const updated = before ? { files: [], updatedFrom: before, screenOnly: false } : null;
  if (!namesThisCopy(record, extensions)) return null;
  if (mayRunExtensionCode(record, extensions)) {
    // It runs; its screen half or new places can be waiting.
    return mayLoadClientHalf(record, extensions)
      ? updated
      : { files: [], updatedFrom: null, screenOnly: true };
  }
  const approved = extensions.approvedSources?.[record.id]?.digest;
  if (!approved || approved === record.currentDigest) return updated;
  const version = await approvedVersionOf(dorkHome, record, approved);
  return {
    files: (await changedFilesSince(dorkHome, record, approved)) ?? [],
    // The approved files' own version wins when DorkOS still has them: an edit
    // after a carried update is an edit, and a downgrade is no update.
    updatedFrom: version ? newerThan(version, record.manifest.version) : before,
    screenOnly: false,
  };
}

/**
 * A path as a person would say it, with their home folder as `~`. Display only.
 *
 * @param target - An absolute path.
 */
function withTildeForHome(target: string): string {
  // `expandTilde('~')` is the one sanctioned read of the person's own home
  // folder (`lib/boundary.ts`); DorkOS's data directory is not what is meant.
  const home = expandTilde('~');
  const rel = path.relative(home, target);
  if (rel === '') return '~';
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) return `~/${rel}`;
  return target;
}

/**
 * The mono source line: which plugin and where it came from, or where a copy
 * that did not come through the installer lives. Display only — never used to
 * decide trust.
 *
 * @param record - The extension record.
 * @param provenance - How it got here.
 */
function sourceLabelOf(record: ExtensionRecord, provenance: Provenance): string {
  if (record.sourcePlugin) {
    const from = provenance.kind === 'installer' ? provenance.from : 'not from the installer';
    return `${capped(record.sourcePlugin)} plugin · ${from}`;
  }
  return `added in ${withTildeForHome(path.resolve(record.path))}`;
}

/**
 * One copy's identity inside this module: its id, path, plugin and version.
 *
 * @param copy - The copy.
 */
function conditionKey(copy: {
  id: string;
  path: string;
  plugin: string | null;
  version: string;
}): string {
  return extensionApprovalSubjectId(copy);
}

/**
 * Describe one copy.
 *
 * @param record - The extension record.
 * @param dorkHome - DorkOS's data directory.
 */
async function describeCopy(
  record: ExtensionRecord,
  dorkHome: string,
  lookup: AppLookup
): Promise<ApprovalFacts> {
  const name = capped(record.manifest.name);
  const nouns = contributedNouns(name, record);
  const provenance = await provenanceOf(record, dorkHome);
  const change = await changeSinceApproval(record, dorkHome);
  const added = addedSinceApproval(record, configManager.get('extensions'));
  // An update's history row names only the places it newly added (DOR-4984).
  const addedPlaces = change?.updatedFrom
    ? contributedNouns(name, record, added?.slots ?? [])
    : nouns;
  const identity = {
    id: record.id,
    path: path.resolve(record.path),
    plugin: record.sourcePlugin ?? null,
    version: record.manifest.version,
  };
  const key = conditionKey(identity);
  let since = firstSeen.get(key);
  if (!since) {
    since = new Date().toISOString();
    firstSeen.set(key, since);
  }
  return {
    ...identity,
    name,
    sourceLabel: sourceLabelOf(record, provenance),
    runsInServer: record.hasServerEntry || record.hasDataProxy,
    adds: nouns.length > 0 ? `It adds ${joinPlainly(nouns)}` : null,
    addedNouns:
      addedPlaces.length > 0
        ? `${capitalized(joinPlainly(addedPlaces.map(bareNoun)))} added`
        : null,
    since,
    why: whyLine(record, name, nouns, provenance, change, added),
    permissions: await permissionsOf(record, lookup),
    added,
    placesOnly: waitsOnlyForPlaces(record, configManager.get('extensions')),
    ...agentGiftsOf(record),
    digest: record.currentDigest ?? null,
    changedFiles: change?.files ?? null,
    updatedFrom: change?.updatedFrom ?? null,
  };
}

/**
 * What the copy would give agents once it runs: each declared tool with its
 * tier, and each declared skill, with the reason for any DorkOS refused or left
 * out (DOR-2685). Read from discovery's checks, which ran before any of its
 * code, so the row can show them before the person says yes.
 *
 * @param record - The extension record.
 */
function agentGiftsOf(
  record: ExtensionRecord
): Pick<PendingExtensionApproval, 'agentTools' | 'agentSkills'> {
  return {
    agentTools: (record.toolChecks ?? []).map((check) => ({
      name: check.name,
      title: check.title,
      tier: check.tier,
      ...(check.ok ? {} : { refusedReason: check.reason ?? 'DorkOS refused it.' }),
    })),
    agentSkills: (record.skillChecks ?? []).map((skill) => ({
      name: skill.name,
      ...(skill.status === 'dropped' && skill.reason ? { droppedReason: skill.reason } : {}),
    })),
  };
}

/** DorkOS's record of another app, by id. */
export type AppLookup = (id: string) => ExtensionRecord | undefined;

/**
 * Where a copy runs and what it may reach, for the card (DOR-2686). Read
 * from discovery's isolation view and the copy's own folder.
 *
 * @param record - The extension record.
 * @param lookup - DorkOS's record of another app, for the apps it calls.
 */
export async function permissionsOf(
  record: ExtensionRecord,
  lookup: AppLookup
): Promise<ExtensionApprovalPermissions> {
  const hasPage = await hasClientEntry(record.runPath ?? record.path);
  const called = calledAppsView(record, lookup);
  // The places it declares, so the yes echoes them and a new one asks (DOR-4282).
  const slots = declaredContributions(record.manifest);
  const apps = {
    ...(slots.length > 0 ? { slots } : {}),
    // With neither screens nor a server part, it can change nothing at all,
    // and the card says so; a server part's reach has its own lines above.
    ...(hasPage
      ? { writes: screenWrites(record.manifest) }
      : !record.hasServerEntry && !record.hasDataProxy
        ? { writes: [] }
        : {}),
    ...(called.length > 0 ? { apps: called } : {}),
    ...cardGrantsOf(record.manifest),
  };
  const isolation = record.isolation;
  if (!isolation) {
    return { runtime: 'in-process', net: [], run: [], agents: false, hasPage, ...apps };
  }
  return {
    runtime: 'subprocess',
    net: [...isolation.net],
    run: isolation.resolvedRun.map((program) => ({
      name: program.name,
      found: program.path !== null,
      // A program that is merely missing says so through `found`; one DorkOS
      // found and refused carries why, so the card never lists it as runnable.
      ...(program.path === null && program.reason && program.reason !== PROGRAM_NOT_FOUND
        ? { refusedReason: program.reason }
        : {}),
    })),
    agents: isolation.agents,
    hasPage,
    ...apps,
  };
}

/**
 * Whether a copy has a client bundle to compile: the entry the compiler
 * looks for, `index.js` or `index.ts`.
 *
 * @param dir - The folder it runs from.
 */
async function hasClientEntry(dir: string): Promise<boolean> {
  for (const name of ['index.js', 'index.ts']) {
    try {
      await fs.access(path.join(dir, name));
      return true;
    } catch {
      // Try the next one.
    }
  }
  return false;
}

/**
 * What a copy asks for that its approval does not cover: only for a copy the
 * person already approved, never on a first ask, where there is nothing to
 * compare against (DOR-2686).
 *
 * "Already approved" means the stored approval names this copy, or a trusted
 * origin it provably shares, whatever its files are now. An update rewrites
 * `extension.json`, so its digest never matches the yes; asking for a match
 * here hid every power an update added (DOR-4504), and a newer copy from the
 * approved origin now waits for its own yes the same way (DOR-4895). The
 * approved set comes only from DorkOS's own record, never from the package.
 *
 * @param record - The extension record.
 * @param extensions - `config.extensions`.
 */
function addedSinceApproval(
  record: ExtensionRecord,
  extensions: ExtensionApprovals
): ExtensionApprovalAdditions | null {
  if (!namesThisCopy(record, extensions) && !sharesApprovedOrigin(record, extensions)) return null;
  return addedSince(declaredSet(record.manifest), extensions.approvedPermissions?.[record.id]);
}

/** Oldest first, then by id, so the order is stable. */
function byAge(a: ApprovalFacts, b: ApprovalFacts): number {
  return a.since.localeCompare(b.since) || a.id.localeCompare(b.id);
}

/**
 * Every waiting copy, and every put-off copy, with their history facts.
 *
 * @param source - The extension manager.
 */
async function readCopies(source: ApprovalQueueSource): Promise<{
  pending: ApprovalFacts[];
  putOff: ApprovalFacts[];
  records: Map<string, ExtensionRecord>;
}> {
  const extensions = configManager.get('extensions');
  const records = await presentExtensionCopies(source.listRecords());
  const byId = new Map(records.map((record) => [record.id, record]));
  const lookup: AppLookup = (id) => byId.get(id);
  const describe = (predicate: (record: ExtensionRecord) => boolean) =>
    Promise.all(
      records.filter(predicate).map((record) => describeCopy(record, source.dorkHome, lookup))
    );
  const [pending, putOff] = await Promise.all([
    describe((record) => isPendingApproval(record, extensions)),
    describe((record) => isPutOff(record, extensions)),
  ]);
  // Only a copy still waiting needs its first sighting remembered.
  const waitingKeys = new Set(pending.map(conditionKey));
  for (const key of firstSeen.keys()) if (!waitingKeys.has(key)) firstSeen.delete(key);
  return { pending: pending.sort(byAge), putOff, records: byId };
}

/**
 * Every installed extension waiting for a person to let it run, oldest first.
 * What `GET /api/extensions/pending-approvals` answers with.
 *
 * Async where the spec sketch is sync: the source line reads the carrying
 * plugin's install records from disk.
 *
 * @param source - The extension manager.
 * @param options - `forPerson: false` (an agent asking) leaves out every
 *   absolute path and home folder: the copy's `path`, and the location in a
 *   direct copy's source line.
 */
export async function listPendingExtensionApprovals(
  source: ApprovalQueueSource,
  options: { forPerson: boolean } = { forPerson: true }
): Promise<PendingExtensionApproval[]> {
  const { pending } = await readCopies(source);
  return pending.map(({ addedNouns: _addedNouns, path: copyPath, ...approval }) =>
    options.forPerson
      ? { ...approval, path: copyPath }
      : {
          ...approval,
          sourceLabel: approval.plugin ? approval.sourceLabel : 'added directly',
        }
  );
}

/**
 * The notification payload for one copy.
 *
 * @param facts - The copy.
 * @param answer - How the person answered, on the resolution edge only.
 */
function payloadOf(
  facts: ApprovalFacts,
  answer?: 'approved' | 'dismissed'
): NotificationPayload<'extension.approval'> {
  return {
    id: facts.id,
    name: facts.name,
    version: facts.version,
    path: facts.path,
    plugin: facts.plugin,
    sourceLabel: facts.sourceLabel,
    why: facts.why,
    runsInServer: facts.runsInServer,
    adds: facts.adds,
    added: facts.addedNouns,
    updatedFrom: facts.updatedFrom,
    ...(answer ? { answer } : {}),
  };
}

/** How one waiting copy stopped waiting. */
type Ending = 'approved' | 'dismissed' | 'cancelled';

/**
 * Whether the record on disk is still exactly this copy.
 *
 * @param facts - The copy as it was seen.
 * @param current - The record with that id now, if any.
 */
function isSameCopy(
  facts: ApprovalFacts,
  current: ExtensionRecord | undefined
): current is ExtensionRecord {
  return (
    current !== undefined &&
    path.resolve(current.path) === facts.path &&
    (current.sourcePlugin ?? null) === facts.plugin &&
    current.manifest.version === facts.version
  );
}

/**
 * Why a copy that was waiting is not waiting any more.
 *
 * @param facts - The copy as it was while it waited.
 * @param current - The record with that id now, if any.
 */
function endingOf(facts: ApprovalFacts, current: ExtensionRecord | undefined): Ending {
  if (!isSameCopy(facts, current)) return 'cancelled';
  const extensions = configManager.get('extensions');
  if (isFullyAllowed(current, extensions)) return 'approved';
  if (isDismissedCopy(current, extensions)) return 'dismissed';
  return 'cancelled';
}

/**
 * Turns every change to the waiting set into its standing edges: a new copy
 * raises one `extension.approval`, a copy that left resolves it, and a put-off
 * copy that is turned on later records that it was.
 *
 * Diffs by copy identity (`id`, `path`, `plugin`, `version`), so a re-scan that
 * finds the same set says nothing twice, and a waiting copy that updates in
 * place is one condition ending and a new one starting.
 */
export class ExtensionApprovalQueue {
  private previous = new Map<string, ApprovalFacts>();
  private previousPutOff = new Map<string, ApprovalFacts>();
  private running: Promise<void> = Promise.resolve();

  constructor(private readonly source: ApprovalQueueSource) {}

  /**
   * Re-read the waiting set and emit what changed. Runs one at a time, in call
   * order, so two quick changes cannot interleave their diffs. Never rejects.
   *
   * @param options - `announce: false` learns the current set without raising
   *   anything, for the first pass after a restart.
   */
  sync(options: { announce: boolean } = { announce: true }): Promise<void> {
    this.running = this.running.then(
      () => this.syncOnce(options.announce),
      () => this.syncOnce(options.announce)
    );
    return this.running;
  }

  /** The body of {@link sync}. */
  private async syncOnce(announce: boolean): Promise<void> {
    try {
      const { pending, putOff, records } = await readCopies(this.source);
      const next = new Map(pending.map((facts) => [conditionKey(facts), facts]));
      const nextPutOff = new Map(putOff.map((facts) => [conditionKey(facts), facts]));

      for (const [key, facts] of this.previous) {
        if (next.has(key)) continue;
        this.end(facts, endingOf(facts, records.get(facts.id)));
      }
      // A copy the person put off, now turned on — from the inbox's history
      // row, or from Settings. Its question was already answered "not now", so
      // this is a second answer, and the history has to say so.
      for (const [key, facts] of this.previousPutOff) {
        if (nextPutOff.has(key) || next.has(key)) continue;
        if (endingOf(facts, records.get(facts.id)) === 'approved') this.end(facts, 'approved');
      }
      if (announce) {
        for (const [key, facts] of next) {
          if (this.previous.has(key)) continue;
          raiseStanding('extension.approval', payloadOf(facts));
        }
      }
      this.previous = next;
      this.previousPutOff = nextPutOff;
    } catch (err) {
      logger.warn('[Extensions] Could not update the extensions waiting for approval', err);
    }
  }

  /**
   * Resolve one copy's condition. An answer writes its history row; a copy that
   * vanished only disarms and retires, because nobody answered anything.
   */
  private end(facts: ApprovalFacts, ending: Ending): void {
    if (ending === 'cancelled') {
      const subjectKey = notificationEntry('extension.approval').dedupeKey(payloadOf(facts));
      cancelEscalationByKey(subjectKey);
      broadcastStandingResolved('extension.approval', subjectKey);
      return;
    }
    void resolveStanding('extension.approval', payloadOf(facts, ending), { outcome: ending });
  }
}

/**
 * Start the live source: learn the current waiting set without announcing it
 * (a restart is not news), then follow every change the extension manager
 * reports. Called once by the composition root.
 *
 * @param source - The extension manager.
 * @returns The queue and a function that stops following changes.
 */
export function startExtensionApprovalQueue(source: ApprovalQueueSource): {
  queue: ExtensionApprovalQueue;
  stop: () => void;
} {
  const queue = new ExtensionApprovalQueue(source);
  void queue.sync({ announce: false });
  const stop = source.onChange(() => {
    void queue.sync();
  });
  return { queue, stop };
}
