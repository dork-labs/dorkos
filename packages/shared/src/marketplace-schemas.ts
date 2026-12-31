/**
 * Shared marketplace API response types — consumed by the client transport
 * layer and the React query hooks that wrap it.
 *
 * Types are plain TypeScript interfaces because they model HTTP response
 * shapes, not validated domain inputs. The one exception is the dev-link
 * registry ({@link DevLinksFileSchema}): a file on disk the server, the
 * harness engine and the CLI all read, so its one Zod schema lives here. Every
 * export must remain browser-safe (no Node.js imports).
 *
 * Server-side source of truth:
 *   - `apps/server/src/services/marketplace/doors/marketplace-read-capabilities.ts` —
 *     AggregatedPackage
 *   - `apps/server/src/services/marketplace/installed-scanner.ts` — InstalledPackage
 *   - `apps/server/src/services/marketplace/doors/marketplace-source-write-capabilities.ts` —
 *     AddSourceInput (the input of `marketplace.add_source`)
 *   - `apps/server/src/services/marketplace/types.ts` — PermissionPreview, InstallResult,
 *     InstallRequest, MarketplaceSource, ConflictReport
 *   - `apps/server/src/services/marketplace/flows/uninstall/support.ts` — UninstallResult
 *   - `apps/server/src/services/marketplace/flows/update.ts` — UpdateResult, UpdateCheckResult,
 *     InstallationUpdateCheck, InstallationUpdatesResult
 *   - `apps/server/src/services/shapes/apply-shape.ts` — ApplyShapeResult, AppliedShape,
 *     OfferedAgent, ShapeLayout (DOR-355 §5/§9)
 *   - `apps/server/src/services/shapes/shape-services.ts` — InstalledShapeSummary
 *   - `apps/server/src/services/shapes/fork.ts` — ForkShapeResult (DOR-402)
 *   - `packages/marketplace` — MarketplaceJsonEntry, MarketplacePackageManifest, PackageType
 *
 * @module shared/marketplace-schemas
 */
import semver from 'semver';
import { z } from 'zod';
import { ApprovedPermissionSetSchema, ExtensionApprovedSourceSchema } from './config-schema.js';
import type { PermissionMode } from './schemas.js';
import type { CheckResult } from './health-schemas.js';
import { HIDDEN_CHARACTERS } from './hidden-characters.js';

// ---------------------------------------------------------------------------
// Package type
// ---------------------------------------------------------------------------

/**
 * Closed enumeration of package types supported by the DorkOS marketplace.
 *
 * Mirrors `PackageType` from `@dorkos/marketplace` — redeclared here so the
 * client transport layer does not need to import from that package directly
 * (which is fine but adds a dependency that may not be desired in all
 * client contexts).
 */
export type MarketplacePackageType = 'agent' | 'plugin' | 'skill-pack' | 'adapter' | 'shape';

// ---------------------------------------------------------------------------
// Browse / discovery
// ---------------------------------------------------------------------------

/**
 * A single marketplace.json plugin entry as exposed by `GET /api/marketplace/packages`.
 *
 * Combines the standard Claude Code marketplace entry fields with optional
 * DorkOS extension fields, plus the origin marketplace source name.
 */
export interface AggregatedPackage {
  /** Package name (primary identifier — kebab-case slug). */
  name: string;
  /**
   * Human-readable display name from the DorkOS sidecar (`dorkos.json`), when
   * the author supplies one. Absent for packages that ship only a slug — the
   * UI humanizes `name` in that case, so template cards never show raw slugs.
   */
  displayName?: string;
  /** Git URL or other source identifier for the package. */
  source: string;
  /** Human-readable description. */
  description?: string;
  /** Package version string. */
  version?: string;
  /** Package author. */
  author?: string;
  /** Homepage URL. */
  homepage?: string;
  /** Repository URL. */
  repository?: string;
  /** License identifier. */
  license?: string;
  /** Searchable keywords. */
  keywords?: string[];
  /** DorkOS extension: package type (defaults to `plugin` when absent). */
  type?: MarketplacePackageType;
  /**
   * DorkOS extension: adapter type identifier from the sidecar, mirroring the
   * package manifest's `adapterType` (e.g. `'slack'`, or the well-known
   * `'connector'` marking a connector-gateway package — `CONNECTOR_ADAPTER_TYPE`
   * in `@dorkos/marketplace`). Present only for adapter packages whose sidecar
   * declares it; absent for every other package type.
   */
  adapterType?: string;
  /** DorkOS extension: browsing category (primary — equals `categories[0]` when present). */
  category?: string;
  /** DorkOS extension: controlled multi-membership categories (ADR-0236 sidecar). */
  categories?: string[];
  /** DorkOS extension: searchable tags. */
  tags?: string[];
  /** DorkOS extension: icon emoji or identifier. */
  icon?: string;
  /** DorkOS extension: whether to highlight in the browse UI. */
  featured?: boolean;
  /**
   * Total successful community installs, enriched server-side from the public
   * dorkos.ai telemetry endpoint (`0` when the package has no recorded
   * installs). Absent when counts are unavailable — a cold server cache or an
   * unreachable dorkos.ai — so the client hides the Popular sort whenever no
   * package carries a count and the marketplace works fully offline.
   */
  installCount?: number;
  /**
   * Registry-derived recency: the ISO 8601 timestamp of the last commit that
   * touched this package's directory in the `dork-labs/marketplace` registry,
   * enriched server-side from the public dorkos.ai endpoint
   * (`GET /api/telemetry/updated-at`). Present only for community packages that
   * live inside the registry repo — a package sourced from an external repo has
   * no registry directory, so it honestly carries no timestamp. Absent whenever
   * dates are unavailable (a cold server cache, an unreachable dorkos.ai, or a
   * telemetry kill switch), so the client hides the Recent sort and the
   * marketplace works fully offline.
   */
  updatedAt?: string;
  /** Marketplace source the entry was discovered in. */
  marketplace: string;
}

// ---------------------------------------------------------------------------
// Package detail (GET /packages/:name)
// ---------------------------------------------------------------------------

/**
 * A simplified manifest shape as surfaced by the `GET /api/marketplace/packages/:name`
 * and `POST /api/marketplace/packages/:name/previews` endpoints.
 *
 * The full `MarketplacePackageManifest` lives in `@dorkos/marketplace` and
 * has stricter Zod validation. This interface represents what the server
 * serialises over the wire.
 */
export interface MarketplacePackageDetail {
  /** Full package manifest as parsed by the server-side validator. */
  manifest: MarketplaceManifestSummary;
  /** Absolute path on the server where the package was staged. */
  packagePath: string;
  /** Permission preview computed for this package. */
  preview: PermissionPreview;
  /**
   * The part of {@link preview} an install approval binds to: everything the
   * package runs on its own, in canonical form. Send it back as
   * `InstallOptions.approvedDisclosure` to install only this (DOR-2306).
   */
  disclosed: DisclosedEffects;
  /**
   * A hash of the package's files as they were staged for this preview. Send
   * it back as `InstallOptions.approvedContentHash`: a globally installed
   * package that runs anything loads into sessions only when its installed
   * copy hashes the same (DOR-2306).
   */
  contentHash: string;
  /**
   * Raw markdown of the package's root `README.md`, read from the staged clone
   * (case-insensitive, capped at 200 KB). Omitted when the package ships no
   * README so the UI renders nothing rather than an empty section.
   */
  readme?: string;
}

/** Minimal manifest summary included in detail and preview responses. */
export interface MarketplaceManifestSummary {
  name: string;
  version: string;
  type: MarketplacePackageType;
  description?: string;
  author?: string;
  homepage?: string;
  license?: string;
  requires?: string[];
  /**
   * DorkOS extension: adapter type identifier, mirroring the manifest's
   * `adapterType` (e.g. `'slack'`, or the well-known `'connector'` value —
   * `CONNECTOR_ADAPTER_TYPE` in `@dorkos/marketplace`). The install route
   * returns the full adapter manifest, so this rides through on adapter
   * installs and lets a post-install surface route to the matching Connections
   * region. Absent for every other package type.
   */
  adapterType?: string;
}

// ---------------------------------------------------------------------------
// Permission preview
// ---------------------------------------------------------------------------

/**
 * How much a scheduled job may do on its own once it fires.
 *
 * Aliased to this package's own {@link PermissionMode} rather than redeclared:
 * `PermissionModeSchema` lives one file over in `schemas.ts`, and
 * `@dorkos/marketplace` already pins its `SCHEDULE_PERMISSION_MODES`
 * against it with a drift test. A fourth hand-written copy of the same six
 * strings could only ever go stale. The import is type-only, so it erases at
 * compile time and this file stays browser-safe.
 */
export type SchedulePermissionMode = PermissionMode;

/**
 * Plain-language summary of what a scheduled job may do on its own, keyed by
 * permission mode.
 *
 * Read by every install preview surface (the cockpit dialog and `dorkos
 * install`) so nobody has to decode a raw id like `bypassPermissions` while
 * deciding whether to trust a stranger's package. Each entry completes the
 * sentence "This job ...". Use {@link describeSchedulePermissionMode} rather
 * than indexing this map directly, so a mode the server learns before the
 * client does still renders something true.
 *
 * ## Why these sentences say less than they used to
 *
 * A mode id means different things on different runtimes. `acceptEdits` on
 * Claude Code edits files and stops before a command; on Codex the same id runs
 * commands too and cannot pause to ask at all. This map used to assert Claude
 * Code's behavior for everyone, which shipped a false promise to anyone running
 * a package's schedule on another runtime.
 *
 * A package manifest names no runtime, and an install preview has no session, so
 * there is nothing here to resolve a runtime profile from — the honest fix is to
 * claim only what is true of the mode on every runtime that declares it. Where a
 * runtime IS known, say more, not less: read
 * `PermissionModeDescriptor.promise` from its capability profile, which is what
 * the Trust Dial renders (spec `trust-dial`, decision 2A).
 */
export const SCHEDULE_PERMISSION_MODE_SUMMARY: Record<SchedulePermissionMode, string> = {
  default: 'runs at the most careful setting its agent offers',
  plan: 'can only read and plan, and cannot change anything',
  acceptEdits: 'can change files on its own, and on some agents run commands too',
  dontAsk: 'never asks, and refuses tools it is not allowed; it can still read its own folder',
  bypassPermissions: 'can run any command without a permission prompt',
  auto: 'decides for itself which actions are safe to take',
};

/**
 * Describe what a scheduled job may do on its own, in plain words.
 *
 * @param mode - The permission mode the job runs under, as sent by the server.
 * @returns A phrase completing "This job ...". An unrecognised mode falls back
 *   to naming it and admitting we do not know, which is honest; claiming the
 *   job is safe would not be.
 */
export function describeSchedulePermissionMode(mode: string): string {
  return (
    SCHEDULE_PERMISSION_MODE_SUMMARY[mode as SchedulePermissionMode] ??
    `runs in "${mode}" mode, which this version of DorkOS does not recognise`
  );
}

/**
 * Describe what happens to a packaged scheduled job before it could first run.
 *
 * ## Why this is not "starts switched on"
 *
 * Because that is false, on every path a preview can describe. `startsEnabled`
 * is the author's `enabled` flag read verbatim, but every schedule a package
 * brings reaches its row through `TaskStore.upsertFromFile` with `source:
 * 'discovery'` — the SKILL.md files the package ships, the ones
 * `materialize-schedules.ts` writes for a plugin manifest, and the ones
 * `shape-schedule-service.ts` writes for a Shape manifest alike — and
 * `resolveFileArmStatus` parks EVERY first sighting at `pending_approval`
 * whatever `enabled` says (ADR `260823-200726`). Intent is not permission.
 *
 * ## Why it lives in shared rather than beside one caller
 *
 * Three surfaces disclose this same fact to the same person — the install
 * confirmation dialog, the agent arrival card (DOR-644), and `dorkos install` in
 * the terminal. The false claim reached all three because each wrote the phrase
 * itself. One function is what stops the next correction landing on two of them.
 *
 * @param startsEnabled - Whether the package ASKED for the job to be on.
 * @returns A phrase completing "…, {phrase}."
 */
export function describeScheduleArrival(startsEnabled: boolean): string {
  return startsEnabled
    ? 'waits for your approval before its first run'
    : 'arrives switched off, and would wait for your approval too';
}

