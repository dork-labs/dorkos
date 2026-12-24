/** A shell command can't change the relay files only the server writes, at any level. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { shellWriteVerdict } from '../../../claude-code/shell-guard/shell-check.js';

it.each([false, true])('refuses shell writes to the relay access rules at Full=%s', (full) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'relay-config-policy-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));

  const data = path.join(root, 'data');
  const home = path.join(root, 'home');
  const work = path.join(root, 'work');
  for (const folder of [path.join(data, 'relay'), home, work])
    mkdirSync(folder, { recursive: true });
  const write = (command: string) =>
    shellWriteVerdict(command, {
      cwd: work,
      dorkHome: data,
      home,
      accounts: [],
      env: {},
      agentHomes: () => [],
      full,
      protectedWrites: true,
    });

  const rules = path.join(data, 'relay', 'access-rules.json');
  for (const command of [
    `touch ${rules}`,
    `echo '[]' > ${rules}`,
    `cp ${work}/made-up.json ${rules}.4242.made-up-uuid.tmp`,
    `touch ${home}/.dork/relay/access-rules.json`,
  ])
    expect(write(command), command).toBe('writes');

  expect(write(`touch ${data}/relay/notes.txt`)).toBe('none');
});
