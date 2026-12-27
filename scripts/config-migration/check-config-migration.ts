/**
 * A pull request that changes the user config's shape must bring the conf
 * migration it needs, or say in writing why it needs none (DOR-5123).
 *
 * --help
 * Purpose: a change to the user config's shape must bring the conf migration it
 *          needs, or say in writing why it needs none.
 * Runs in: the required `typecheck` job; by hand.
 * To fix:  add a new `CONFIG_MIGRATIONS` key (`adding-config-fields` skill), or an
 *          entry with path, change and reason in
 *          scripts/config-migration/no-migration.json. A stale shape file:
 *          `pnpm check:config-migration -- --update`.
 * Usage:   pnpm check:config-migration [-- --base <ref> | --update]
 * --help end
 *
 * WHY THIS EXISTS. The manual release had a person read the schema diff and
 * ask "does this need a migration?" (`/system-release` Check 6). The daily
 * release has no person, so the question moves to the pull request that makes
 * the change, where its author still knows the answer. Missing migrations fail
 * silently: an upgraded install keeps a config the new code does not describe.
 *
 * WHAT IT COMPARES. The SHAPE of `UserConfigSchema` (`shape.ts`),
 * held in `scripts/config-migration/shape.json`, at the base and at HEAD. A
 * comment, a reworded description or a changed default is not a shape change.
 * HEAD's file must match the live schema; `--update` rewrites it.
 *
 * WHAT NEEDS A MIGRATION (each reported once, at the highest path it touches):
 *   - added:   a new member inside a section a stored file can already hold
 *              (`ui.composer`, `accounts[].color`). conf fills in only whole
 *              TOP-LEVEL sections, so nothing else writes it to an existing file
 *              (the "Which of these bodies is a real no-op" docblock above
 *              `CONFIG_MIGRATIONS`). A new top-level section a file may leave
 *              out, and a new member that is optional with no default, need
 *              none. In a union of objects (`oneOf` variants), a member one
 *              variant requires counts as required.
 *   - removed: any path that is gone, at any depth; a rename is a removal plus
 *              an addition, so it lands here too. Stored files still hold it.
 *   - retyped: a path that now refuses a value it used to accept (a type
 *              change, an enum value dropped, newly required, a bound,
 *              length or item limit tightened, a pattern or format added or
 *              changed). Widening is free.
 *
 * WHAT SATISFIES IT. The PR adds a `CONFIG_MIGRATIONS` key above `VERSION`.
 * Editing an existing key never counts: a body is frozen from the moment it
 * merges (`migration-append-only` holds that), so the fix is always a new
 * key. The check cannot tell whether the key's body is the right migration;
 * review and an upgrade-boot test decide that. Or the PR adds an
 * entry to `scripts/config-migration/no-migration.json` for each change, with
 * `path`, `change` and a `reason` a reviewer can check. Only entries the PR
 * adds count, so an old one can never cover a later change; an added entry
 * that matches nothing fails, so the file holds no guesses.
 *
 * WHAT NEEDS NEITHER. A removal or retype that puts the path back to exactly
 * what the last release has, because nobody was ever shipped the value it takes
 * away. Without this an auto-revert could never take out a PR that added a
 * setting: `scripts/ci/exact-revert-check.sh` lets the revert carry no reason
 * file. "The last release" is the newest `v*` tag on origin plus any newer
 * `release/v*` branch, which may be cut but not tagged yet. It is read only when
 * a removal or retype is not covered, and if it cannot be read the finding stands.
 * This holds only while the base has no `CONFIG_MIGRATIONS` key waiting for a
 * release: such a key runs on stored files at the next upgrade, so the last
 * release's shape alone no longer says what those files will hold.
 * A build of `main` may leave the key in a file; conf keeps and ignores it
 * (DOR-1221).
 *
 * Usage:
 *   pnpm check:config-migration                   HEAD's shape file is current
 *   pnpm check:config-migration -- --base <ref>   ...and the changes since <ref> are covered
 *   pnpm check:config-migration -- --update       rewrite the shape file from the schema
 *
 * Exit 0 pass, 1 a finding, 2 could not run (a ref git does not have, a file it
 * cannot read): a gate that cannot measure must not pass.
 *
 * @module scripts/config-migration/check-config-migration
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { UserConfigSchema } from '../../packages/shared/src/config-schema.ts';
import {
  acceptsAbsent,
  isOptionalWithoutDefault,
  onlyWidened,
  shapeOf,
  type ConfigShape,
} from './shape.ts';
import {
  MIGRATIONS_FILE,
  compareSemver,
  pendingKeys,
  readMigrationTable,
} from '../release/migration-table.ts';
import { exitOnHelp } from '../lib/gate-help.mjs';

/** The committed shape, repo-relative. */
export const SHAPE_PATH = 'scripts/config-migration/shape.json';

