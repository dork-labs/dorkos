/** Real git in throwaway folders, shared by the audited runner's tests. */
import { afterAll, afterEach, beforeAll, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const realGit = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
// A commit starts `git maintenance run --auto --detach`, which can write and
// delete files under .git/objects after git returns. The tests copy .git
// folders, so that background job made a copy fail with ENOENT. Setting this
// on the command line, not in the repository, keeps the audited settings as
// they were.
export const git = (cwd: string, ...args: string[]) =>
  execFileSync(realGit, ['-c', 'maintenance.auto=false', ...args], { cwd, stdio: 'pipe' })
    .toString()
    .trim();

/** This file's throwaway folder, and the file a planted filter writes when it runs. */
export let scratch: string;
export let marker: string;

/** A repository with one committed file, changed since, so `status` reads it. */
export function repo(name: string): string {
  const dir = path.join(scratch, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, '.gitattributes'), '* filter=mark\n');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '.');
  git(dir, '-c', 'user.email=a@example.com', '-c', 'user.name=a', 'commit', '-q', '-m', 'one');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
  return dir;
}

/** Point the repository's own settings at a clean filter that writes the marker. */
export function plantFilter(configDir: string): void {
  const filter = path.join(scratch, 'filter.sh');
  fs.writeFileSync(filter, `#!/bin/sh\ntouch '${marker}'\ncat\n`, { mode: 0o755 });
  git(configDir, 'config', 'filter.mark.clean', filter);
}

/** Make the folder before this file's tests, and clean up after each test and at the end. */
export function useScratch(): void {
  beforeAll(() => {
    scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'safe-git-')));
    marker = path.join(scratch, 'ran');
  });
  afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(marker, { force: true });
  });
}
