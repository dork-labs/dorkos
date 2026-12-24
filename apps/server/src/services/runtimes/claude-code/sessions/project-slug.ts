/**
 * The working-directory → project-slug mapping the Claude Agent SDK uses to name
 * a session's transcript directory (`{claudeRoot}/projects/{slug}/`).
 *
 * DorkOS does not own this name — the SDK subprocess writes it and DorkOS reads
 * it — so this module exists to mirror the SDK's computation EXACTLY. Any
 * divergence is silent and total: DorkOS looks in a directory that does not
 * exist, `readdir` returns ENOENT, the listing degrades to "no sessions here",
 * and a session that is sitting on disk cold-starts instead of resuming
 * (DOR-782).
 *
 * The SDK does not export a helper for this, so it is reimplemented from the
 * shipped bundle at 0.3.177 (`sdk.mjs` → `So`, `My`, `a6`, `Di`; the native CLI
 * carries the identical logic and the `realpathSync` entry point). Verified
 * against 104 real transcript directories on a developer machine, and the hash
 * verified byte-identically against an on-disk 207-character truncated name.
 *
 * Re-checked against 0.3.224's `sdk.mjs` on 2026-08-07 and against **0.3.268's**
 * on 2026-09-11. A changed slug scheme would point every transcript read at the
 * wrong directory with no type error and no failing test, so this is re-read on
 * every bump. **The algorithm is unchanged at both.** 0.3.224 lifted the
 * dash-replace into its own helper; 0.3.268 changed nothing but names again.
 *
 * **Cite strings, never minified symbols.** The 0.3.177 note named four
 * (`So`, `My`, `a6`, `Di`); every one of them had moved by 0.3.224, and every
 * 0.3.224 name had moved again by 0.3.268. What survives a bump is the source
 * text, so that is what to grep for: `e.replace(/[^a-zA-Z0-9]/g,"-")` for the
 * sanitizer, `t=(t<<5)-t+e.charCodeAt(n)|0` for the hash body, `=200` for the
 * cut, and `Math.abs(…).toString(36)` for the suffix. At 0.3.268 all four are
 * character-for-character what they were, the cut is still 200, and the appended
 * base36 hash is still taken over the ORIGINAL path rather than the replaced
 * string. 0.3.224's fix was on the lookup side (disambiguating two paths that
 * share a sanitized prefix), which this module gets for free.
 *
 * Three clauses matter and all three were missing before DOR-782 — a symlinked
 * checkout, a decomposed-Unicode path on macOS, and a path past 200 characters
 * each produced a slug that pointed nowhere.
 *
 * **A second cut since 0.3.339** (Claude Code 2.1.339, the fix for chats not
 * saving on encrypted Linux home folders). Re-read at 0.3.357. After the 200
 * cut, a slug past 143 characters is cut again — but only on Linux, and only
 * when the account folder's filesystem refuses a 144-character name. The
 * strings to grep for: `hk=143`, `process.platform!=="linux"`,
 * `"x".repeat(hk+1)`, `code==="ENAMETOOLONG"` for the gate, and
 * `C_("sha256").update(e).digest("hex").slice(0,16)` plus
 * `t.slice(0,hk-n.length)+n` for the cut. The hash is again over the ORIGINAL
 * path. See {@link cutsLongNames} for the gate.
 *
 * The SDK's lookup also falls back to the old, 200-cut name when the two
 * differ. That fallback is deliberately NOT mirrored: where the cut applies,
 * the filesystem refuses the old name, so before 0.3.339 the save failed and no
 * folder under the old name can exist. The cut needs the account folder, so
 * every caller that knows it passes it.
 *
 * @module services/runtimes/claude-code/sessions/project-slug
 */
import { createHash } from 'crypto';
import { existsSync, lstatSync, realpathSync } from 'fs';
import path from 'path';

/**
 * Slug length past which the SDK truncates and appends a hash. Its `Di = 200`.
 */
const PROJECT_SLUG_MAX_LENGTH = 200;

/**
 * Slug length past which the SDK cuts a second time where the filesystem
 * refuses long names (its `hk=143`, the eCryptfs name limit).
 */
const SHORT_NAME_MAX_LENGTH = 143;

/** Characters the second cut keeps: 143 minus `-` and 16 hex characters. */
const SHORT_NAME_KEEP = SHORT_NAME_MAX_LENGTH - 17;

/** Whether each account folder's filesystem refuses long names, probed once. */
const longNameCuts = new Map<string, boolean>();