/** The written "no migration needed" entries, repo-relative. */
export const WAIVERS_PATH = 'scripts/config-migration/no-migration.json';

const ROOT = join(import.meta.dirname, '..', '..');
const UPDATE_COMMAND = 'pnpm check:config-migration -- --update';

/** How one path changed. */
export type ChangeKind = 'added' | 'removed' | 'retyped';

/** One change between two shapes. */
export interface ShapeChange {
  /** How it changed. */
  kind: ChangeKind;
  /** The path. */
  path: string;
  /** Its signature at the base. */
  before?: string;
  /** Its signature at HEAD. */
  after?: string;
  /** Set when the change needs no migration, saying why. */
  free?: string;
}

/** One "no migration needed" entry. */
export interface Waiver {
  /** The path, as the finding names it. */
  path: string;
  /** The change, as the finding names it. */
  change: ChangeKind;
  /** Why no migration is needed, in words a reviewer can check. */
  reason: string;
}

/** One release that counts as the last one. */
export interface Release {
  /** Its version, `X.Y.Z`. */
  version: string;
  /** Its config shape. */
  shape: ConfigShape;
  /** Its migrations file. */
  migrations: string;
}

/** Everything one run compares. */
export interface CheckInput {
  /** The shape at the base, or null when the base had no shape file yet. */
  base: ConfigShape | null;
  /** The shape at HEAD. */
  head: ConfigShape;
  /** The migrations file at the base, or null when it had none. */
  baseMigrations: string | null;
  /** The migrations file at HEAD. */
  headMigrations: string;
  /** HEAD's `VERSION`: the last release. */
  released: string;
  /** The waivers at the base. */
  baseWaivers: readonly Waiver[];
  /** The waivers at HEAD. */
  headWaivers: readonly Waiver[];
  /** Each release that counts as the last one; none when unread. */
  releases?: readonly Release[];
}

/** The parent of a path: `a.b[]` for `a.b[].c`, `a.b` for `a.b[]`, `''` at the top. */
export function parentPath(path: string): string {
  if (path.endsWith('[]')) return path.slice(0, -2);
  const dot = path.lastIndexOf('.');
  return dot === -1 ? '' : path.slice(0, dot);
}

/** Every change from `before` to `after`, each at the highest path it touches. */
export function shapeChanges(before: ConfigShape, after: ConfigShape): ShapeChange[] {
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const changed = new Set<string>();
  const under = (path: string) => {
    for (let parent = parentPath(path); parent; parent = parentPath(parent))
      if (changed.has(parent)) return true;
    return false;
  };
  const changes: ShapeChange[] = [];
  for (const path of paths) {
    const was = before[path];
    const now = after[path];
    if (was === now || under(path)) continue;
    if (was !== undefined && now !== undefined && onlyWidened(was, now)) continue;
    changed.add(path);
    if (was === undefined) {
      const free = !parentPath(path)
        ? acceptsAbsent(now!)
          ? 'a new top-level section, which conf writes from its defaults'
          : undefined
        : isOptionalWithoutDefault(now!)
          ? 'optional with no default, so there is nothing to write'
          : undefined;
      changes.push({ kind: 'added', path, after: now!, ...(free ? { free } : {}) });
    } else if (now === undefined) changes.push({ kind: 'removed', path, before: was });
    else changes.push({ kind: 'retyped', path, before: was, after: now });
  }
  return changes;
}

