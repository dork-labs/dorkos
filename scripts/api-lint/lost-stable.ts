/**
 * Two promises a `stable` operation makes, held against the base commit:
 *
 * - it does not stop being `stable` by accident: a route that moves onto the
 *   capability mount is `preview` unless its `http` surface says otherwise;
 * - it keeps its `operationId`, the name a generated client calls it by, or a
 *   changelog note names the old id and the new one.
 *
 * An operation that is gone or whose path changed is not judged; a renamed
 * `{param}` is the same operation.
 *
 * @module scripts/api-lint/lost-stable
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as api from '../../packages/api-client/scripts/api-document.ts';
import { erasedPath, operations, parseSpec } from './document.ts';

const FRAGMENTS = 'changelog/unreleased';
const CHANGELOG = 'CHANGELOG.md';

/** What this change says in the changelog, read once per run. */
interface Said {
  /** Every bullet of a fragment this change adds, `{param}` names erased. */
  bullets: string[];
  /**
   * What names a renamed id, one text per file, without frontmatter:
   *
   * - each fragment this change adds or edits;
   * - each fragment it edits or deletes, as the base had it: a revert of a
   *   rename no release has shipped takes its note away with it;
   * - the lines it adds to `CHANGELOG.md`, where a release moves the fragments.
   */
  notes: string[];
}

/** Whether a text holds this exact id or label, not a longer one it is part of. */
function names(text: string, id: string): boolean {
  const literal = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\w.-])${literal}(?![\\w-]|\\.\\w)`).test(text);
}

/**
 * One line per operation published as `stable` at the base that breaks a
 * promise here:
 *
 * - `lost-stable`: it is no longer `stable`, and no one bullet of a changelog
 *   fragment this change adds holds its name in backticks and its new label;
 * - `renamed-id`: its `operationId` changed, and no one changelog note of this
 *   change names both ids.
 *
 * @param root - The repository.
 * @param base - The base commit.
 * @throws If git or a file cannot be read: a gate that cannot measure must not pass.
 */
export function brokenPromises(root: string, base: string): string[] {
  const options = { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 } as const;
  const git = (...args: string[]) => execFileSync('git', args, options);
  const here = (path: string) => readFileSync(join(root, path), 'utf8');
  const spec = (path: string) => parseSpec(here(path), path);

  const readSaid = (): Said => {
    // `-z`: without it git quotes a name that is not plain ASCII.
    const list = (...args: string[]) =>
      git(...args)
        .split('\0')
        .filter(Boolean);
    const old = list('ls-tree', '-z', '--name-only', base, CHANGELOG, `${FRAGMENTS}/`);
    const changed = list('diff', '-z', '--no-renames', '--name-only', base, '--', FRAGMENTS);
    const at = (path: string) => git('show', `${base}:${path}`);
    const isNote = (file: string) => file.endsWith('.md');
    const notesHere = readdirSync(join(root, FRAGMENTS))
      .map((file) => `${FRAGMENTS}/${file}`)
      .filter(isNote);
    // An untracked fragment is not in the diff, so a local run counts it here.
    const added = notesHere.filter((file) => !old.includes(file));
    const edited = notesHere.filter((file) => old.includes(file) && changed.includes(file));
    const editedOrGone = changed.filter((file) => isNote(file) && old.includes(file));
    const released = new Set(old.includes(CHANGELOG) ? at(CHANGELOG).split('\n') : []);
    const changelog = existsSync(join(root, CHANGELOG)) ? here(CHANGELOG).split('\n') : [];
    const fragments = [...added.map(here), ...edited.map(here), ...editedOrGone.map(at)];
    return {
      bullets: added.flatMap((file) => here(file).split(/^- /m).slice(1).map(erasedPath)),
      notes: [
        ...fragments.map((text) => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')),
        changelog.filter((line) => !released.has(line)).join('\n'),
      ],
    };
  };
  const said = readSaid();

  const document = api.PUBLISHED_DOCUMENT_PATH;
  const before = parseSpec(git('show', `${base}:${document}`), `${document} at ${base}`);
  const now = api.mergeInternalPart(spec(document), spec(api.INTERNAL_PART_PATH));
  const name = (o: { method: string; path: string }) => `${o.method.toUpperCase()} ${o.path}`;
  const today = new Map(operations(now).map((o) => [erasedPath(name(o)), o]));

  return operations(before).flatMap((was) => {
    const route = erasedPath(name(was));
    const is = today.get(route);
    if (was.op['x-stability'] !== 'stable' || !is) return [];
    const lines: string[] = [];

    const label = is.op['x-stability'];
    if (
      label !== 'stable' &&
      !said.bullets.some((b) => b.includes(`\`${route}\``) && names(b, String(label)))
    )
      lines.push(
        `lost-stable: ${name(is)} was stable and is now ${label}. Add \`stability: 'stable'\` to the capability, or say so in a changelog fragment (one bullet with \`${name(is)}\` in backticks and the word ${label}).`
      );

    const [oldId, newId] = [was.op.operationId, is.op.operationId];
    if (
      typeof oldId === 'string' &&
      typeof newId === 'string' &&
      oldId !== newId &&
      !said.notes.some((note) => names(note, oldId) && names(note, newId))
    )
      lines.push(
        `renamed-id: ${name(is)} had the operationId ${oldId} and now has ${newId}. A generated client calls it by that name. Keep the old id, or name both in one changelog fragment, under "### Note for people upgrading": "\`${oldId}\` is now \`${newId}\`".`
      );
    return lines;
  });
}