/**
 * Whether the SDK applies its 143 cut for an account folder: Linux only, and
 * only when naming a 144-character file there fails with `ENAMETOOLONG`.
 *
 * Mirrors the SDK's probe exactly: it `lstat`s `"x".repeat(144)` inside the
 * first of `<root>/projects` and `<root>` that exists, else inside the root's
 * parent. A missing file (`ENOENT`) means the name fits, so no cut. Remembered
 * per folder, as the SDK remembers it per process.
 *
 * @param claudeRoot - The account folder (`CLAUDE_CONFIG_DIR`).
 */
function cutsLongNames(claudeRoot: string): boolean {
  if (process.platform !== 'linux') return false;
  const known = longNameCuts.get(claudeRoot);
  if (known !== undefined) return known;
  const dir =
    [path.join(claudeRoot, 'projects'), claudeRoot].find((candidate) => existsSync(candidate)) ??
    path.dirname(claudeRoot);
  let cuts = false;
  try {
    lstatSync(path.join(dir, 'x'.repeat(SHORT_NAME_MAX_LENGTH + 1)));
  } catch (err) {
    cuts = err instanceof Error && 'code' in err && err.code === 'ENAMETOOLONG';
  }
  longNameCuts.set(claudeRoot, cuts);
  return cuts;
}

/**
 * The SDK's string hash (`sdk.mjs`'s `My`): `h = h * 31 + charCode`, seeded at
 * 0, truncated to a signed 32-bit int on EVERY iteration, over UTF-16 code
 * units.
 *
 * Each detail is load-bearing for byte-identical output, so none of it may be
 * "cleaned up": the per-iteration `| 0` is what makes it 32-bit (a plain
 * accumulate then truncate gives a different number), and the caller must take
 * `Math.abs` rather than `>>> 0` — the two disagree for every negative hash.
 */
function pathHash(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = ((hash << 5) - hash + value.charCodeAt(i)) | 0;
  }
  return hash;
}

/**
 * Apply the SDK's Unicode normalization, which is **macOS-only** (`sdk.mjs`'s
 * `Or`/`fT`: `process.platform === "darwin" ? e.normalize("NFC") : e`).
 *
 * The gate is not incidental and must be mirrored, not "improved". HFS+/APFS
 * hand back decomposed (NFD) filenames, so on macOS the SDK folds them to NFC
 * before slugging; every other platform stores the bytes it was given, and
 * normalizing there would rewrite a path the SDK left alone — turning parity
 * into a new divergence on exactly the platforms that do not have the problem.
 */
function normalizeLikeSdk(value: string): string {
  return process.platform === 'darwin' ? value.normalize('NFC') : value;
}

/**
 * Put a working directory into the canonical form the SDK slugs: resolved
 * against the process cwd, then through `realpath`, then (on macOS) NFC.
 *
 * `realpath` is why a symlinked checkout works at all — the agent subprocess
 * runs in the real directory, so that is the name its transcript lands under.
 * A path that cannot be resolved (deleted, or not yet created) falls back to
 * the resolved-but-unfollowed path, which is exactly what the SDK does with its
 * own failure, so a brand-new session still gets the name it will be written
 * under.
 *
 * That fallback DELIBERATELY diverges from `lib/boundary.ts`, which stopped
 * resolving unresolvable paths lexically in DOR-1185 and now confines them
 * through their deepest existing ancestor. The divergence is the point: this
 * function computes a NAME that must match the SDK's byte for byte, and the SDK
 * falls back lexically. Being cleverer here would invent a slug the SDK never
 * writes, and the transcript would be looked for where it is not. Nothing is
 * authorized by this path — the boundary is asked separately, by the validator,
 * before any turn runs.
 *
 * @param cwd - A working directory, absolute or relative. Defaults to `.`.
 */
export function canonicalizeCwd(cwd?: string): string {
  const resolved = path.resolve(cwd ?? '.');
  let real: string;
  try {
    real = realpathSync(resolved);
  } catch {
    real = resolved;
  }
  return normalizeLikeSdk(real);
}

/**
 * Slug a CANONICAL path — feed it {@link canonicalizeCwd} output, never a raw
 * cwd, or the realpath/NFC clauses are skipped and the result can point nowhere.
 *
 * Every non-alphanumeric character becomes a dash. Past
 * {@link PROJECT_SLUG_MAX_LENGTH} the slug is truncated and a base36 hash is
 * appended — of the ORIGINAL path, not of the replaced string, which is the
 * detail an approximation gets wrong.
 *
 * Then, past {@link SHORT_NAME_MAX_LENGTH}, where {@link cutsLongNames} says the
 * account folder refuses long names, the result is cut to
 * {@link SHORT_NAME_KEEP} characters plus `-` and the first 16 hex characters
 * of the sha256 of the original path. Without `claudeRoot` that second cut is
 * never applied, so name the account folder whenever the caller knows it.
 *
 * @param canonicalPath - An already-canonicalized absolute path.
 * @param claudeRoot - The account folder the transcript lives under, if known.
 */