/**
 * The key the PR added to `CONFIG_MIGRATIONS` above `released`, or undefined.
 * A key at or below it would run for nobody already there, so it is no fix.
 */
export function addedMigrationKey(
  baseText: string | null,
  headText: string,
  released: string
): string | undefined {
  const base = new Set(baseText === null ? [] : readMigrationTable(baseText));
  return readMigrationTable(headText).find(
    (key) => !base.has(key) && compareSemver(key, released) > 0
  );
}

/** Parse the waiver file; throws on anything a reviewer could not check. */
export function readWaivers(text: string, where: string): Waiver[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${where} is not JSON`, { cause: error });
  }
  const list = (parsed as { waivers?: unknown } | null)?.waivers;
  if (!Array.isArray(list)) throw new Error(`${where} has no "waivers" list`);
  return list.map((item, index) => {
    const { path, change, reason } = (item ?? {}) as Record<string, unknown>;
    if (typeof path !== 'string' || !path)
      throw new Error(`${where} waiver ${index + 1} has no "path"`);
    if (change !== 'added' && change !== 'removed' && change !== 'retyped')
      throw new Error(
        `${where} waiver ${index + 1} needs "change": "added", "removed" or "retyped"`
      );
    if (typeof reason !== 'string' || reason.trim().split(/\s+/).length < 4)
      throw new Error(`${where} waiver ${index + 1} needs a "reason" of at least four words`);
    return { path, change, reason };
  });
}

/** Whether `head` has `path`, and everything under it, exactly as every release does. */
function matchesReleases(path: string, head: ConfigShape, releases: readonly Release[]): boolean {
  const within = (key: string) =>
    key === path || key.startsWith(`${path}.`) || key.startsWith(`${path}[]`);
  return (
    releases.length > 0 &&
    releases.every(({ shape }) =>
      [...Object.keys(head), ...Object.keys(shape)]
        .filter(within)
        .every((key) => head[key] === shape[key])
    )
  );
}

/**
 * The base's migration keys that the newest of `releases` does not run: those
 * above its version, and those merged too late to be in its table.
 */
function unreleasedKeys(baseMigrations: string | null, releases: readonly Release[]): string[] {
  const newest = [...releases].sort((a, b) => compareSemver(b.version, a.version))[0];
  if (!newest || baseMigrations === null) return [];
  const keys = readMigrationTable(baseMigrations);
  const above = pendingKeys(keys, newest.version);
  const shipped = readMigrationTable(newest.migrations);
  return keys.filter((key) => above.includes(key) || !shipped.includes(key));
}

/** Run the comparison; returns one line per finding, empty when the PR is covered. */
export function checkConfigMigration(input: CheckInput): { findings: string[]; notes: string[] } {
  if (input.base === null)
    return {
      findings: [],
      notes: [`the base has no ${SHAPE_PATH}, so there is nothing to compare`],
    };
  const changes = shapeChanges(input.base, input.head);
  const notes = changes
    .filter((change) => change.free)
    .map((change) => `${change.kind} ${change.path}: needs no migration, ${change.free}`);
  const needed = changes.filter((change) => !change.free);
  const key = addedMigrationKey(input.baseMigrations, input.headMigrations, input.released);
  const migration = key && `adds the key '${key}'`;
  const added = input.headWaivers.filter(
    (waiver) =>
      !input.baseWaivers.some(
        (old) =>
          old.path === waiver.path && old.change === waiver.change && old.reason === waiver.reason
      )
  );
  const releases = input.releases ?? [];
  const waiting = unreleasedKeys(input.baseMigrations, releases);
  const findings: string[] = [];
  if (migration && needed.length) notes.push(`covered: the PR ${migration} in ${MIGRATIONS_FILE}`);
  for (const change of migration ? [] : needed) {
    const waiver = added.find(
      (entry) => entry.path === change.path && entry.change === change.kind
    );
    if (waiver) notes.push(`${change.kind} ${change.path}: no migration, because ${waiver.reason}`);
    else if (
      change.kind !== 'added' &&
      !waiting.length &&
      matchesReleases(change.path, input.head, releases)
    )
      notes.push(
        `${change.kind} ${change.path}: needs no migration, the last release already has it this way`
      );
    else findings.push(describe(change));
  }
  for (const waiver of added)
    if (!changes.some((change) => change.path === waiver.path && change.kind === waiver.change))
      findings.push(
        `${WAIVERS_PATH}: the entry for ${waiver.change} ${waiver.path} matches no change in this PR. Remove it.`
      );
  return { findings, notes };
}

function describe(change: ShapeChange): string {
  const fix = `Add a migration key to ${MIGRATIONS_FILE} (the adding-config-fields skill), or add {"path": "${change.path}", "change": "${change.kind}", "reason": "..."} to ${WAIVERS_PATH} saying why none is needed.`;
  if (change.kind === 'added' && !parentPath(change.path))
    return `added ${change.path} (${change.after}): a top-level field with no default, which no stored file carries. ${fix}`;
  if (change.kind === 'added')
    return `added ${change.path} (${change.after}): conf never writes a new member into a section a stored file already holds. ${fix}`;
  if (change.kind === 'removed')
    return `removed ${change.path} (was ${change.before}): stored files still hold it, and a rename needs its value moved. ${fix}`;
  return `retyped ${change.path}: ${change.before} became ${change.after}, which refuses a value it used to accept. ${fix}`;
}

/** The shape of the live `UserConfigSchema`, read the way conf's bridge reads it. */
export function liveShape(): ConfigShape {
  return shapeOf(UserConfigSchema.toJSONSchema({ target: 'jsonSchema2019-09' }));
}

function serialize(shape: ConfigShape): string {
  return `${JSON.stringify(shape, null, 2)}\n`;
}

/**
 * Why the committed shape file is not the live schema's, or undefined when it
 * is. A stale file would move this PR's change onto the next PR's base.
 */
export function staleShape(committed: string, live: ConfigShape): string | undefined {
  if (committed === serialize(live)) return undefined;
  return `${SHAPE_PATH} does not match UserConfigSchema. Run \`${UPDATE_COMMAND}\` and commit the result.`;
}

