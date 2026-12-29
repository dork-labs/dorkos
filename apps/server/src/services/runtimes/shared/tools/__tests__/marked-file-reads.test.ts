/**
 * Which tool calls read a given file, over real files: by any spelling of its path, by a search
 * that could show a line of it, and by a shell command that names it or reads the tree it is in.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { callReadsFile } from '../marked-file-reads.js';

let home: string;
let file: string;

beforeAll(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-file-reads-')));
  file = path.join(home, '.dork', 'HEARTBEAT.md');
  fs.mkdirSync(path.join(home, '.dork'));
  fs.mkdirSync(path.join(home, 'src'));
  fs.writeFileSync(file, '- Look at invoices.\n');
  fs.writeFileSync(path.join(home, 'src', 'a.ts'), 'export {};\n');
  fs.symlinkSync(file, path.join(home, 'link.md'));
  fs.linkSync(file, path.join(home, 'hard.md'));
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

const reads = (toolName: string, input: unknown, runtime = 'claude-code') =>
  callReadsFile({ runtime, toolName, input, cwd: home }, file);

it.each([
  ['Read', { file_path: '.dork/HEARTBEAT.md' }],
  ['Read', { file_path: 'link.md' }],
  ['Read', { file_path: 'hard.md' }],
  ['Grep', { pattern: 'invoices', path: '.' }],
  ['Grep', { pattern: 'inv.*', path: '.dork' }],
  ['Bash', { command: 'cat .dork/HEARTBEAT.md' }],
  ['Bash', { command: 'cat .dork/*' }],
  ['Bash', { command: 'cd .dork && cat HEARTBEAT.md' }],
  ['Bash', { command: 'cat hard.md > src/copy.md' }],
  ['Bash', { command: 'grep -r invoices .' }],
  ['Bash', { command: 'F=.dork/HEARTBEAT.md; cat "$F"' }],
  ['Bash', { command: 'cp -R .dork /elsewhere' }],
  ['Bash', { command: 'tar czf /elsewhere/all.tgz .' }],
  ['Bash', { command: 'cat .do*/HEART*' }],
  ['Bash', { command: 'python3 -c "print(open(\'.dork/HEARTBEAT.md\').read())"' }],
  ['Bash', { command: 'ls .dork | xargs -I{} cat .dork/{}' }],
  ['Bash', { command: 'find . -name "*.md" -exec cat {} +' }],
  ['Bash', { command: 'wc -l < .dork/HEARTBEAT.md && cat < .dork/HEARTBEAT.md' }],
])('%s %j reads it', (tool, input) => {
  expect(reads(tool, input)).toBe(true);
});

it.each([
  ['Read', { file_path: 'src/a.ts' }],
  ['Glob', { pattern: '**/*.md' }],
  ['Grep', { pattern: 'nowhere in it', path: '.' }],
  ['Grep', { pattern: 'invoices', path: 'src' }],
  ['Bash', { command: 'cat src/a.ts' }],
  ['Bash', { command: 'ls' }],
  ['Bash', { command: 'ls -la . .dork' }],
  ['Bash', { command: 'cd .dork && ls' }],
  ['Bash', { command: 'find . -name "*.md"' }],
  ['Bash', { command: 'git status' }],
  ['Bash', { command: 'rg invoices' }],
  ['Bash', { command: 'grep -r invoices src' }],
  ['WebFetch', { url: 'https://example.com' }],
])('%s %j does not', (tool, input) => {
  expect(reads(tool, input)).toBe(false);
});

it('judges another runtime’s shell the same way', () => {
  expect(reads('Shell', { command: 'cat .dork/HEARTBEAT.md' }, 'codex')).toBe(true);
  expect(reads('Shell', { command: 'cat src/a.ts' }, 'codex')).toBe(false);
});