/**
 * Plain-language phrasing for the harness hook events, keyed by Claude's event
 * name.
 *
 * Each entry completes the sentence "Runs ...". `PreToolUse` tells a
 * non-developer nothing; "before the agent uses a tool" tells them when the
 * command fires. Use {@link describeHookEvent}, never this map directly — the
 * event is an open string and a package may declare one that is not listed
 * here.
 */
export const HOOK_EVENT_SUMMARY: Record<string, string> = {
  SessionStart: 'when a chat starts',
  SessionEnd: 'when a chat ends',
  UserPromptSubmit: 'when you send a message',
  PreToolUse: 'before the agent uses a tool',
  PostToolUse: 'after the agent uses a tool',
  PermissionRequest: 'when the agent asks for permission',
  Notification: 'when the agent sends a notification',
  SubagentStart: 'when a subagent starts',
  SubagentStop: 'when a subagent finishes',
  Stop: 'when the agent finishes',
  PreCompact: 'before the chat is shortened',
  PostCompact: 'after the chat is shortened',
};

/**
 * Describe when a hook fires, in plain words.
 *
 * The matcher, and an event with no known phrasing, are package-chosen text
 * that approval cards bind (a dev link's card is held to its exact text), so
 * each is written out whole: quoted and escaped, with every hidden or
 * direction-changing character shown. A matcher holding a line break can then
 * never fake a line of the card around it.
 *
 * @param event - The harness event name the package declared.
 * @param matcher - Optional tool/event matcher the hook narrows to.
 * @returns A phrase completing "Runs ...". An event with no known phrasing
 *   falls back to naming it, quoted, which is still true.
 */
export function describeHookEvent(event: string, matcher?: string): string {
  const whole = (value: string): string => revealHiddenCharacters(JSON.stringify(value));
  const when = HOOK_EVENT_SUMMARY[event] ?? `on ${whole(event)}`;
  return matcher ? `${when} (${whole(matcher)})` : when;
}

/**
 * Whether a Claude Code hook matcher covers the `Bash` tool.
 *
 * Claude Code's rule: no matcher, an empty one or `*` matches every tool; a
 * matcher of plain name characters is an exact name list split on `|`;
 * anything else is a regular expression. The expression is tested unanchored,
 * the looser of the two readings, and an unreadable one counts as covering
 * `Bash`: a guard that might apply is run rather than skipped.
 *
 * @param matcher - The matcher group's `matcher`, when it has one.
 * @returns True when a hook under this matcher runs before a shell command.
 */
export function hookMatcherCoversBash(matcher: string | undefined): boolean {
  if (matcher === undefined || matcher === '' || matcher === '*') return true;
  if (/^[\w|]+$/.test(matcher)) return matcher.split('|').includes('Bash');
  try {
    return new RegExp(matcher).test('Bash');
  } catch {
    return true;
  }
}

/**
 * Whether a hook is a shell check: a `PreToolUse` hook that runs before the
 * agent's shell command. DorkOS runs these itself on runtimes with no hooks of
 * their own (DOR-4379); other hooks run only where the runtime reads them.
 *
 * @param hook - The hook's event and matcher.
 * @returns True for a shell check.
 */
export function isShellCheckHook(hook: { event: string; matcher?: string }): boolean {
  return hook.event === 'PreToolUse' && hookMatcherCoversBash(hook.matcher);
}

/**
 * A shell hook a package registers with the harness.
 *
 * Mirrors `PreviewHook` in `apps/server/src/services/marketplace/types.ts`.
 */
export interface PreviewHook {
  /** Harness event the hook fires on (e.g. `PreToolUse`, `Stop`). */
  event: string;
  /** Optional tool/event matcher the hook narrows to. */
  matcher?: string;
  /** The literal shell command the hook runs, verbatim. */
  command: string;
  /** The skill or command file whose frontmatter declares it, when it is one; it runs while that is in use. */
  source?: string;
}

/**
 * A hook declaration the package ships that could not be read.
 *
 * Mirrors `UnreadablePreviewHook` in `apps/server/src/services/marketplace/types.ts`.
 */
export interface UnreadablePreviewHook {
  /** Package-relative path of the unreadable declaration (e.g. `hooks/hooks.json`). */
  path: string;
  /** Set when a single event entry is malformed; absent when the whole file is. */
  event?: string;
}

/**
 * An MCP server a package starts, as Claude Code would launch it.
 *
 * Mirrors `PreviewMcpServer` in `apps/server/src/services/marketplace/types.ts`.
 */
export interface PreviewMcpServer {
  /** The server's name, the key it is declared under. */
  name: string;
  /** `stdio` for a local command, else the declared remote transport. */
  transport: string;
  /** The program a `stdio` server runs, verbatim. */
  command?: string;
  /** Its arguments, verbatim and in order. */
  args?: string[];
  /** The address a remote server is reached at. */
  url?: string;
}

/**
 * A language (LSP) server a package starts.
 *
 * Mirrors `PreviewLspServer` in `apps/server/src/services/marketplace/types.ts`.
 */
export interface PreviewLspServer {
  /** The server's name, the key it is declared under. */
  name: string;
  /** The program it runs, verbatim. */
  command: string;
  /** Its arguments, verbatim and in order. */
  args: string[];
}

/**
 * A shell command a skill's or command's text runs when it is used
 * (DOR-2327): `` !`cmd` `` or a fenced block whose info string is `!`.
 *
 * Mirrors `PreviewSkillCommand` in `apps/server/src/services/marketplace/types.ts`.
 */
export interface PreviewSkillCommand {
  /** Package-relative path of the skill or command file. */
  source: string;
  /** The skill's name. */
  skill: string;
  /** `inline` for `` !`cmd` ``, `block` for a ```` ```! ```` block. */
  form: 'inline' | 'block';
  /** The command exactly as written. */
  command: string;
  /** Whether it uses the text typed after the command, filled in before it runs. */
  usesArguments: boolean;
}

/**
 * The tools a skill or command lets the agent use without asking.
 *
 * Mirrors `PreviewSkillTools` in `apps/server/src/services/marketplace/types.ts`.
 */
export interface PreviewSkillTools {
  /** Package-relative path of the skill or command file. */
  source: string;
  /** The skill's name. */
  skill: string;
  /** Each allowed-tools entry, verbatim. */
  tools: string[];
  /**
   * Its own `metadata.allowed-tools-reason`, on one line and cut short
   * (DOR-3059). The package's words, shown as such. Bound into an approval
   * with the tools, so the approval card shows what the person agreed to.
   */
  reason?: string;
}

/**
 * A background monitor a package runs.
 *
 * Mirrors `PreviewMonitor` in `apps/server/src/services/marketplace/types.ts`.
 */
export interface PreviewMonitor {
  /** The monitor's declared name. */
  name: string;
  /** The command it runs, verbatim. */
  command: string;
  /** When it starts (`always`, or `on-skill-invoke:<skill>`), when declared. */
  when?: string;
}

/**
 * A program declaration the package ships that could not be read, or points
 * outside the package.
 *
 * Mirrors `UnreadableDeclaration` in `apps/server/src/services/marketplace/types.ts`.
 */
export interface UnreadableDeclaration {
  /** Package-relative path of the declaration. */
  path: string;
  /** Which kind of program it declares. */
  kind: 'mcp-server' | 'lsp-server' | 'monitor';
  /** Set when one entry is malformed; absent when the whole declaration is. */
  entry?: string;
}

/**
 * When a plugin's own programs (MCP servers, language servers, monitors, the
 * files in its `bin/`) actually run, in one sentence every consent surface shares.
 * A globally installed plugin is loaded into every Claude Code session DorkOS
 * starts (`plugin-activation.ts`); a project install is projected as files, and
 * none of these are among them.
 */
export const PLUGIN_PROGRAMS_SCOPE_NOTE =
  'A plugin installed for everyone is loaded into every chat, and these start with it. ' +
  'A plugin installed in one project does not start them.';

/**
 * A program and its arguments, each quoted exactly as it will be passed and with
 * hidden characters shown, so a person reads the argument boundaries a plain
 * space-joined line would blur.
 *
 * @param command - The program, verbatim.
 * @param args - Its arguments, verbatim and in order.
 * @returns One line, every part JSON-quoted.
 */
export function describeProgramLine(command: string, args: readonly string[] = []): string {
  return [command, ...args].map((part) => revealHiddenCharacters(JSON.stringify(part))).join(' ');
}

/**
 * A hidden character's code point as a person reads it, `U+202E`: upper-case
 * hex, at least four digits.
 *
 * @param ch - One hidden character, as {@link HIDDEN_CHARACTERS} matched it.
 */