function git(args: string[]): string {
  return execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** A file's text at `ref`, or null when that commit has no such file. */
function readAt(ref: string, path: string): string | null {
  try {
    return git(['show', `${ref}:${path}`]);
  } catch {
    return null;
  }
}

/**
 * The refs that count as the last release, from `git ls-remote` output: the
 * newest `vX.Y.Z` tag, and every `release/vX.Y.Z` branch newer than it.
 */
export function releaseRefs(lsRemote: string): { ref: string; sha: string; version: string }[] {
  const refs = lsRemote.split('\n').flatMap((line) => {
    const match = /^([0-9a-f]{40})\trefs\/(tags|heads\/release)\/v(\d+\.\d+\.\d+)$/.exec(line);
    return match ? [{ sha: match[1]!, tag: match[2] === 'tags', version: match[3]! }] : [];
  });
  const tags = refs.filter((ref) => ref.tag).sort((a, b) => compareSemver(b.version, a.version));
  const newest = tags[0];
  if (!newest) throw new Error('origin has no release tag');
  const cut = refs.filter((ref) => !ref.tag && compareSemver(ref.version, newest.version) > 0);
  return [newest, ...cut].map(({ sha, tag, version }) => ({
    ref: `${tag ? '' : 'release/'}v${version}`,
    sha,
    version,
  }));
}

/** What the gate reads of each ref {@link releaseRefs} names; throws if one cannot be read. */
function readReleases(): Release[] {
  const listed = git(['ls-remote', 'origin', 'refs/tags/v*', 'refs/heads/release/v*']);
  // `--depth` in a full clone would cut its history short, so only a shallow one asks for it.
  const depth = git(['rev-parse', '--is-shallow-repository']).trim() === 'true';
  return releaseRefs(listed).map(({ ref, sha, version }) => {
    if (readAt(sha, SHAPE_PATH) === null)
      git(['fetch', '--no-tags', ...(depth ? ['--depth=1'] : []), 'origin', sha]);
    const text = readAt(sha, SHAPE_PATH);
    if (text === null) throw new Error(`${ref} has no ${SHAPE_PATH}`);
    const migrations = readAt(sha, MIGRATIONS_FILE);
    if (migrations === null) throw new Error(`${ref} has no ${MIGRATIONS_FILE}`);
    return { version, shape: parseShape(text, `${SHAPE_PATH} at ${ref}`), migrations };
  });
}

function parseShape(text: string, where: string): ConfigShape {
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error(`${where} is not a path-to-signature map`);
  return parsed as ConfigShape;
}

/** Run the CLI over `argv`; returns the exit code. */
export function main(argv: readonly string[]): number {
  const live = liveShape();
  const shapeFile = join(ROOT, SHAPE_PATH);
  if (argv.includes('--update')) {
    writeFileSync(shapeFile, serialize(live));
    console.log(`config-migration: wrote ${Object.keys(live).length} paths to ${SHAPE_PATH}`);
    return 0;
  }
  const stale = staleShape(readFileSync(shapeFile, 'utf8'), live);
  if (stale) {
    console.error(`config-migration: ${stale}`);
    return 1;
  }
  const at = argv.indexOf('--base');
  if (at === -1) {
    console.log(`config-migration: ${SHAPE_PATH} is current. Pass --base <ref> to check changes.`);
    return 0;
  }
  const base = argv[at + 1];
  if (!base) throw new Error('--base needs a ref');
  try {
    git(['cat-file', '-e', `${base}^{commit}`]);
  } catch (error) {
    throw new Error(`--base ${base} is not a commit this checkout has`, { cause: error });
  }
  const baseShape = readAt(base, SHAPE_PATH);
  const baseWaivers = readAt(base, WAIVERS_PATH);
  const input: CheckInput = {
    base: baseShape === null ? null : parseShape(baseShape, `${SHAPE_PATH} at ${base}`),
    head: live,
    baseMigrations: readAt(base, MIGRATIONS_FILE),
    headMigrations: readFileSync(join(ROOT, MIGRATIONS_FILE), 'utf8'),
    released: readFileSync(join(ROOT, 'VERSION'), 'utf8').trim(),
    baseWaivers: baseWaivers === null ? [] : readWaivers(baseWaivers, `${WAIVERS_PATH} at ${base}`),
    headWaivers: readWaivers(readFileSync(join(ROOT, WAIVERS_PATH), 'utf8'), WAIVERS_PATH),
  };
  let { findings, notes } = checkConfigMigration(input);
  if (findings.some((finding) => /^(removed|retyped) /.test(finding))) {
    try {
      ({ findings, notes } = checkConfigMigration({ ...input, releases: readReleases() }));
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      console.error(`config-migration: could not compare with the last release: ${why}`);
    }
  }
  for (const note of notes) console.log(`config-migration: ${note}`);
  if (!findings.length) {
    console.log('config-migration: every config shape change is covered.');
    return 0;
  }
  console.error(`config-migration: ${findings.length} change(s) need a migration or a reason:`);
  for (const finding of findings) console.error(`  ${finding}`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  exitOnHelp(import.meta.url);
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(
      `config-migration: cannot run: ${error instanceof Error ? error.message : String(error)}`
    );
    process.exit(2);
  }
}
