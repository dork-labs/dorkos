import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { brokenPromises } from '../api-lint/lost-stable.ts';

const repo = mkdtempSync(join(tmpdir(), 'api-lint-stable-'));
afterAll(() => rmSync(repo, { recursive: true, force: true }));
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
const write = (path: string, text: string) => writeFileSync(join(repo, path), text);
/** Publish one GET with its label and id, beside a preview operation with an id of its own. */
const publish = (path: string, label: string, operationId = 'x.get', previewId = 'y.list') =>
  write(
    'docs/api/openapi.json',
    JSON.stringify({
      paths: {
        [path]: { get: { 'x-stability': label, operationId } },
        '/api/preview': { get: { 'x-stability': 'preview', operationId: previewId } },
      },
    })
  );
const say = (text: string) => write('changelog/unreleased/new.md', `### Changed\n\n- ${text}\n`);

mkdirSync(join(repo, 'docs/api'), { recursive: true });
mkdirSync(join(repo, 'changelog/unreleased'), { recursive: true });
write('docs/api/openapi-internal.json', '{"paths":{}}');
const OLD_NOTE = '- `GET /api/x/{id}` is now preview, and `x.get` is now `x.announced_before`.\n';
write('changelog/unreleased/old.md', OLD_NOTE);
write('CHANGELOG.md', '# Changelog\n\n- `x.get` is now `x.released_before`.\n');
publish('/api/x/{id}', 'stable');
git('init', '-q');
git('add', '-A');
git('-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'commit', '-qm', 'base');
beforeEach(() => {
  say('Something else.');
  write('changelog/unreleased/old.md', OLD_NOTE);
  write('CHANGELOG.md', '# Changelog\n\n- `x.get` is now `x.released_before`.\n');
});

it('names an operation that stopped being stable, and the fix', () => {
  publish('/api/x/{id}', 'preview');
  const [line] = brokenPromises(repo, 'HEAD');
  expect(line).toContain('GET /api/x/{id} was stable and is now preview');
  expect(line).toContain("Add `stability: 'stable'` to the capability, or say so in a changelog");
});

it('follows a renamed parameter, and leaves a removed operation alone', () => {
  publish('/api/x/{xId}', 'stable');
  expect(brokenPromises(repo, 'HEAD')).toEqual([]);
  publish('/api/x/{xId}', 'internal');
  expect(brokenPromises(repo, 'HEAD')).toHaveLength(1);
  publish('/api/y', 'preview');
  expect(brokenPromises(repo, 'HEAD')).toEqual([]);
});

it('accepts only a new fragment bullet with the operation and its new label', () => {
  publish('/api/x/{id}', 'preview');
  say('`GET /api/x/{id}` is now preview.');
  expect(brokenPromises(repo, 'HEAD')).toEqual([]);
  say('`GET /api/x/{id}` moved.\n- Add a preview of files.');
  expect(brokenPromises(repo, 'HEAD')).toHaveLength(1);
  say('`GET /api/x/{id}/health` is now preview.');
  expect(brokenPromises(repo, 'HEAD')).toHaveLength(1);
});

it('names a stable operation whose id changed, both ids, and what to write', () => {
  publish('/api/x/{xId}', 'stable', 'x.read');
  const [line, ...more] = brokenPromises(repo, 'HEAD');
  expect(more).toEqual([]);
  expect(line).toContain('GET /api/x/{xId} had the operationId x.get and now has x.read');
  expect(line).toContain('"`x.get` is now `x.read`"');
});

it('leaves a kept id and a preview operation alone', () => {
  publish('/api/x/{id}', 'stable');
  expect(brokenPromises(repo, 'HEAD')).toEqual([]);
  publish('/api/x/{id}', 'stable', 'x.get', 'y.list_all');
  expect(brokenPromises(repo, 'HEAD')).toEqual([]);
});

it('accepts a rename only when one note names both whole ids', () => {
  publish('/api/x/{id}', 'stable', 'x.read');
  say('Two names changed:\n  - `x.get` is now `x.read`.');
  expect(brokenPromises(repo, 'HEAD')).toEqual([]);
  // One id, the other as part of a longer one, or both only in the commit titles it covers.
  for (const text of ['`x.get` has a new name.', '`x.read` is new.', '`x.get` is `x.read_all`.']) {
    say(text);
    expect(brokenPromises(repo, 'HEAD'), text).toHaveLength(1);
  }
  write('changelog/unreleased/new.md', "---\ncovers:\n  - 'x.get is x.read'\n---\n\n- Other.\n");
  expect(brokenPromises(repo, 'HEAD')).toHaveLength(1);
});

it('counts a note in a fragment this change edits, never one that was already there', () => {
  publish('/api/x/{id}', 'stable', 'x.announced_before');
  expect(brokenPromises(repo, 'HEAD')).toHaveLength(1);
  publish('/api/x/{id}', 'stable', 'x.read');
  write('changelog/unreleased/old.md', `${OLD_NOTE}- \`x.get\` is now \`x.read\`.\n`);
  expect(brokenPromises(repo, 'HEAD')).toEqual([]);
});

it('counts a note a release moved into the changelog, never an older release note', () => {
  rmSync(join(repo, 'changelog/unreleased/old.md'));
  publish('/api/x/{id}', 'stable', 'x.released_before');
  expect(brokenPromises(repo, 'HEAD')).toHaveLength(1);
  publish('/api/x/{id}', 'stable', 'x.read');
  write('CHANGELOG.md', '# Changelog\n\n- `x.get` is now `x.read`.\n');
  expect(brokenPromises(repo, 'HEAD')).toEqual([]);
});

it('lets a revert take back a rename and its note together', () => {
  publish('/api/x/{id}', 'stable', 'x.announced_before');
  rmSync(join(repo, 'changelog/unreleased/old.md'));
  expect(brokenPromises(repo, 'HEAD')).toEqual([]);
});
