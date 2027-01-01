import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { serversStartHere, type ListedServer } from '../live-servers.js';

let root: string;
let home: string;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'live-servers-')));
  home = path.join(root, 'my agent');
  fs.mkdirSync(path.join(home, 'scripts'), { recursive: true });
  fs.mkdirSync(`${home}-two`);
  fs.writeFileSync(path.join(home, 'scripts', 'server.js'), '');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** Whether one server starts from the folder. */
const starts = (server: ListedServer) => serversStartHere([server], { cwd: home, roots: [home] });
const run = (source: string, command: string, ...args: string[]): ListedServer => ({
  source,
  config: { type: 'stdio', command, args },
});

it('counts any local server registered for the folder', () => {
  for (const source of ['local', 'project']) {
    expect(starts(run(source, 'npx', 'made-up'))).toBe(true);
  }
  expect(starts({ scope: 'local', config: { command: 'npx' } })).toBe(true);
});

it('counts a server for every folder when it is started with a path inside', () => {
  const file = path.join(home, 'scripts', 'server.js');
  fs.symlinkSync(file, path.join(root, 'link.js'));
  for (const words of [
    [file],
    ['node', file],
    ['node', 'scripts/server.js'],
    ['node', './scripts/../scripts/server.js'],
    ['node', '--require=scripts/server.js'],
    ['node', path.join(root, 'link.js')],
    ['sh', '-c', `exec node '${file}' --fast`],
    ['sh', '-c', 'node "$PWD/scripts/server.js"'],
    ['node', '.'],
    ['npx', 'made-up', path.join(home, 'not-there-yet.js')],
  ] as [string, ...string[]][]) {
    expect(starts(run('user', ...words)), words.join(' ')).toBe(true);
    expect(starts(run('dynamic', ...words)), words.join(' ')).toBe(true);
  }
});

it('leaves out a server that starts nothing in the folder', () => {
  for (const words of [
    ['npx', '-y', 'made-up-server'],
    ['node', path.join(root, 'elsewhere.js')],
    ['node', path.join(`${home}-two`, 'server.js')],
  ] as [string, ...string[]][]) {
    expect(starts(run('user', ...words)), words.join(' ')).toBe(false);
  }
  const remote = { type: 'http', url: 'http://127.0.0.1:9' } as const;
  expect(starts({ source: 'local', config: remote })).toBe(false);
  expect(starts({ source: 'sdk' })).toBe(false);
});

it('counts a server listed without its settings', () => {
  expect(starts({ source: 'user' })).toBe(true);
});