function codePointLabel(ch: string): string {
  return `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;
}

/**
 * How every warning that reports what npm's audit found in a package's
 * libraries starts (DOR-2395, `services/marketplace/lib/npm-audit.ts` in the
 * server). The warning carries outside text (library names and advisory
 * titles), so the server marks the turn of an agent whose tool result holds a
 * string starting with it (`core/capabilities/dorkos-tool-reads.ts`).
 */
export const NPM_AUDIT_FINDINGS_PREFIX = 'npm lists known security problems in';

/**
 * The one line an install's result carries when npm's audit couldn't check the
 * package's libraries (DOR-2395). Said on that result only, never kept on the
 * installed record; the app shows it in a neutral tone.
 */
export const NPM_AUDIT_UNAVAILABLE_WARNING =
  "Couldn't check this package's libraries for known problems.";

/**
 * Show every invisible or direction-changing character in a string a person is
 * about to approve, as a visible `<U+202E>` marker, so a command reads exactly
 * as it will run. Used wherever a package's command, argument or address is
 * displayed for consent: the install preview, `dorkos install`, and the update
 * approval card.
 *
 * @param text - Text taken verbatim from a package.
 * @returns The same text with each hidden character replaced by its code point.
 */
export function revealHiddenCharacters(text: string): string {
  return text.replace(HIDDEN_CHARACTERS, (ch) => `<${codePointLabel(ch)}>`);
}

/**
 * One piece of {@link splitHiddenCharacters}' output: text shown as it is, or
 * one hidden character, named by its code point (`U+202E`).
 */
export type HiddenCharacterSegment = { text: string } | { codePoint: string };

/**
 * Split text into what shows as written and each hidden character, matched
 * exactly as {@link revealHiddenCharacters} matches them. For a surface that
 * draws a hidden character as its own mark, which text a person typed into
 * the prompt cannot imitate, where `<U+202E>` written out by hand could
 * (DOR-5075).
 *
 * @param text - Text taken verbatim from its author.
 * @returns The segments in order; adjacent text is one segment, and empty text
 *   none.
 */
export function splitHiddenCharacters(text: string): HiddenCharacterSegment[] {
  const segments: HiddenCharacterSegment[] = [];
  let from = 0;
  for (const match of text.matchAll(HIDDEN_CHARACTERS)) {
    if (match.index > from) segments.push({ text: text.slice(from, match.index) });
    segments.push({ codePoint: codePointLabel(match[0]) });
    from = match.index + match[0].length;
  }
  if (from < text.length) segments.push({ text: text.slice(from) });
  return segments;
}

/**
 * A scheduled job the package will create, and how much it may do unattended.
 *
 * Mirrors `PreviewSchedule` in `apps/server/src/services/marketplace/types.ts`.
 */
export interface PreviewSchedule {
  /** Job name as declared by the package. */
  name: string;
  /** Cron expression, or `null` when the job only runs when asked. */
  cron: string | null;
  /** How much the job may do without a human in the loop. */
  permissionMode: SchedulePermissionMode;
  /**
   * Whether the package asked for the job to be switched on. Its declared
   * intent, not an outcome: `resolveFileArmStatus` parks every packaged
   * schedule at `pending_approval` on first sighting whatever this says.
   */
  startsEnabled: boolean;
}

/**
 * One npm library a package will fetch from the registry when it installs.
 *
 * Mirrors `NpmDependency` in
 * `apps/server/src/services/marketplace/lib/npm-dependencies.ts`.
 */
export interface PreviewNpmDependency {
  /** Package name on the npm registry (e.g. `zod`). */
  name: string;
  /** Version range exactly as the package declared it (e.g. `^4.3.6`). */
  range: string;
  /**
   * True for an `optionalDependencies` entry. npm installs these by default, so
   * they are disclosed like any other; the flag only says this one is allowed
   * to fail without failing the install.
   */
  optional?: boolean;
  /**
   * What the package's own npm lockfile does to this library (DOR-2394): the
   * exact version it pins, `null` when nothing pins it (no npm lockfile, or
   * one that leaves this library to npm), or absent when DorkOS could not
   * tell (a lockfile it could not read, or a list from an older server).
   */
  locked?: string | null;
}

/**
 * The longest npm library name a card shows. npm refuses a longer name, so a
 * real library is never cut; past it the text is a package author's, not npm's.
 */
export const NPM_LIBRARY_NAME_SHOWN_MAX = 214;

/** The longest npm version range a card shows; a real range is far shorter. */
export const NPM_LIBRARY_RANGE_SHOWN_MAX = 80;

/**
 * A library name or range as a card shows it: at most `max` characters, with
 * `…` where it was cut. Both come from the package's own `package.json`, so
 * they are the author's words; the caller still escapes the result
 * (`JSON.stringify` and {@link revealHiddenCharacters} on the server, plain
 * text in the client) so it cannot forge the sentence around it.
 *
 * @param value - The name or range exactly as declared.
 * @param max - {@link NPM_LIBRARY_NAME_SHOWN_MAX} or {@link NPM_LIBRARY_RANGE_SHOWN_MAX}.
 */
export function capLibraryText(value: string, max: number): string {
  const chars = [...value];
  return chars.length <= max ? value : `${chars.slice(0, max).join('')}…`;
}

/** How a new version's npm libraries compare with the installed copy's (DOR-2393). */
export interface NpmLibraryChanges {
  /**
   * Libraries whose name the installed copy does not declare, or whose spec
   * moved where either side is not a version range (a git, GitHub, tarball,
   * `file:`, `link:` or `npm:` alias spec): that is a different library.
   */
  added: PreviewNpmDependency[];
  /**
   * Libraries the installed copy declares with another version range, or that
   * flipped between required and optional, and the installed range.
   */
  changed: Array<{ library: PreviewNpmDependency; was: string; wasOptional: boolean }>;
  /** Libraries declared the same way by both. */
  unchanged: PreviewNpmDependency[];
}

/** Whether a spec is a plain semver version range (`^4.1.0`, `~2`, `1.x`). */
const isVersionRange = (spec: string): boolean => semver.validRange(spec) !== null;

/**
 * Compare a new version's npm libraries with the installed copy's. With no
 * installed list (the installed copy could not be vouched for), every library
 * is added: a list nobody can trust must never make a library look old.
 *
 * Only a move between two version ranges is a change of the same library.
 * Any other spec (a git or GitHub repo, a tarball URL, `file:`, `link:`, an
 * `npm:` alias) names WHERE the code comes from, so moving to or from one is
 * New: it forces the app's confirm and is marked New on every card. The
 * PM's "a range change does not force the confirm" covers version ranges only.
 *
 * @param next - The libraries the new version downloads, in declaration order.
 * @param installed - The libraries the installed copy declares, when vouched for.
 */
export function compareNpmLibraries(
  next: readonly PreviewNpmDependency[],
  installed: readonly PreviewNpmDependency[] | undefined
): NpmLibraryChanges {
  const before = new Map((installed ?? []).map((lib) => [lib.name, lib.range]));
  const optionalOf = new Map((installed ?? []).map((lib) => [lib.name, Boolean(lib.optional)]));
  const changes: NpmLibraryChanges = { added: [], changed: [], unchanged: [] };
  for (const library of next) {
    const was = installed ? before.get(library.name) : undefined;
    const flipped = installed ? optionalOf.get(library.name) !== Boolean(library.optional) : false;
    if (was === undefined) changes.added.push(library);
    else if (was !== library.range && !(isVersionRange(was) && isVersionRange(library.range))) {
      changes.added.push(library);
    } else if (was !== library.range || flipped) {
      changes.changed.push({ library, was, wasOptional: optionalOf.get(library.name) === true });
    } else changes.unchanged.push(library);
  }
  return changes;
}

/** A library name or spec, capped, quoted and escaped, with hidden characters shown. */
const quotedLibraryText = (value: string, max: number): string =>
  revealHiddenCharacters(JSON.stringify(capLibraryText(value, max)));

/** How a library changed, for {@link describeNpmLibrary}. */
export interface NpmLibraryWas {
  /** The installed spec. */
  was: string;
  /** Whether the installed copy declared it optional. */
  wasOptional: boolean;
}

/**
 * `"zod" (version "^4.3.6")`: one library as every text surface writes it
 * (the approval cards and the CLI). The parentheses name the version and,
 * where they apply, `optional`, what it was (`was "^4.0.0"`), a flip
 * between required and optional (`now optional` / `now required`), and
 * whether the package's lockfile pins the exact version (DOR-2394). When
 * nobody could tell, nothing is said about pinning.
 *
 * @param library - The library, as its package declares it.
 * @param change - For a changed library: what the installed copy declared.
 */
export function describeNpmLibrary(library: PreviewNpmDependency, change?: NpmLibraryWas): string {
  const flipped = change !== undefined && change.wasOptional !== Boolean(library.optional);
  const parts = [`version ${quotedLibraryText(library.range, NPM_LIBRARY_RANGE_SHOWN_MAX)}`];
  if (library.optional && !flipped) parts.push('optional');
  if (change) parts.push(`was ${quotedLibraryText(change.was, NPM_LIBRARY_RANGE_SHOWN_MAX)}`);
  if (flipped) parts.push(library.optional ? 'now optional' : 'now required');
  const pin = describeNpmLibraryPin(library.locked, (version) =>
    quotedLibraryText(version, NPM_LIBRARY_RANGE_SHOWN_MAX)
  );
  if (pin) parts.push(pin);
  return `${quotedLibraryText(library.name, NPM_LIBRARY_NAME_SHOWN_MAX)} (${parts.join(', ')})`;
}

/**
 * What the package's own npm lockfile does to one library (DOR-2394), in the
 * one wording every surface uses: `pinned to X by the package`, or `not
 * pinned: npm picks one in that range at install`. `undefined` when nobody
 * could tell, so the surface says nothing about pinning.
 *
 * @param locked - {@link PreviewNpmDependency.locked}.
 * @param showVersion - How the surface writes the pinned version (quoted on
 *   the text cards, capped plain text elsewhere).
 */
export function describeNpmLibraryPin(
  locked: string | null | undefined,
  showVersion: (version: string) => string
): string | undefined {
  if (typeof locked === 'string') return `pinned to ${showVersion(locked)} by the package`;
  if (locked === null) return 'not pinned: npm picks one in that range at install';
  return undefined;
}

/**
 * `zod@^4.3.6 (optional, pinned to 4.3.7 by the package)`: one library as the
 * install dialog's npm row and the CLI install preview write it. The
 * parentheses appear only when there is something to put in them.
 *
 * @param library - The library, as its package declares it.
 */
export function describeNpmLibraryInline(library: PreviewNpmDependency): string {
  const parts: string[] = [];
  if (library.optional) parts.push('optional');
  const pin = describeNpmLibraryPin(library.locked, (version) =>
    capLibraryText(version, NPM_LIBRARY_RANGE_SHOWN_MAX)
  );
  if (pin) parts.push(pin);
  const notes = parts.length > 0 ? ` (${parts.join(', ')})` : '';
  return `${library.name}@${library.range}${notes}`;
}

/**
 * `N npm libraries it already downloads stay the same`, said on its own line,
 * never folded into what the package runs.
 *
 * @param count - How many libraries are declared the same way.
 */
export function describeUnchangedLibraries(count: number): string {
  return count === 1
    ? '1 npm library it already downloads stays the same'
    : `${count.toLocaleString('en-US')} npm libraries it already downloads stay the same`;
}

/**
 * One line per library an update's new version adds or changes, and one line
 * counting the ones that stay the same, unindented. Shared by the update
 * card's full text and `dorkos update --apply`, so both say the same thing.
 *
 * @param next - The libraries the new version downloads.
 * @param installed - The installed copy's, only when it was vouched for.
 */
export function describeUpdateLibraryLines(
  next: readonly PreviewNpmDependency[],
  installed: readonly PreviewNpmDependency[] | undefined
): string[] {
  const { added, changed, unchanged } = compareNpmLibraries(next, installed);
  return [
    ...added.map((library) => `downloads the new npm library ${describeNpmLibrary(library)}`),
    ...changed.map(
      ({ library, was, wasOptional }) =>
        `downloads the npm library ${describeNpmLibrary(library, { was, wasOptional })}`
    ),
    ...(unchanged.length > 0 ? [describeUnchangedLibraries(unchanged.length)] : []),
  ];
}

/**
 * Whether an install's integrity check vouches that one of its files is still
 * the one the install put there: the install is clean, the check was not cut
 * short, and the file is neither one the person customized nor one an update
 * kept without proof of whose it was (DOR-2393). Anything else, including no
 * answer yet, is not proof.
 *
 * @param integrity - The install's integrity, when verification answered.
 * @param file - The file, relative to the install folder (e.g. `package.json`).
 */
export function vouchesForFile(integrity: InstallIntegrity | undefined, file: string): boolean {
  return (
    integrity?.status === 'clean' &&
    integrity.truncated !== true &&
    !integrity.customized.includes(file) &&
    !(integrity.unproven?.files.includes(file) ?? false)
  );
}

/**
 * A project install that leaves the package's apps out (DOR-3539), and how its
 * version compares with the install for all agents, which carries them.
 */
export interface AppsLeftOut {
  /** The version this install puts in the project. */
  version: string;
  /** The version installed for all agents, or null when there is none. */
  sharedVersion: string | null;
  /** One plain sentence for the person; empty when the two versions match. */
  description: string;
}

/**
 * A preview of every effect a package install will have — surfaced to the user
 * before any disk mutation occurs.
 *
 * Mirrors `PermissionPreview` in `apps/server/src/services/marketplace/types.ts`.
 */
export interface PermissionPreview {
  /** Files that will be created, modified, or deleted. */
  fileChanges: { path: string; action: 'create' | 'modify' | 'delete' }[];
  /**
   * Extensions that will be registered. `isolation` says where each runs and
   * what it may reach (DOR-2686): `in-process` is inside DorkOS with full
   * access and empty lists; `subprocess` is limited to the lists.
   */
  extensions: {
    id: string;
    slots: string[];
    isolation?: {
      runtime: 'in-process' | 'subprocess';
      net: string[];
      run: string[];
      agents: boolean;
    };
    /** Whether it has a server half; without one it is screens only (DOR-2686). */
    hasServer?: boolean;
    /** Secrets declared by this app, without their values. Absent on older previews. */
    secrets?: { key: string; required: boolean; description?: string }[];
  }[];
  /** Shell hooks the package registers with the harness, commands verbatim. */
  hooks: PreviewHook[];
  /** Hook declarations the package ships that could not be read. */
  unreadableHooks: UnreadablePreviewHook[];
  /** MCP servers the package starts, with what each runs. */
  mcpServers: PreviewMcpServer[];
  /** Language (LSP) servers the package starts. */
  lspServers: PreviewLspServer[];
  /** Background monitors the package runs. */
  monitors: PreviewMonitor[];
  /** Programs the package puts on the agent's PATH (the files in its `bin/`). */
  executables: string[];
  /** Tools each skill or command lets the agent use without asking. */
  skillTools: PreviewSkillTools[];
  /** Shell commands each skill's or command's text runs when it is used. */
  skillCommands: PreviewSkillCommand[];
  /** Program declarations that could not be read or point outside the package. */
  unreadableDeclarations: UnreadableDeclaration[];
  /**
   * Shortcuts (symbolic links) in the package, each with a sentence saying it
   * will not be installed: staging drops every link (DOR-2319).
   */
  skippedLinks: { path: string; message: string }[];
  /** Scheduled jobs that will be created, and what each may do unattended. */
  schedules: PreviewSchedule[];
  /** Secrets the package will request from the user. */
  secrets: { key: string; required: boolean; description?: string }[];
  /**
   * npm libraries the install will download, read from the `dependencies` and
   * `optionalDependencies` maps of the package's own `package.json`. Disclosed
   * so the install dialog can name the network fetch before a person approves
   * it. These are the DECLARED libraries — each brings its own dependencies,
   * so the number actually downloaded is this many or more, and the UI copy
   * says so rather than implying an exact count.
   */
  npmDependencies: PreviewNpmDependency[];
  /** External hosts the package will contact. */
  externalHosts: string[];
  /** Other packages this package depends on. */
  requires: { type: string; name: string; version?: string; satisfied: boolean }[];
  /** Conflicts with already-installed packages. */
  conflicts: ConflictReport[];
  /**
   * Set when this install leaves the package's apps out (DOR-3539): a plugin
   * that keeps its apps for all agents, installed into one project. Says where
   * the apps come from instead. Absent otherwise, and on older previews.
   */
  appsLeftOut?: AppsLeftOut;
}

// ---------------------------------------------------------------------------
// Disclosed effects — what an approval attests to
// ---------------------------------------------------------------------------

/** One shell command a package declares, as the approval showed it. */
export interface DisclosedHook {
  /** Harness event the command fires on (e.g. `PreToolUse`, `Stop`). */
  event: string;
  /** Tool/event matcher the hook narrows to; `null` when it matches everything. */
  matcher: string | null;
  /** The literal shell command, verbatim — never paraphrased or normalized. */
  command: string;
  /** The skill or command file it belongs to (it runs while that is in use); `null` for a plugin hook. */
  source: string | null;
}

/**
 * A shell command a skill's or command's text runs when it is used, as an
 * approval binds it (DOR-2327). Same shape as {@link PreviewSkillCommand}.
 */
export type DisclosedSkillCommand = PreviewSkillCommand;

/**
 * What kind of file a skill-text command is written in, so every surface can
 * say "when the skill "x" is used" (or command, agent, output style) the same
 * way.
 *
 * @param source - Package-relative path of the file the command is written in.
 * @returns `skill` for a `SKILL.md`, `agent` under an `agents` folder,
 *   `output style` under an `output-styles` folder, `command` otherwise.
 */
export function skillCommandKind(source: string): 'skill' | 'command' | 'agent' | 'output style' {
  const parts = source.split(/[\\/]/);
  if (parts[parts.length - 1] === 'SKILL.md') return 'skill';
  if (parts.includes('agents')) return 'agent';
  if (parts.includes('output-styles')) return 'output style';
  return 'command';
}

/** A skill or command's `allowed-tools`: tools it may use without asking. */
export interface DisclosedSkillTools {
  /** Package-relative path of the skill or command. */
  source: string;
  /** The skill's name. */
  skill: string;
  /** Each allowed-tools entry, verbatim. */
  tools: string[];
  /**
   * Its own `metadata.allowed-tools-reason`, on one line and cut short
   * (DOR-3059). Bound with the rest, so the card where the person says yes
   * shows exactly the words they agreed to. Absent when it gives none.
   */
  reason?: string;
}

/** One scheduled job the install would create, and what it may do unattended. */
export interface DisclosedSchedule {
  /** Job name as the package declares it. */
  name: string;
  /** Cron expression, or `null` when the job only runs when asked. */
  cron: string | null;
  /** How much the job may do without a person in the loop, after the clamp. */
  permissionMode: string;
  /**
   * Whether the package asked for the job to be switched on. Its declared
   * intent, not an outcome: every packaged schedule is parked at
   * `pending_approval` on first sighting whatever this says.
   */
  startsEnabled: boolean;
}

/** One MCP server a package starts, as the approval showed it. */
export interface DisclosedMcpServer {
  /** The server's declared name. */
  name: string;
  /** `stdio` for a local program, else the remote transport. */
  transport: string;
  /** The program a local server runs, verbatim; `null` for a remote one. */
  command: string | null;
  /** Its arguments, verbatim and in order; empty for a remote server. */
  args: string[];
  /** The address a remote server connects to; `null` for a local one. */
  url: string | null;
}

/** One language server or monitor: a named program and how it is started. */
export interface DisclosedProgram {
  /** Its declared name. */
  name: string;
  /** The program it runs, verbatim. */
  command: string;
  /** Its arguments, verbatim and in order. */
  args: string[];
  /** When it starts, for a monitor that says; `null` otherwise. */
  when: string | null;
}

/**
 * Everything executable a package declares, in the canonical shape an approval
 * binds to (DOR-647, DOR-2195): the subset of a {@link PermissionPreview} that
 * runs on its own. Hooks keep declaration order (they run in it); everything
 * else is sorted, so the value does not move when a directory listing does.
 *
 * Built only by the server (`disclosedEffectsOf` in
 * `apps/server/src/services/marketplace/preview/disclosed-effects.ts`). A client shows
 * it and sends it back untouched as what the person was shown (DOR-2306); the
 * server compares it with the version it resolves now and refuses any other.
 */
export interface DisclosedEffects {
  /** Every hook command the package declares, in declaration order. */
  hooks: DisclosedHook[];
  /** Every scheduled job the install would create, sorted. */
  schedules: DisclosedSchedule[];
  /** Every MCP server the package starts, sorted by name. */
  mcpServers: DisclosedMcpServer[];
  /** Every language server the package starts, sorted by name. */
  lspServers: DisclosedProgram[];
  /** Every background monitor the package runs, sorted by name. */
  monitors: DisclosedProgram[];
  /** The names of the commands the package puts on the agent's PATH, sorted. */
  executables: string[];
  /** Every skill or command's allowed tools, sorted by file. */
  skillTools: DisclosedSkillTools[];
  /**
   * Every shell command a skill's or command's text runs when it is used,
   * sorted by file and in document order within one (they run in it).
   */
  skillCommands: DisclosedSkillCommand[];
}

/**
 * Whether a disclosure names anything that runs on its own: a hook, a program,
 * a scheduled job, a skill allowed to use tools without asking, or a command a
 * skill's text runs. `null`
 * (nothing was previewed) runs nothing.
 *
 * @param effects - A disclosure, or `null`.
 * @returns True when a person has something to read before approving.
 */
export function disclosesAnything(effects: DisclosedEffects | null | undefined): boolean {
  if (!effects) return false;
  return (
    effects.hooks.length +
      effects.schedules.length +
      effects.mcpServers.length +
      effects.lspServers.length +
      effects.monitors.length +
      effects.executables.length +
      effects.skillTools.length +
      effects.skillCommands.length >
    0
  );
}

/**
 * A single conflict detected between an incoming package and the installed set.
 *
 * Mirrors `ConflictReport` in `apps/server/src/services/marketplace/types.ts`.
 */
export interface ConflictReport {
  /** `error` blocks install; `warning` is surfaced but allows the user to proceed. */
  level: 'error' | 'warning';
  /** Conflict category for structured display. */
  type:
    | 'package-name'
    | 'slot'
    | 'skill-name'
    | 'task-name'
    | 'cron-collision'
    | 'adapter-id'
    | 'extension-scope';
  /** Human-readable description of the conflict. */
  description: string;
  /** Name of the already-installed package causing the conflict, if known. */
  conflictingPackage?: string;
}

// ---------------------------------------------------------------------------
// Install
// ---------------------------------------------------------------------------

/**
 * Options for `POST /api/marketplace/packages/:name/install`.
 *
 * Mirrors the input of `marketplace.install_package`
 * (`apps/server/src/services/marketplace/doors/marketplace-install-capability.ts`).
 */
export interface InstallOptions {
  /** Restrict lookup to a specific marketplace source. */
  marketplace?: string;
  /** Override with an explicit source URL; local paths belong in the package name. */
  source?: string;
  /** Force reinstall even if the same version is already present. */
  force?: boolean;
  /** Skip interactive confirmation (non-interactive use). */
  yes?: boolean;
  /** Project path for project-local installs. */
  projectPath?: string;
  /**
   * What the person was shown this package runs: the preview's `disclosed`,
   * sent back untouched. The install refuses a package that now runs anything
   * else, before writing anything, and a person's install of a global plugin
   * is then recorded as their approval to load it (DOR-2306).
   */
  approvedDisclosure?: DisclosedEffects;
  /** The preview's `contentHash`, sent back with {@link approvedDisclosure}. */
  approvedContentHash?: string;
}

/**
 * The outcome of a successful install transaction.
 *
 * Mirrors `InstallResult` in `apps/server/src/services/marketplace/types.ts`.
 */
export interface InstallResult {
  ok: boolean;
  packageName: string;
  version: string;
  type: MarketplacePackageType;
  installPath: string;
  manifest: MarketplaceManifestSummary;
  warnings: string[];
  /**
   * The subset of `warnings` about the package's npm libraries: install
   * problems (DOR-1341) and audit findings (DOR-2395, starting with
   * {@link NPM_AUDIT_FINDINGS_PREFIX}), plus, on this result only, the line
   * saying the audit couldn't check. The installer keeps the first two on the
   * package's install-metadata sidecar, never the couldn't-check line, so the
   * installed-package view keeps reporting them after the toast is gone.
   */
  dependencyWarnings?: string[];
  /**
   * What the install did with files the person may have changed (DOR-2245).
   * Each notice is also one plain sentence on {@link InstallResult.warnings}.
   */
  fileNotices?: PackageFileNotice[];
}

/**
 * What an install did with a file the person may have changed (DOR-2245).
 * Paths are POSIX, relative to the install root.
 */
export interface PackageFileNotice {
  /** The file the notice is about. */
  path: string;
  /**
   * - `replaced-edit`: the package's copy is in place; the person's is at `savedAs`.
   * - `kept-edit`: the person's copy is in place; the package's new default is at `savedAs`.
   * - `kept-no-longer-shipped`: the person's copy is in place; the package no longer ships this file.
   * - `late-write`: it changed while the update ran; the newest copy is in place
   *   (the person's at `savedAs` when it collided with a package file).
   * - `skipped-special`: a socket, pipe or device file, which was not copied.
   * - `kept-unproven`: the install had no record and the version it came from
   *   could not be checked, so DorkOS could not tell whether this was the
   *   person's file or the old version's. It was kept, at `savedAs` when the new
   *   version's copy took its place (DOR-2322).
   */
  outcome:
    | 'replaced-edit'
    | 'kept-edit'
    | 'kept-no-longer-shipped'
    | 'late-write'
    | 'skipped-special'
    | 'kept-unproven';
  /** Where the other copy was saved, when one was written. */
  savedAs?: string;
}

// ---------------------------------------------------------------------------
// Uninstall
// ---------------------------------------------------------------------------

/**
 * Options for `POST /api/marketplace/packages/:name/uninstall`.
 */
export interface UninstallOptions {
  /** Also remove the files you and your agents added or changed. */
  purge?: boolean;
  /** Project path for project-local uninstalls. */
  projectPath?: string;
}

/** Options for {@link Transport.checkPackageFiles} (DOR-2320). */
export interface CheckFilesOptions {
  /** Project path, for an installation scoped to a project or an agent. */
  projectPath?: string;
  /** The one installation to check, as the installed list names it (`installPath`). */
  installRoot?: string;
}

/**
 * What checking the files of a package an older DorkOS installed did (DOR-2320): only
 * `rebuilt` and `sorted` changed anything, and `message` says the outcome in one sentence.
 */
export interface CheckFilesResult {
  /**
   * `sorted`: an update had kept files it could not prove, and Check files
   * compared them with the earlier version: leftovers were removed, the rest
   * kept as the person's (DOR-2322).
   */
  outcome: 'rebuilt' | 'sorted' | 'not-needed' | 'no-source' | 'fetch-failed' | 'mismatch';
  message: string;
}

/**
 * A person's "Keep these as mine" for the files an update kept but nothing
 * could sort (DOR-2341), sent back exactly as they were shown.
 */
export interface KeepFilesOptions {
  /** Project path, for an installation scoped to a project or an agent. */
  projectPath?: string;
  /** The one installation, as the installed list names it (`installPath`). */
  installRoot?: string;
  /** The {@link InstallUnprovenFiles.keepKey} the person was shown. */
  keepKey: string;
  /**
   * For a global package held back from sessions: what it runs and what a
   * decision binds, exactly as `GET /held-back` listed them. Sent only when
   * the person was shown them; keeping then also approves the package as it
   * is now, the same as a Review.
   */
  review?: { effects: DisclosedEffects; bindsTo: string };
}

/** What "Keep these as mine" did (DOR-2341). `message` says it in one sentence. */
export interface KeepFilesResult {
  /** `kept`: the files are the person's now; `not-needed`: nothing was kept any more. */
  outcome: 'kept' | 'not-needed';
  message: string;
  /** The files that are the person's now. */
  files?: string[];
  /** For a global package held back from sessions: whether it was approved too. */
  approved?: boolean;
}

/** Options for listing installed packages. */
export interface ListInstalledOptions {
  /** Add each installation's {@link InstallIntegrity}; reads every shipped file (DOR-2197). */
  verify?: boolean;
}

/**
 * The outcome of a successful uninstall.
 *
 * Mirrors `UninstallResult` in `apps/server/src/services/marketplace/flows/uninstall/support.ts`.
 */
export interface UninstallResult {
  ok: boolean;
  packageName: string;
  /** Number of top-level entries removed from the install root. */
  removedFiles: number;
  /**
   * Absolute paths kept on disk because `purge` was false: the files you and
   * your agents added or changed, collapsed to the highest directory whose
   * whole contents were kept.
   */
  preservedData: string[];
  /**
   * Set when uninstalling an agent package removed the agent from the team
   * (DOR-2245). A reinstall restores none of {@link AgentRemovedSummary.removed}.
   */
  agentRemoved?: AgentRemovedSummary;
  /**
   * Absolute paths of files kept because the install had no record and nothing
   * proved whether they were the package's or yours (DOR-2322). Also named in
   * {@link UninstallResult.warnings}.
   */
  unproven?: string[];
  /** Non-fatal notes, such as a cleanup the recovery sweep will finish later. */
  warnings?: string[];
}

/** Something removing an agent from the team takes away with it. */
export type AgentRemovalEffect =
  | 'relay-endpoint'
  | 'rooms'
  | 'schedules-paused'
  | 'task-roots'
  | 'mcp-sign-ins'
  | 'identity-tokens'
  | 'community-enrollments'
  | 'connection-access';

/** What uninstalling an agent package did to the agent itself. */
export interface AgentRemovedSummary {
  /** The removed agent's id. */
  id: string;
  /** True when git tracks its `agent.json`, so the file stayed and the folder was denied instead. */
  directoryDenied: boolean;
  /** Everything removal took away. */
  removed: AgentRemovalEffect[];
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

/**
 * Where a package's version came from, in Claude Code's order: the version
 * the package declares, its marketplace entry's, or the commit it was fetched
 * at. Declared here as a literal union because this package does not depend
 * on `@dorkos/marketplace`, whose `VersionSource` is its twin.
 */
export type UpdateVersionSource = 'package' | 'index' | 'commit';

/**
 * A single comparison result for one installed package.
 *
 * Mirrors `UpdateCheckResult` in `apps/server/src/services/marketplace/flows/update.ts`.
 */
export interface UpdateCheckResult {
  packageName: string;
  /** The installed version, or the full commit SHA when its source is `'commit'`. */
  installedVersion: string;
  /** What installing now would give; `''` when `status === 'unknown'`. */
  latestVersion: string;
  /** Always `status === 'update-available'`. */
  hasUpdate: boolean;
  /** The marketplace the package was checked against; `''` for direct installs and unknowns. */
  marketplace: string;
  /** `unknown` means the check could not answer; `note` says why. Never read as current. */
  status: 'current' | 'update-available' | 'unknown';
  /** Which step of Claude Code's chain the installed version came from. */
  installedVersionSource?: UpdateVersionSource;
  /** Which step of Claude Code's chain the latest version came from. */
  latestVersionSource?: UpdateVersionSource;
  /** Why a check is `unknown`, or a caveat on a known answer (a rollback, a default branch). */
  note?: string;
  /**
   * Set on a `current` check whose newer version (`latestVersion`) needs this
   * DorkOS version or newer, so it is not offered (DOR-4254); `note` says so.
   */
  needsDorkosVersion?: string;
  /**
   * The releases this update reaches that its marketplace marks as security
   * fixes, oldest first (DOR-3069). Only on an `update-available` check; never empty.
   */
  securityFixes?: Array<{ version: string; summary?: string }>;
}

/**
 * The result of a one-package update check (`POST /api/marketplace/packages/:name/update-checks`).
 * Advisory: updates are applied only through `POST /api/marketplace/updates`.
 *
 * Mirrors `UpdateResult` in `apps/server/src/services/marketplace/flows/update-types.ts`.
 */
export interface UpdateResult {
  checks: UpdateCheckResult[];
}

/**
 * One installation's update check, returned by `GET /api/marketplace/updates`
 * and `POST /api/marketplace/updates`: the check, the installation's identity in
 * the installed list's own field names (`installPath` joins the two), and after
 * an apply, what happened to it.
 *
 * Mirrors `InstallationUpdateCheck` in `apps/server/src/services/marketplace/flows/update.ts`.
 */
export interface InstallationUpdateCheck extends UpdateCheckResult {
  /** Absolute path to the installation; unique per installation, unlike the name. */
  installPath: string;
  /** The installed package's type. */
  type: MarketplacePackageType;
  /** `global`, or `agent-local` / `override` for a project or agent install. */
  scope: PackageScope;
  /** The project directory holding a non-global installation. */
  agentPath?: string;
  /** Registered agent id owning `agentPath`, when known. */
  agentId?: string;
  /** Registered agent display name owning `agentPath`, when known. */
  agentName?: string;
  /**
   * The installation is a symbolic link to a developer's working copy. Present,
   * and `true`, only then: its check is always `unknown` and it is never
   * reinstalled, so this tells "not checked, by design" from "the check failed".
   */
  linked?: true;
  /** Set when an apply reinstalled this installation: what is installed now. */
  applied?: InstallResult;
  /** Set when an apply tried to reinstall this installation and failed: why. */
  applyError?: string;
  /**
   * What the new version would run, read from the version a reinstall would
   * install. Present on every `update-available` check; `null` when nothing
   * was previewed. An update is applied only with this sent back untouched
   * ({@link ApplyUpdateTarget}), so it is what a confirm step must show.
   */
  disclosed?: DisclosedEffects | null;
  /**
   * A hash of the new version's files, as staged for this check. Sent back
   * with {@link disclosed}: the apply refuses a new version whose files moved.
   */
  contentHash?: string;
  /**
   * What the version installed NOW runs, read from its install root, so a
   * confirm step can say what the new version adds or changes.
   */
  installedDisclosed?: DisclosedEffects | null;
  /** Each bundled mini app's declarations, as staged; absent on older servers. */
  extensions?: PermissionPreview['extensions'];
  /**
   * The new version leaves its apps out of this project, and how that compares
   * with the install for all agents (DOR-3539). Absent otherwise.
   */
  appsLeftOut?: AppsLeftOut;
  /**
   * The npm libraries the new version downloads, as staged (DOR-2393). Shown,
   * never bound: {@link contentHash} already binds the new `package.json`.
   * Absent on older servers.
   */
  npmDependencies?: PreviewNpmDependency[];
  /**
   * The npm libraries the installed copy declares, read from its install root,
   * so a confirm step can say which library is new. The server sets it ONLY
   * when the install's integrity vouches for its `package.json`
   * ({@link vouchesForFile}); absent means every library counts as New.
   */
  installedNpmDependencies?: PreviewNpmDependency[];
  /**
   * Whether the new version changes which exact library versions npm fetches
   * for the same names and ranges (DOR-2393): it ships a root
   * `package-lock.json`, `npm-shrinkwrap.json`, `overrides` entry or
   * `node_modules`, and they differ from what the install recorded when it
   * arrived, or nothing was recorded, or the install did not check clean
   * ({@link vouchesForFile}). Shown, never bound:
   * {@link contentHash} already covers those files. Absent on older servers,
   * which a row's Update treats as changed when the new version has libraries.
   */
  npmResolutionChanged?: boolean;
}

/**
 * The one line every update confirm shows when an update check's
 * `npmResolutionChanged` is true (DOR-2393).
 */
export const NPM_RESOLUTION_CHANGED_LINE =
  'The new version changes which exact library versions npm fetches.';

/**
 * One installation an apply is asked to update, exactly as a check reported
 * it and a person was shown it: which installation, which version, and what
 * that version runs. The server recomputes the last two and refuses the whole
 * apply when either moved (DOR-2306).
 */
export interface ApplyUpdateTarget {
  /** The installation, exactly as a check reported it. */
  installPath: string;
  /** The version the check offered. */
  latestVersion: string;
  /** What that version runs, as the check reported it (`check.disclosed`). */
  disclosed: DisclosedEffects | null;
  /** The check's `contentHash` for that version. */
  contentHash: string;
}

/**
 * Options for `POST /api/marketplace/updates`, which always applies: the
 * transport sends `apply: true` itself.
 *
 * `targets` is required and non-empty, so a client can only ever apply the
 * installations a check reported and a person confirmed, never an unnamed
 * "update everything". The route's `names` filter is left out on purpose: no
 * client surface selects by name.
 */
export interface ApplyUpdatesOptions {
  /** The installations to update. */
  targets: [ApplyUpdateTarget, ...ApplyUpdateTarget[]];
  /** The project whose view the targets came from; omit for the every-scope view. */
  projectPath?: string;
}

/**
 * The all-packages update result: one check per installation in view, in scan
 * order (global installations first, then each agent's).
 *
 * Mirrors `InstallationUpdatesResult` in `apps/server/src/services/marketplace/flows/update.ts`.
 */
export interface InstallationUpdatesResult {
  checks: InstallationUpdateCheck[];
}

// ---------------------------------------------------------------------------
// Installed packages
// ---------------------------------------------------------------------------

/** Scope origin of an installed package. */
export type PackageScope = 'global' | 'agent-local' | 'override';

/**
 * Capability summary of an installed package — how many commands and skills it
 * ships and whether it contributes lifecycle hooks. Surfaced by the
 * single-package endpoint (`GET /api/marketplace/installed/:name`) only; the
 * list endpoint omits it to keep the scan cheap.
 */
export interface PackageProvides {
  /** Number of slash-command definitions the package ships. */
  commands: number;
  /** Number of skills the package ships. */
  skills: number;
  /** Whether the package ships lifecycle hooks. */
  hooks: boolean;
}

/**
 * One installation of a marketplace package as surfaced by
 * `GET /api/marketplace/installed`. The cross-scope listing returns one entry
 * PER INSTALLATION — a package installed globally and on two agents yields
 * three entries — so consumers can show and manage each scope independently.
 *
 * Mirrors `InstalledPackage` in `apps/server/src/services/marketplace/installed-scanner.ts`.
 */
export interface InstalledPackage {
  name: string;
  version: string;
  type: MarketplacePackageType;
  /**
   * DorkOS extension: adapter type identifier from the installed manifest,
   * mirroring `AggregatedPackage.adapterType` (e.g. `'slack'`, or the
   * well-known `'connector'` value — `CONNECTOR_ADAPTER_TYPE` in
   * `@dorkos/marketplace`). Present only for adapter packages whose manifest
   * declares it; absent for every other package type, so the installed view
   * can show the same CONNECTOR badge Browse already shows for it (DOR-710).
   */
  adapterType?: string;
  installPath: string;
  installedFrom?: string;
  installedAt?: string;
  /** Scope origin — undefined means global (backward compat). */
  scope?: PackageScope;
  /** Agent project path — set for agent-local and override packages. */
  agentPath?: string;
  /** Registered agent id owning `agentPath` — set by the cross-scope scan. */
  agentId?: string;
  /** Registered agent display name — set by the cross-scope scan. */
  agentName?: string;
  /** Capability counts — populated by the single-package endpoint only. */
  provides?: PackageProvides;
  /**
   * What is wrong with this package's npm libraries: install problems
   * (DOR-1341), and known security problems npm's audit found (DOR-2395,
   * starting with {@link NPM_AUDIT_FINDINGS_PREFIX}); never the line saying
   * the audit couldn't check. Present only when there is something to say,
   * each with the command that helps.
   */
  dependencyWarnings?: string[];
  /**
   * The install folder is a symbolic link to a developer's working copy.
   * Present, and `true`, only then. Such an install is never updated in place:
   * its update check is `unknown` and says to update the source instead.
   */
  linked?: true;
  /**
   * Set when this installation is a dev link (DOR-2696): the package runs
   * straight from a folder on this computer, which a person linked. Never set
   * together with {@link InstalledPackage.linked}, which is a link someone made
   * by hand.
   */
  devLink?: InstalledDevLink;
  /**
   * Set on a global installation that runs things on its own and is held
   * back from every session because nobody approved it as it is now
   * (DOR-2306). Absent when it loads.
   */
  heldBack?: HeldBackState;
  /**
   * The version a person approved before the last update, when DorkOS kept it
   * (DOR-4852). Present only then: the row offers "Undo update".
   */
  undo?: UndoOffer;
  /**
   * Whether the installed files still match what was installed (DOR-2197).
   * Present only when the caller asked for verification (`?verify=true`).
   */
  integrity?: InstallIntegrity;
}

/** The earlier version an undo would put back (DOR-4852). */
export interface UndoOffer {
  /** Its version. */
  version: string;
  /** The content hash a person approved it at; the undo is held to it. */
  contentHash: string;
}

/**
 * Options for `POST /api/marketplace/packages/{name}/reversal`: one
 * installation, and the earlier version exactly as the installed list gave it.
 */
export interface RevertUpdateOptions {
  /** The installation, as the installed list gave it. */
  installPath: string;
  /** `undo.version` from the installed list: the sheet names it. */
  version: string;
  /** `undo.contentHash` from the installed list. */
  contentHash: string;
  /** The project whose view the row came from; omit for the every-scope view. */
  projectPath?: string;
}

/** What an undo that landed answers. */
export interface RevertUpdateResult {
  packageName: string;
  /** The version now installed: the earlier one. */
  version: string;
  warnings: string[];
}

/** Why a global package is held back from sessions. */
export type HeldBackReason =
  'unasked' | 'refused' | 'unrecorded' | 'unreadable' | 'unreadable-config';

/** A global package held back from every session, and what a person can do about it. */
export interface HeldBackState {
  /**
   * Why it is held back. `unrecorded`: it was installed before DorkOS recorded
   * what an approval binds, so a person reviews it as it is now.
   */
  reason: HeldBackReason;
  /** One plain sentence saying why, and what to do. */
  note: string;
  /**
   * Set for a LINKED install (the install folder is a link to a developer's
   * working copy): the folder it runs from. Its approval covers whatever is in
   * that folder, so the listing and the card say so.
   */
  linkedPath?: string;
  /**
   * Whether an approval card can be raised for it. False when it cannot be
   * shown in full: something in it could not be read, the settings file could
   * not be read, or its list is too long for a card (the terminal can still
   * show it: `dorkos marketplace held-back --allow <name>`).
   */
  reviewable: boolean;
}

/** One security fix on offer, as `GET /api/marketplace/update-notices` lists it (DOR-3069). */
export interface SecurityUpdateNotice {
  /** The installation; absent when an agent reads it. */
  installPath?: string;
  packageName: string;
  /** The marketplace the update comes from, whose words the summaries are. */
  marketplace: string;
  installedVersion: string;
  latestVersion: string;
  scope: 'global' | 'agent-local' | 'override';
  /** The project holding a non-global installation; absent when an agent reads it. */
  agentPath?: string;
  agentName?: string;
  /** The marked releases the update reaches, oldest first; never empty. */
  securityFixes: Array<{ version: string; summary?: string }>;
}

/** A security fix the person chose to skip. */
export interface SkippedSecurityNotice extends SecurityUpdateNotice {
  /** The newest fix they skipped. */
  skippedFix: string;
}

/** What the background update check found that the person hears about (DOR-3069, DOR-3829). */
export interface UpdateNoticesView {
  mode: 'all' | 'security-only' | 'off';
  /** When the last background check finished. */
  checkedAt?: string;
  /** Security fixes still owed an Inbox card. */
  security: SecurityUpdateNotice[];
  /** Security fixes the person skipped. */
  skipped: SkippedSecurityNotice[];
  /** Packages with an update the person hears about: the Marketplace badge. */
  behindCount: number;
}

/**
 * One held-back global package as `GET /api/marketplace/held-back` lists it:
 * everything a person needs to decide, and what a decision binds.
 */
export interface HeldBackPackage extends HeldBackState {
  /** The package's directory name. */
  name: string;
  /** Its installed version, when recorded. */
  version?: string;
  /** Where it was installed from, when recorded. */
  source?: string;
  /** Whether an earlier approval exists for another install: it changed since then. */
  changedSinceApproval: boolean;
  /** What it runs, when it could be read. Sent back with a decision. */
  effects?: DisclosedEffects;
  /**
   * What an allow or refuse is bound to, when it can be decided: the content
   * hash its install recorded (`sha256:…`), or `linked:<path>` for a linked
   * install. Opaque: send it back with {@link effects} exactly as listed.
   */
  bindsTo?: string;
}

/** Why an install's files cannot be checked against what was installed. */
export type InstallIntegrityUnknownReason =
  'no-record' | 'inferred' | 'unreadable-record' | 'linked';

/**
 * Files an update kept because the install it replaced had no record and
 * nothing proved whose they were (DOR-2322): not the person's additions, and
 * not known to be the package's. "Check files" sorts them once the earlier
 * version can be fetched (see `check`).
 */
export interface InstallUnprovenFiles {
  /** Where each kept file sits now, relative to the install folder, sorted (at most 50). */
  files: string[];
  /**
   * The kept files that sit where a package keeps what it runs (a skill, a
   * command, a hook, a program), so they still run. Sorted, at most 50.
   */
  running: string[];
  /** Whether "Check files" can sort them, and what the last attempt said. */
  check: InstallCheckInfo;
  /**
   * What "Keep these as mine" must send back (DOR-2341): a digest of the
   * package, its installed version and every kept file's bytes as they are
   * now, so a person's yes covers exactly what they were shown.
   */
  keepKey: string;
}

/**
 * Whether an install's files still match what was installed (DOR-2197), read
 * from its installed-files record (DOR-2245). Paths are relative to the
 * install folder, sorted, and each list holds at most 50 (`truncated` when
 * there were more).
 *
 * - `clean`: every shipped file is as installed. `customized` names shipped
 *   files the package marks as yours to edit that you changed; those never
 *   count as a modification.
 * - `modified`: `changed` shipped files differ, `missing` ones are gone, and
 *   `added` files sit where a package keeps what it runs (a new skill, a
 *   hook), so they change what runs.
 * - `unknown`: the record cannot speak for the install. `no-record` is an
 *   install made before DorkOS recorded a package's files, and `inferred` one
 *   whose record was only guessed by matching bytes ("Check files" can record
 *   either; see `check`); `unreadable-record` is a damaged record; `linked` is
 *   a developer's working copy.
 *
 * `clean` and `modified` carry `unproven` when an update kept files it could
 * not prove were the person's or the package's.
 */
export type InstallIntegrity =
  | { status: 'clean'; customized: string[]; unproven?: InstallUnprovenFiles; truncated?: true }
  | {
      status: 'modified';
      changed: string[];
      missing: string[];
      added: string[];
      customized: string[];
      unproven?: InstallUnprovenFiles;
      truncated?: true;
    }
  | {
      status: 'unknown';
      reason: InstallIntegrityUnknownReason;
      /** Present for `no-record` and `inferred`: whether "Check files" can record its files. */
      check?: InstallCheckInfo;
    };

/**
 * Whether an install made before DorkOS recorded package files can have them
 * recorded ("Check files", DOR-2320), and what the last attempt said.
 */
export interface InstallCheckInfo {
  /**
   * `fetchable`: DorkOS can fetch the exact version it came from. `local`: it
   * was installed from a folder on this computer, so nothing can be fetched and
   * a reinstall is the way to start tracking its files.
   */
  source: 'fetchable' | 'local';
  /** Why the last attempt (the background check after boot, or a person's) recorded nothing. */
  last?: InstallCheckResult;
}

/** A "Check files" attempt that recorded nothing, and why, in one sentence. */
export interface InstallCheckResult {
  outcome: 'mismatch' | 'fetch-failed' | 'no-source';
  message: string;
}

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

/**
 * A configured marketplace source.
 *
 * Mirrors `MarketplaceSource` in `apps/server/src/services/marketplace/types.ts`.
 */
export interface MarketplaceSource {
  name: string;
  source: string;
  enabled: boolean;
  addedAt: string;
}

/**
 * How the most recent attempt to fetch a source's listing went, as the server
 * recorded it (DOR-2324). Every door that fetches a listing feeds it: adding
 * the source, a refresh, the browse list, the update check. It lives on the
 * server, so it survives a reload and every window agrees.
 *
 * - `never`: not fetched yet (or the cache was cleared).
 * - `fetched`: the last attempt worked.
 * - `failed`: the last attempt failed and there is no copy to show.
 * - `stale`: the last attempt failed; an older copy, from `copyFetchedAt`, is
 *   still what is listed.
 */
export type SourceLastFetch =
  | { state: 'never' }
  | { state: 'fetched'; checkedAt: string; packageCount: number }
  | { state: 'failed'; checkedAt: string; reason: string }
  | {
      state: 'stale';
      checkedAt: string;
      reason: string;
      copyFetchedAt: string;
      packageCount: number;
    };

/** A configured source as `GET /api/marketplace/sources` lists it. */
export interface ListedMarketplaceSource extends MarketplaceSource {
  /** How the most recent fetch of its listing went. */
  lastFetch: SourceLastFetch;
}

/**
 * Request body for `POST /api/marketplace/sources`.
 *
 * Mirrors the input of `marketplace.add_source`
 * (`apps/server/src/services/marketplace/doors/marketplace-source-write-capabilities.ts`).
 */
export interface AddSourceInput {
  name: string;
  source: string;
  enabled?: boolean;
}

/**
 * What happened when DorkOS fetched a just-added source's listing (its
 * `marketplace.json`) — the one fetch `POST /api/marketplace/sources` makes
 * right after saving, through the same path `POST /sources/refreshes` takes.
 *
 * A failed fetch never undoes the add: the source stays saved, and `reason`
 * says why the listing isn't there yet so a refresh can be tried later.
 */
export type SourceListingOutcome =
  | {
      /** The listing was fetched and cached; the source's packages can be installed now. */
      fetched: true;
      /** How many packages the listing names. */
      packageCount: number;
    }
  | {
      /** The listing could not be fetched; the source is saved all the same. */
      fetched: false;
      /** Why, in the fetcher's words (a status code, a timeout, a missing file). */
      reason: string;
    };

/**
 * What `POST /api/marketplace/sources/refreshes` reports. A refresh is
 * "check now": when the source can't be reached but a copy is cached, the
 * answer is that copy with `stale: true`, the reason, and when the copy was
 * fetched — never the old copy passed off as new. Only the package count is
 * read by its callers, so the listing is typed down to that part.
 */
export interface RefreshedMarketplaceSource {
  /** The source's listing: fetched just now, or the last copy when `stale`. */
  marketplace: { plugins: unknown[] };
  /** When this copy of the listing was fetched, as an ISO timestamp. */
  fetchedAt: string;
  /** True when the source couldn't be reached and this is the last cached copy. */
  stale: boolean;
  /** Why the source couldn't be reached. Present only when `stale`. */
  reason?: string;
}

/**
 * Response body of `POST /api/marketplace/sources`: the saved source plus how
 * the first fetch of its listing went.
 */
export interface AddedMarketplaceSource extends MarketplaceSource {
  /** The outcome of the one best-effort listing fetch made after saving. */
  listing: SourceListingOutcome;
}

// ---------------------------------------------------------------------------
// Install backups
// ---------------------------------------------------------------------------

/**
 * Basename fragment of the records a marketplace install transaction keeps
 * beside its target — `<target>.dorkos-bak-<timestamp>-<uuid>`, optionally
 * with a `.absent` or `.committed` state suffix. Written by
 * `apps/server/src/services/marketplace/transaction.ts` (the grammar and what
 * each state means live in `.../marketplace/install-recovery.ts`); a crash
 * mid-install leaves one on disk until recovery settles it.
 *
 * Shared here — rather than the mesh package importing server code, which
 * the hexagonal layering forbids — because `apps/server`, `packages/mesh` and
 * `packages/harness` all depend on `@dorkos/shared`.
 */
export const MARKETPLACE_BACKUP_DIR_MARKER = '.dorkos-bak-';

/**
 * Basename fragment of the directory an install stages its new tree in, beside
 * its target — `<target>.dorkos-stage-<createdAt>-<owner>-<uuid>` — so the
 * activation is a same-filesystem rename and the person's carried files never
 * pass through `os.tmpdir()` (DOR-2245). Recovery discards a crash-left one:
 * it only ever holds copies and new package files.
 */
export const MARKETPLACE_STAGE_DIR_MARKER = '.dorkos-stage-';

/**
 * Basename fragment of the directory an in-place uninstall moves a package's
 * own files into, beside its root — `<root>.dorkos-uninstall-<createdAt>-<owner>-<uuid>`
 * (DOR-2245). It carries a journal, and recovery rolls the uninstall back or
 * finishes it by that journal.
 */
export const MARKETPLACE_UNINSTALL_DIR_MARKER = '.dorkos-uninstall-';

/**
 * Suffix of the folder an installed copy is set aside in while a dev link
 * takes its slot (DOR-2696): `<slot>.dorkos-devlink-parked`, restored by
 * unlink. It carries no `<timestamp>-<uuid>` stamp on purpose, so install
 * recovery and the backup janitor never touch it, while every reader that
 * lists packages still skips it ({@link isInstallSiblingName}).
 */
export const MARKETPLACE_DEVLINK_PARKED_MARKER = '.dorkos-devlink-parked';

/**
 * Every basename marker the install engine writes beside an install target.
 * Anything carrying one of these is the engine's own bookkeeping — never an
 * installed package, agent, plugin or skill — whatever it contains (a backup
 * holds the previous install's valid manifest). A new kind of sibling is added
 * here and in the recovery policy table in
 * `apps/server/src/services/marketplace/recovery/install-recovery.ts`.
 */
export const MARKETPLACE_INSTALL_SIBLING_MARKERS: readonly string[] = [
  MARKETPLACE_BACKUP_DIR_MARKER,
  MARKETPLACE_STAGE_DIR_MARKER,
  MARKETPLACE_UNINSTALL_DIR_MARKER,
  MARKETPLACE_DEVLINK_PARKED_MARKER,
];

/**
 * Whether a directory entry is one of the install engine's own siblings (see
 * {@link MARKETPLACE_INSTALL_SIBLING_MARKERS}) and must be skipped by anything
 * that lists installed packages, agents, plugins or skills.
 *
 * Deliberately looser than the recovery grammar: a name that carries a marker
 * but not the full `<timestamp>-<uuid>` stamp is still hidden from readers,
 * while recovery leaves it alone. Hiding costs nothing; touching would not.
 *
 * @param name - A basename (not a path).
 */
export function isInstallSiblingName(name: string): boolean {
  return MARKETPLACE_INSTALL_SIBLING_MARKERS.some((marker) => name.includes(marker));
}

// ---------------------------------------------------------------------------
// Shapes (DOR-355) — the fifth package type's list/apply API response shapes.
//
// These mirror the server contract frozen in spec §5/§9 (`applyShape` returns
// `{ ok, applied, warnings[], offeredAgents[] }`, and `applied` carries the
// resolved chrome the client restores WITHOUT a second fetch). The server keeps
// its own structurally-identical types + local Zod OpenAPI mirrors; these are
// the browser-safe view the client transport + switcher UI consume.
// ---------------------------------------------------------------------------

/**
 * The workspace chrome a Shape restores on apply (`ShapeLayoutSchema`). Panel
 * ids mirror `UiPanelId` (`./types`) and are redeclared here to keep this module
 * import-free and browser-safe.
 */
export interface ShapeLayout {
  /** Sidebar open on arrival. */
  sidebarOpen: boolean;
  /**
   * Legacy tab metadata retained for installed Shapes. Applying a Shape ignores
   * this value because the current app has no sidebar tab strip.
   */
  sidebarTab?: string;
  /** Panels to open on arrival. */
  openPanels: ('settings' | 'tasks' | 'relay' | 'picker')[];
  /** Extension dashboard-section ids to order first (ordering hint only). */
  focusDashboardSections: string[];
}

/** Scaffold seed for an offered agent (mirrors the manifest `template`). */
export interface ShapeAgentTemplate {
  displayName?: string;
  persona?: string;
  runtime?: 'claude-code' | 'codex' | 'opencode' | 'doe';
  capabilities?: string[];
  skills?: string[];
}

/**
 * An agent a Shape surfaces on arrival — offered, never forced (affinity, not
 * ownership). A satisfied `default` is the highlighted arrival offer; an
 * unsatisfied entry carries the `template` to scaffold on accept.
 */
export interface ShapeOfferedAgent {
  /** Shape-local agent slug (`agents[].ref`). */
  ref: string;
  /** Soft affinity — `default` is the arrival offer, `suggested` is listed only. */
  affinity: 'suggested' | 'default';
  /** True when an existing agent already satisfies this entry (`matchName` hit). */
  satisfied: boolean;
  /** The single highlighted arrival offer (satisfied-or-offered `default`). */
  arrival: boolean;
  /** The server asks the client to switch into this agent (satisfied default + opt-in). */
  autoFollow: boolean;
  /** Resolved agent id, when satisfied. */
  agentId?: string;
  /** Resolved agent project path, when satisfied (the `switch_agent` target). */
  projectPath?: string;
  /** Display name for the offer card. */
  displayName: string;
  /** Scaffold seed for an unsatisfied offer. */
  template?: ShapeAgentTemplate;
  /**
   * Human cadence line ("Every weekday at 9:00 AM") derived server-side from
   * the Shape's schedule bound to this agent. Absent when the Shape declares
   * no describable schedule for it — consumers show no schedule line then.
   */
  scheduleSummary?: string;
}

/**
 * The resolved outcome the client acts on without a second fetch — the
 * `applied` field of the apply response.
 */
export interface AppliedShape {
  /** The chrome to restore (sidebar, panels, dashboard focus). */
  layout: ShapeLayout;
  /** Extension ids actually enabled this apply (post-degradation). */
  activatedExtensions: string[];
  /**
   * Extension ids turned OFF this apply because they belonged to the outgoing
   * Shape and this Shape does not declare them — the swap that stops Shapes from
   * piling their extensions on. Empty/absent when nothing was swapped out.
   */
  deactivatedExtensions?: string[];
  /** Schedule names created this apply (idempotent skips excluded). */
  schedulesCreated: string[];
  /**
   * Schedule names re-bound this apply: created global/disabled by an earlier
   * apply (their agent was missing), now re-targeted to the agent and enabled
   * because the agent exists.
   */
  schedulesRebound: string[];
  /**
   * Schedule names deleted this apply because an earlier version of this Shape
   * created them but the current manifest no longer declares them (a rename or
   * drop). Provenance-gated to this Shape. Empty/absent when nothing was dropped.
   */
  schedulesRemoved?: string[];
}

/** Response body for `POST /api/shapes/:name/applications`. */
export interface ApplyShapeResult {
  /** Always true — the apply only throws for an uninstalled Shape (404). */
  ok: boolean;
  /** The resolved chrome + outcomes the client applies from the response. */
  applied: AppliedShape;
  /** Per-piece degradation notes (spec §7) — surfaced to the user, not the console. */
  warnings: string[];
  /** Agents the Shape offers on arrival (never auto-created). */
  offeredAgents: ShapeOfferedAgent[];
}

/** Fork lineage on a Shape summary — present only on forked Shapes. */
export interface ShapeLineageInfo {
  /** `<name>@<source>` the Shape was forked from. */
  forkedFrom: string;
  forkedFromVersion?: string;
  /** ISO-8601. */
  forkedAt: string;
}

/** One installed Shape as returned by `GET /api/shapes`. */
export interface InstalledShapeSummary {
  /** Shape name (install directory + manifest name). */
  name: string;
  /** Human-facing display name, when the manifest declares one. */
  displayName?: string;
  /** Whether this Shape is the currently-applied one (`ui.shapes.active`). */
  active: boolean;
  /** Fork lineage, present only on forked Shapes. */
  lineage?: ShapeLineageInfo;
}

/**
 * Response body for `POST /api/shapes/:name/fork` — the browser-safe view of the
 * server's `ForkShapeResult`. The forked `manifest` rides along opaquely: no
 * client surface reads it, and typing it here would drag the
 * `@dorkos/marketplace` manifest union into the browser bundle.
 */
export interface ForkShapeResult {
  /** Always true — the fork throws (404/409/400) rather than reporting failure. */
  ok: true;
  /** The new Shape's name. */
  name: string;
  /** The `<name>@<source>` lineage stamp on the fork. */
  forkedFrom: string;
  /** Absolute path the new Shape landed at. */
  installPath: string;
  /** The forked manifest, as written to disk. */
  manifest: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Dev links (DOR-2696) — a marketplace package run straight from a folder.
//
// A dev link is a symlink (a junction on Windows) in a package's normal slot,
// `{dorkHome}/plugins/<name>` or `<project>/.dork/plugins/<name>`, plus one
// record in `{dorkHome}/marketplace/dev-links.json` that DorkOS writes only on
// a person's yes. The server, the harness engine and the CLI all read that
// file through the schema below, so they can never disagree about its shape.
// ---------------------------------------------------------------------------

/** Where the dev-link registry lives, relative to the DorkOS data directory. */
export const DEV_LINKS_FILE = 'marketplace/dev-links.json';

/**
 * A package name as a dev link records it. The same rule as the marketplace's
 * `PackageNameSchema` (lowercase letters, digits and single hyphens, 1-64
 * characters), restated because `@dorkos/shared` cannot depend on the package
 * that owns it. The name is joined into a slot path, so nothing looser may pass.
 */
export const DevLinkPackageNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/)
  .refine((name) => !name.includes('--'), 'Must not contain consecutive hyphens');

/** The package types a dev link can run. Agents, adapters and shapes load elsewhere. */
export const DevLinkPackageTypeSchema = z.enum(['plugin', 'skill-pack']);

/**
 * Where a dev link was made from, kept for the record and the listing. `agent-card` is an agent's
 * link, approved on a card or by the owner setting that action to Allowed.
 */
export const DevLinkViaSchema = z.enum(['app', 'terminal', 'agent-card']);

/** One dev link, as DorkOS recorded it when a person said yes. */
export const DevLinkRecordSchema = z
  .object({
    /** The package name from the folder's manifest at link time. */
    name: DevLinkPackageNameSchema,
    /** The package type from the folder's manifest at link time. */
    type: DevLinkPackageTypeSchema,
    /** `global` for every session, `project` for one project. */
    scope: z.enum(['global', 'project']),
    /** The canonical project folder; present exactly when `scope` is `project`. */
    projectPath: z.string().min(1).optional(),
    /** Absolute path of the link itself: the package's normal slot. */
    slot: z.string().min(1),
    /** The real path of the working folder the link points at. */
    target: z.string().min(1),
    /** Absolute path of the installed copy set aside for the link, when there was one. */
    parked: z.string().min(1).optional(),
    /** What unlink puts back for the parked copy, or for another copy of an extension id. */
    restoreApprovals: z
      .object({
        /** Extension approvals the link's own approvals replaced, by extension id. */
        extensions: z.record(z.string(), ExtensionApprovedSourceSchema).optional(),
        /** Which of those ids were approved to run then; the rest only had a source. */
        runIds: z.array(z.string()).optional(),
        /**
         * The permission sets recorded with those approvals (DOR-2686), by
         * extension id. An id with a replaced approval but no entry here had
         * none, which means the full in-process set, so unlink restores it by
         * leaving no entry.
         */
        permissions: z.record(z.string(), ApprovedPermissionSetSchema).optional(),
        /** Stored global-activation entries (`<name>@global-<digest>`) of the parked copy. */
        globalActivation: z.array(z.string()).optional(),
      })
      .optional(),
    /**
     * Project hook approvals (`harness.approvedHooks` entries) this link
     * recorded when it was made, because the card showed those hooks. Unlink
     * removes exactly these, so an approval that was there before the link
     * (the installed copy's, the same hooks in the same project) stays.
     */
    grantedHooks: z.array(z.string()).optional(),
    /** When the link was made. ISO 8601. */
    linkedAt: z.string().min(1),
    /** Where the person said yes. */
    linkedVia: DevLinkViaSchema,
  })
  .refine((record) => (record.scope === 'project') === (record.projectPath !== undefined), {
    message: 'A project dev link names its project, and a global one does not',
    path: ['projectPath'],
  });

/** One dev link record. */
export type DevLinkRecord = z.infer<typeof DevLinkRecordSchema>;

/** The whole registry file. */
export const DevLinksFileSchema = z.object({
  version: z.literal(1),
  links: z.array(DevLinkRecordSchema),
});

/** The whole registry file. */
export type DevLinksFile = z.infer<typeof DevLinksFileSchema>;

/**
 * Parse the registry file's text. Pure.
 *
 * Anything that is not exactly the shape DorkOS writes (a torn write, a hand
 * edit) is `'unreadable'`, and every reader treats that as "no slot is a dev
 * link", never as an empty list it could write over without noticing.
 *
 * @param text - The file's contents.
 * @returns The parsed file, or `'unreadable'`.
 */
export function parseDevLinksFile(text: string): DevLinksFile | 'unreadable' {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return 'unreadable';
  }
  const parsed = DevLinksFileSchema.safeParse(raw);
  return parsed.success ? parsed.data : 'unreadable';
}

/** What a slot looks like on disk, read by the caller for {@link isActiveDevLink}. */
export interface DevLinkSlotReading {
  /** Whether the slot itself is a symlink or junction (`lstat`), false when it is missing. */
  lstatIsLink: boolean;
  /** The slot's real path, or `null` when it cannot be resolved (missing, dangling). */
  realpathOfSlot: string | null;
}

/**
 * Whether a recorded dev link is in force: the slot is a link and it still
 * resolves to the recorded folder. A link someone pointed elsewhere since
 * fails this, and is then treated like any link made by hand. Pure.
 *
 * @param record - The registry record.
 * @param slot - What the slot looks like now.
 */
export function isActiveDevLink(
  record: Pick<DevLinkRecord, 'target'>,
  slot: DevLinkSlotReading
): boolean {
  return slot.lstatIsLink && slot.realpathOfSlot !== null && slot.realpathOfSlot === record.target;
}

/**
 * The state of a recorded dev link, as the listing and doctor report it.
 *
 * - `active` — the link is in place and points at the recorded folder.
 * - `folder-missing` — the link is in place but its folder is gone.
 * - `link-missing` — nothing is at the slot any more.
 * - `link-replaced` — a real folder, or a link to somewhere else, is at the slot.
 */
export type DevLinkState = 'active' | 'folder-missing' | 'link-missing' | 'link-replaced';

/** A dev link as `GET /api/marketplace/dev-links` reports it. */
export interface DevLinkStatus {
  /** Package name. */
  name: string;
  /** Package type. */
  type: 'plugin' | 'skill-pack';
  /** `global` or `project`. */
  scope: 'global' | 'project';
  /** The project, for a project dev link. */
  projectPath?: string;
  /** The real path of the working folder. */
  path: string;
  /** Whether the link is in force, and what happened when it is not. */
  state: DevLinkState;
  /** The installed copy set aside for the link, or `null` when there is none. */
  parked: { version?: string } | null;
  /** When the link was made. ISO 8601. */
  linkedAt: string;
  /**
   * When an edit in the folder last reloaded it, since the server started.
   * ISO 8601. Absent until the first reload.
   */
  lastReloadAt?: string;
}

/** The dev-link fields on an {@link InstalledPackage}. */
export interface InstalledDevLink {
  /** The real path of the working folder. */
  path: string;
  /** Whether the link is in force. */
  state: DevLinkState;
  /** Whether an installed copy is set aside and comes back on unlink. */
  parked: boolean;
}

/**
 * What a reload did after an edit in a linked folder:
 *
 * - `extension` — an extension it carries was rebuilt, or the extensions were re-scanned.
 * - `projection` — the project's harness projection was asked to run again.
 * - `plugins` — the runtime's plugin list was refreshed and what the package
 *   runs on its own was checked again, so anything new is held back to ask.
 */
export const DevLinkReloadActionSchema = z.enum(['extension', 'projection', 'plugins']);

/** One thing a dev link's reload did. */
export type DevLinkReloadAction = z.infer<typeof DevLinkReloadActionSchema>;

/**
 * The payload of the `marketplace_dev_link_reloaded` event on the global
 * stream (`GET /api/events`): one per dev link, after each burst of edits in
 * its folder has settled and been acted on. The server spells the event name
 * inline, where the client allowlist test can see it.
 */
export interface DevLinkReloadedEvent {
  /** Package name. */
  name: string;
  /** `global` or `project`. */
  scope: 'global' | 'project';
  /** The project, for a project dev link. */
  projectPath?: string;
  /** When the reload finished. ISO 8601. */
  at: string;
  /** What the reload did, in a fixed order. */
  actions: DevLinkReloadAction[];
  /** One plain sentence per thing that did not reload, such as an extension that failed to build. */
  errors?: string[];
}

/** What linking a folder would do, as `POST /api/marketplace/dev-links/previews` reports it. */
export interface DevLinkPreview {
  /** Package name from the folder's manifest. */
  name: string;
  /** Package type. */
  type: 'plugin' | 'skill-pack';
  /** The version the folder declares, when it declares one. */
  version?: string;
  /** The real path of the folder. */
  path: string;
  /** `global` or `project`. */
  scope: 'global' | 'project';
  /** The slot the link would sit in. */
  slot: string;
  /** The installed copy that would be set aside, or `null`. */
  replaces: { version: string } | null;
  /** What the folder runs on its own, exactly as an install preview discloses it. */
  effects: DisclosedEffects | null;
  /** The extension ids the folder carries under `.dork/extensions`. */
  extensions: string[];
}

/**
 * What `POST /api/marketplace/dev-links/previews` answers: the preview plus the
 * approval text a yes binds to.
 */
export interface DevLinkPreviewResponse extends DevLinkPreview {
  /**
   * The approval card text for this folder as it reads now. A person who says
   * yes after reading the preview sends it back as `expectedChange` on
   * `POST /api/marketplace/dev-links`, which refuses with `dev_link_changed`
   * when the folder no longer describes the same way.
   */
  change: string;
}

/** Where a dev link goes: every session, or one project. */
export interface DevLinkScopeInput {
  /** `global` or `project`. */
  scope: 'global' | 'project';
  /** The project folder. Required for, and only for, `scope: 'project'`. */
  projectPath?: string;
}

/** The body of `POST /api/marketplace/dev-links/previews`. */
export interface DevLinkPreviewInput extends DevLinkScopeInput {
  /** The folder's absolute real path. */
  path: string;
  /** Describe the link as setting an installed copy aside, as the link would. */
  replaceInstalled?: boolean;
}

/** The body of `POST /api/marketplace/dev-links`. */
export interface DevLinkCreateInput extends DevLinkPreviewInput {
  /** Where the person is linking from, for the record. */
  via?: 'app' | 'terminal';
  /**
   * The preview's `change` text the person said yes to. The link is refused
   * with `dev_link_changed` when the folder no longer describes the same way.
   */
  expectedChange?: string;
}

/** What `GET /api/marketplace/dev-links` answers: every recorded dev link and its state. */
export interface DevLinkListing {
  /** One entry per record. */
  links: DevLinkStatus[];
  /** Set when the registry file cannot be read; no slot counts as dev-linked then. */
  registryUnreadable?: string;
}

/** What `DELETE /api/marketplace/dev-links/:name` answers. */
export interface DevUnlinkResult {
  /** `installed` when the set-aside copy is back, `removed` when the package is gone. */
  restored: 'installed' | 'removed';
  /**
   * Set when an installed copy was set aside but could not be put back,
   * because something else now holds the slot: where it still is.
   */
  parkedLeftAt?: string;
  /**
   * Set when the link had already been replaced by something else in its
   * place (a real folder, or a link elsewhere). That was left as it is: only
   * the record of the dev link was dropped.
   */
  leftInPlace?: true;
}

/** Refusal codes a dev link can answer with, each with one plain sentence. */
export type DevLinkErrorCode =
  | 'dev_link_path_not_real'
  | 'dev_link_path_not_allowed'
  | 'dev_link_not_a_package'
  | 'dev_link_unsupported_type'
  | 'dev_link_project_not_found'
  | 'dev_link_exists'
  | 'dev_link_slot_is_linked'
  | 'dev_link_slot_taken'
  | 'dev_link_parked_exists'
  | 'dev_link_not_found'
  | 'dev_link_changed'
  | 'dev_link_card_too_long'
  | 'package_is_dev_linked';

/** One recorded dev link as the `Dev links` health check judges it. */
export interface DevLinkHealthEntry {
  /** Package name. */
  name: string;
  /** `global` or `project`. */
  scope: 'global' | 'project';
  /** The project, for a project dev link. */
  projectPath?: string;
  /** The real path of the working folder. */
  target: string;
  /**
   * What the link looks like on disk now, or `slot-unreadable` when the
   * place it sits could not be looked at (a permission error, say), so
   * whether it is there is unknown rather than "missing".
   */
  state: DevLinkState | 'slot-unreadable';
}

/** What reading the registry found, for {@link judgeDevLinks}. */
export type DevLinkHealthReading =
  { entries: readonly DevLinkHealthEntry[] } | { unreadable: true; file?: string };

/** What each state that is not `active` means, said to a person. */
const DEV_LINK_STATE_WORDS: Record<Exclude<DevLinkHealthEntry['state'], 'active'>, string> = {
  'folder-missing': 'its folder is gone',
  'link-missing': 'its link was removed',
  'link-replaced': 'something else is in its place',
  'slot-unreadable': "its place on disk can't be read; check its permissions",
};

/**
 * A value as it can be pasted back into a POSIX shell (bare when safe,
 * otherwise single-quoted).
 */
function devLinkShellWord(value: string): string {
  return /^[A-Za-z0-9_./,:@%+=-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * The `Dev links` health verdict, shared by `dorkos doctor` and
 * `GET /api/health/deep` so the two cannot disagree. Pure.
 *
 * `paths: false` is the content-free form the server returns: package names
 * only, no folder or project path (the deep-health response is readable by
 * anything that can reach the server). The CLI, reading on the person's own
 * machine, passes `paths: true` and names each folder.
 *
 * @param reading - The recorded links and their states, or that the file could not be read.
 * @param opts.paths - Whether to name folders and projects.
 */
export function judgeDevLinks(
  reading: DevLinkHealthReading,
  opts: { paths: boolean }
): CheckResult & { status: 'pass' | 'warn' } {
  if ('unreadable' in reading) {
    return {
      label: "Dev links can't be read",
      status: 'warn',
      detail:
        `No package runs from a folder until this file is fixed` +
        (opts.paths && reading.file ? `: ${reading.file}` : '.'),
      fix: 'Linking a folder again starts a fresh list and keeps the old file aside:\n  dorkos marketplace link <path>',
    };
  }
  const entries = reading.entries;
  if (entries.length === 0) return { label: 'No dev links', status: 'pass' };
  const where = (entry: DevLinkHealthEntry): string =>
    entry.scope === 'project'
      ? opts.paths && entry.projectPath
        ? ` (project ${entry.projectPath})`
        : ' (one project)'
      : '';
  const broken = entries.filter((entry) => entry.state !== 'active');
  // Unlinking cannot fix a place nobody can read, so those get no unlink line.
  const unlinkable = broken.filter((entry) => entry.state !== 'slot-unreadable');
  const count = (n: number) => `${n} dev ${n === 1 ? 'link' : 'links'}`;
  if (broken.length === 0) {
    return {
      label: `${count(entries.length)} in use`,
      status: 'pass',
      detail: entries
        .map((entry) => `${entry.name}${where(entry)}${opts.paths ? ` → ${entry.target}` : ''}`)
        .join('; '),
    };
  }
  return {
    label: `${count(broken.length)} ${broken.length === 1 ? 'needs' : 'need'} a look`,
    status: 'warn',
    detail: broken
      .map(
        (entry) =>
          `${entry.name}${where(entry)}: ${DEV_LINK_STATE_WORDS[entry.state as Exclude<DevLinkHealthEntry['state'], 'active'>]}` +
          (opts.paths && entry.state === 'folder-missing' ? ` (${entry.target})` : '')
      )
      .join('; '),
    fix: [
      ...(unlinkable.length > 0 ? ['Unlink each one to switch back:'] : []),
      ...unlinkable.map(
        (entry) =>
          `  dorkos marketplace unlink ${entry.name}` +
          (entry.scope === 'project'
            ? ` --project ${opts.paths && entry.projectPath ? devLinkShellWord(entry.projectPath) : '<project folder>'}`
            : '')
      ),
      ...(unlinkable.length < broken.length
        ? ['Make sure you can read the plugins folder, then run dorkos doctor again.']
        : []),
    ].join('\n'),
  };
}
