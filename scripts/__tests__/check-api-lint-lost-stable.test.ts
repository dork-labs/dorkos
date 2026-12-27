import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { lostStable } from '../api-lint/lost-stable.ts';

const repo = mkdtempSync(join(tmpdir(), 'api-lint-stable-'));
afterAll(() => rmSync(repo, { recursive: true, force: true }));
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
const write = (path: string, text: string) => writeFileSync(join(repo, path), text);
/** Publish one GET with its label. */
const publish = (path: string, label: string) =>
  write(
    'docs/api/openapi.json',
    JSON.stringify({ paths: { [path]: { get: { 'x-stability': label } } } })
  );
const say = (text: string) => write('changelog/unreleased/new.md', `### Changed\n\n- ${text}\n`);

mkdirSync(join(repo, 'docs/api'), { recursive: true });
mkdirSync(join(repo, 'changelog/unreleased'), { recursive: true });
write('docs/api/openapi-internal.json', '{"paths":{}}');
write('changelog/unreleased/old.md', '- `GET /api/x/{id}` is now preview.\n');
publish('/api/x/{id}', 'stable');
git('init', '-q');
git('add', '-A');
git('-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'commit', '-qm', 'base');
beforeEach(() => say('Something else.'));

it('names an operation that stopped being stable, and the fix', () => {
  publish('/api/x/{id}', 'preview');
  const [line] = lostStable(repo, 'HEAD');
  expect(line).toContain('GET /api/x/{id} was stable and is now preview');
  expect(line).toContain("Add `stability: 'stable'` to the capability, or say so in a changelog");
});

it('follows a renamed parameter, and leaves a removed operation alone', () => {
  publish('/api/x/{xId}', 'stable');
  expect(lostStable(repo, 'HEAD')).toEqual([]);
  publish('/api/x/{xId}', 'internal');
  expect(lostStable(repo, 'HEAD')).toHaveLength(1);
  publish('/api/y', 'preview');
  expect(lostStable(repo, 'HEAD')).toEqual([]);
});

it('accepts only a new fragment bullet with the operation and its new label', () => {
  publish('/api/x/{id}', 'preview');
  say('`GET /api/x/{id}` is now preview.');
  expect(lostStable(repo, 'HEAD')).toEqual([]);
  say('`GET /api/x/{id}` moved.\n- Add a preview of files.');
  expect(lostStable(repo, 'HEAD')).toHaveLength(1);
  say('`GET /api/x/{id}/health` is now preview.');
  expect(lostStable(repo, 'HEAD')).toHaveLength(1);
});