export function slugForCanonicalPath(canonicalPath: string, claudeRoot?: string | null): string {
  const replaced = canonicalPath.replace(/[^a-zA-Z0-9]/g, '-');
  const slug =
    replaced.length <= PROJECT_SLUG_MAX_LENGTH
      ? replaced
      : `${replaced.slice(0, PROJECT_SLUG_MAX_LENGTH)}-${Math.abs(pathHash(canonicalPath)).toString(36)}`;
  if (slug.length <= SHORT_NAME_MAX_LENGTH || !claudeRoot || !cutsLongNames(claudeRoot)) {
    return slug;
  }
  const hash = createHash('sha256').update(canonicalPath).digest('hex').slice(0, 16);
  return `${slug.slice(0, SHORT_NAME_KEEP)}-${hash}`;
}

/**
 * The SDK project-slug for a working directory: {@link canonicalizeCwd} then
 * {@link slugForCanonicalPath}.
 *
 * @param cwd - The session's working directory.
 * @param claudeRoot - The account folder the transcript lives under, if known.
 */
export function projectSlug(cwd: string, claudeRoot?: string | null): string {
  return slugForCanonicalPath(canonicalizeCwd(cwd), claudeRoot);
}

/**
 * Where a Claude Code session's transcript lives: `<account>/projects/<slug>/<id>.jsonl`.
 *
 * @param accountPath - The account folder the session ran in, or `null`.
 * @param cwd - The session's folder.
 * @param sessionId - The session's id.
 */
export function claudeTranscriptPath(
  accountPath: string | null,
  cwd: string,
  sessionId: string
): string | null {
  if (!accountPath) return null;
  return path.join(accountPath, 'projects', projectSlug(cwd, accountPath), `${sessionId}.jsonl`);
}

/**
 * Which transcript-directory names could hold a session running at `cwd` **or
 * anywhere inside it** — a READ SCOPE, never a membership rule.
 *
 * A session started at `<project>/packages/api` gets its own slug directory, so
 * a listing that reads only `<project>`'s slug never sees it (DOR-1550). This
 * says which directories are worth opening; whether a session found in one of
 * them really belongs to the project is decided afterwards, and only, by
 * `isWithinDirectory` from `@dorkos/shared/paths`.
 *
 * The scope may over-select and must never under-select, because a name it
 * rejects is a directory nobody opens. Two properties make that hold:
 *
 *   * Every non-alphanumeric character becomes a dash, path separators
 *     included, so a directory INSIDE `cwd` always slugs as this slug, a dash,
 *     and more. Over-selection is the price: `~/work/app-2` also starts with
 *     `~/work/app` plus a dash, and it is the predicate downstream — comparing
 *     whole path segments — that throws it back out.
 *   * Both sides are canonicalized the same way ({@link canonicalizeCwd}), so a
 *     project reached through a symlink and the subfolder sessions the SDK
 *     filed under its real name still line up.
 *
 * The one shape prefix reasoning cannot survive is a slug the SDK TRUNCATED: a
 * hash of the whole path is appended past
 * {@link PROJECT_SLUG_MAX_LENGTH}, and a subfolder's hash differs from its
 * project's, so the two names diverge at the cut. Such a project accepts EVERY
 * directory rather than silently losing its subtree — slower, never wrong.
 * On Linux the 143 cut keeps only {@link SHORT_NAME_KEEP} characters, so there
 * the same holds for any project slug longer than that.
 *
 * @param cwd - The project's working directory.
 * @returns A predicate over the plain directory names found in a
 *   `{claudeRoot}/projects` directory.
 */
export function subtreeSlugScope(cwd: string): (slugDirName: string) => boolean {
  const replaced = canonicalizeCwd(cwd).replace(/[^a-zA-Z0-9]/g, '-');
  const limit = process.platform === 'linux' ? SHORT_NAME_KEEP : PROJECT_SLUG_MAX_LENGTH;
  if (replaced.length > limit) return () => true;
  const nested = `${replaced}-`;
  return (slugDirName) => slugDirName === replaced || slugDirName.startsWith(nested);
}
