/**
 * An operation may not stop being `stable` by accident: a route that moves onto
 * the capability mount is `preview` unless its `http` surface says otherwise.
 * An operation that is gone or whose path changed is not judged; a renamed
 * `{param}` is the same operation.
 *
 * @module scripts/api-lint/lost-stable
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as api from '../../packages/api-client/scripts/api-document.ts';
import { erasedPath, operations, parseSpec } from './document.ts';

const FRAGMENTS = 'changelog/unreleased';

/**
 * One line per operation published as `stable` at the base that is no longer
 * `stable` here, unless one bullet of a changelog fragment this change adds
 * holds its name in backticks and its new label.
 *
 * @param root - The repository.
 * @param base - The base commit.
 * @throws If git or a file cannot be read: a gate that cannot measure must not pass.
 */
export function lostStable(root: string, base: string): string[] {
  const options = { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 } as const;
  const git = (...args: string[]) => execFileSync('git', args, options);
  const here = (path: string) => readFileSync(join(root, path), 'utf8');
  const spec = (path: string) => parseSpec(here(path), path);

  const old = git('ls-tree', '--name-only', base, `${FRAGMENTS}/`).split('\n');
  const bullets = readdirSync(join(root, FRAGMENTS))
    .map((file) => `${FRAGMENTS}/${file}`)
    .filter((file) => file.endsWith('.md') && !old.includes(file))
    .flatMap((file) => here(file).split(/^- /m).slice(1).map(erasedPath));

  const document = api.PUBLISHED_DOCUMENT_PATH;
  const before = parseSpec(git('show', `${base}:${document}`), `${document} at ${base}`);
  const now = api.mergeInternalPart(spec(document), spec(api.INTERNAL_PART_PATH));
  const name = (o: { method: string; path: string }) => `${o.method.toUpperCase()} ${o.path}`;
  const today = new Map(operations(now).map((o) => [erasedPath(name(o)), o]));
  return operations(before).flatMap((was) => {
    const route = erasedPath(name(was));
    const is = today.get(route);
    const label = is?.op['x-stability'];
    if (was.op['x-stability'] !== 'stable' || !is || label === 'stable') return [];
    const said = new RegExp(`\\b${label}\\b`);
    if (bullets.some((b) => b.includes(`\`${route}\``) && said.test(b))) return [];
    return `lost-stable: ${name(is)} was stable and is now ${label}. Add \`stability: 'stable'\` to the capability, or say so in a changelog fragment (one bullet with \`${name(is)}\` in backticks and the word ${label}).`;
  });
}
