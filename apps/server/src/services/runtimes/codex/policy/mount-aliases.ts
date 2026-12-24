/**
 * On Linux, the same folder can show at more than one place: a second mount of
 * the same filesystem (a bind mount, or the filesystem's top mounted again)
 * shows everything below its root there too. A protected path keeps its rule
 * at every such place, so each hidden or read-only entry is repeated at each
 * place this host's `/proc/self/mountinfo` shows it.
 *
 * An exact entry is repeated where its real path shows; a glob where its base
 * folder shows. A mount whose root lies inside a protected folder shows part
 * of it, so its mount point gets the folder's rule whole, and a deep glob's
 * rule over the same name. A path that does not exist yet has nothing to show.
 *
 * @module services/runtimes/codex/policy/mount-aliases
 */
import fs from 'node:fs';
import path from 'node:path';
import { codexGlobLiteral } from './codex-path-keys.js';

type Access = 'read' | 'deny';

/** Characters that make Codex read part of a key as glob syntax. */
const GLOB_CHARS = /[*?[\]{}]/;

/** One mount: its filesystem, the folder of it shown, and where. */
interface Mount {
  readonly device: string;
  readonly root: string;
  readonly point: string;
}

/** A `mountinfo` field, its octal escapes read. */
const unescape = (field: string) =>
  field.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8)));

/**
 * Every mount `mountinfo` lists.
 *
 * @param mountinfo - The text of `/proc/self/mountinfo`.
 * @internal Exported for testing.
 */
export function parseMounts(mountinfo: string): Mount[] {
  const mounts: Mount[] = [];
  for (const line of mountinfo.split('\n')) {
    const [, , device, root, point] = line.split(' ');
    if (device && root && point)
      mounts.push({ device, root: unescape(root), point: unescape(point) });
  }
  return mounts;
}

/** Whether `file` is `dir` or inside it. */
const within = (file: string, dir: string) =>
  file === dir || dir === '/' || file.startsWith(dir + '/');

/**
 * Every other place `real` shows, by the mounts of its filesystem, and every
 * place a mount shows part of it whole: a mount whose root lies inside it.
 */
function placesOf(real: string, mounts: readonly Mount[]): { places: string[]; parts: string[] } {
  // The deepest mount over a path shows it; of two at one place, the later one.
  let holder: Mount | undefined;
  for (const mount of mounts)
    if (within(real, mount.point) && mount.point.length >= (holder?.point.length ?? 0))
      holder = mount;
  if (holder === undefined) return { places: [], parts: [] };
  const inside = path.posix.join(holder.root, path.posix.relative(holder.point, real));
  const places = new Set<string>();
  const parts = new Set<string>();
  for (const mount of mounts) {
    if (mount.device !== holder.device) continue;
    if (within(inside, mount.root)) {
      const place = path.posix.join(mount.point, path.posix.relative(mount.root, inside));
      if (place !== real) places.add(place);
    } else if (within(mount.root, inside) && !within(mount.point, real)) parts.add(mount.point);
  }
  return { places: [...places].sort(), parts: [...parts].sort() };
}

/** The real host's mounts and paths. */
const host = {
  mountinfo() {
    try {
      return fs.readFileSync('/proc/self/mountinfo', 'utf8');
    } catch {
      return '';
    }
  },
  realpath(file: string) {
    try {
      return fs.realpathSync.native(file);
    } catch {
      return undefined;
    }
  },
};

/**
 * The entries, with each hidden or read-only one repeated at every other place
 * a mount shows it. A repeat never weakens a rule already there.
 *
 * @param entries - The rendered profile entries.
 * @param globs - The keys built as globs; each repeated glob is added to it.
 * @param linuxBelowFull - Whether the profile is for Linux below Full.
 * @param seen - The host's mounts and real paths; the real host by default.
 */
export function withMountAliases(
  entries: Readonly<Record<string, Access>>,
  globs: Set<string>,
  linuxBelowFull: boolean,
  seen: { mountinfo(): string; realpath(file: string): string | undefined } = host
): Record<string, Access> {
  const result: Record<string, Access> = { ...entries };
  const mounts = parseMounts(seen.mountinfo());
  if (mounts.length < 2) return result;
  const add = (key: string, access: Access) => {
    if (result[key] !== 'deny') result[key] = access;
  };
  for (const [key, access] of Object.entries(entries)) {
    if (!path.isAbsolute(key)) continue;
    if (!globs.has(key)) {
      const real = seen.realpath(key);
      if (real === undefined) continue;
      const { places, parts } = placesOf(real, mounts);
      for (const place of [...places, ...parts]) add(place, access);
      continue;
    }
    const base = key.slice(0, key.lastIndexOf('/', key.search(GLOB_CHARS))) || '/';
    const real = seen.realpath(base);
    if (real === undefined) continue;
    const rest = key.slice(base.length);
    const { places, parts } = placesOf(real, mounts);
    // A part of the base matches the same deep name; a shallow name lies in the base alone.
    for (const place of [...places, ...(rest.startsWith('/**/') ? parts : [])]) {
      const repeated = codexGlobLiteral(place, linuxBelowFull) + rest;
      add(repeated, access);
      globs.add(repeated);
    }
  }
  return result;
}
