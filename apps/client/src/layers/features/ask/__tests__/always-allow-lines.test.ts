import { describe, expect, it } from 'vitest';
import { alwaysAllowLines, onlyAddsAllows } from '../lib/always-allow-lines';

/** One rule's words as a person reads them, with each command in backticks. */
function read(rule: string, scope?: 'session' | 'project' | 'user') {
  const [line] = alwaysAllowLines([rule], scope);
  const words = line!.words
    ?.map((part) => (typeof part === 'string' ? part : `\`${part.code}\``))
    .join('');
  return [line!.reach, words];
}

describe('alwaysAllowLines', () => {
  it.each([
    ['Bash', 'any', 'Any command'],
    ['Bash(*)', 'any', 'Any command'],
    ['Bash(bash)', 'wide', 'Any script or code given to `bash`'],
    ['Bash(node -)', 'wide', 'Any script or code given to `node`'],
    ['Bash(/bin/sh)', 'wide', 'Any script or code given to `/bin/sh`'],
    ['Bash(xargs rm -rf)', 'wide', '`xargs rm -rf`, on anything passed to it'],
    ['Bash(/usr/bin/xargs rm)', 'wide', '`/usr/bin/xargs rm`, on anything passed to it'],
    [
      'Bash(python3 *)',
      'wide',
      'Any command that starts with `python3`, including any script or code',
    ],
    [
      'Bash(bash -c:*)',
      'wide',
      'Any command that starts with `bash -c`, including any script or code',
    ],
    ['Bash(xargs *)', 'wide', 'Any command that starts with `xargs`'],
    ['Bash(xargs touch:*)', 'wide', 'Any command that starts with `xargs touch`'],
    ['Bash(npm test *)', 'narrow', 'Any command that starts with `npm test`'],
    ['Bash(npm test:*)', 'narrow', 'Any command that starts with `npm test`'],
    ['Bash(python3 build.py *)', 'narrow', 'Any command that starts with `python3 build.py`'],
    ['Bash(npm test)', 'narrow', 'This command: `npm test`'],
    ['Bash(bash ./build.sh --fast)', 'narrow', 'This command: `bash ./build.sh --fast`'],
    ['Bash(bun run build)', 'narrow', 'This command: `bun run build`'],
    ['mcp__github', 'narrow', 'Every tool from GitHub, including ones it adds later'],
    ['mcp__github__create_issue', 'narrow', 'Just “Create Issue”, from GitHub'],
    ['mcp__constructor', 'narrow', 'Every tool from “Constructor”, including ones it adds later'],
    [
      'mcp__this_chat_only',
      'narrow',
      'Every tool from “This Chat Only”, including ones it adds later',
    ],
    ['mcp__made_up__create_issue', 'narrow', 'Just “Create Issue”, from “Made Up”'],
    ['Read', 'narrow', 'Every use of Read, in any folder'],
    ['Edit', 'narrow', 'Every use of Edit, in any folder'],
    ['Write', 'narrow', 'Every use of Write, in any folder'],
    ['NotebookEdit', 'narrow', 'Every use of NotebookEdit'],
    ['WebSearch', 'narrow', 'Every use of WebSearch'],
    ['WebFetch', 'narrow', 'Every use of WebFetch'],
    ['Skill', 'narrow', 'Every use of Skill'],
    ['Agent', 'narrow', 'Every use of Agent'],
    ['Task', 'narrow', 'Every use of Task'],
  ])('reads %s', (rule, reach, words) => {
    expect(read(rule)).toEqual([reach, words]);
  });

  it.each([
    ['sudo', 'wide'],
    ['doas', 'wide'],
    ['env', 'wide'],
    ['nice', 'wide'],
    ['nohup', 'wide'],
    ['time', 'wide'],
    ['timeout', 'wide'],
    ['command', 'wide'],
    ['exec', 'wide'],
    ['/usr/bin/sudo', 'wide'],
    ['"sudo"', 'wide'],
    ['sudo -n', 'wide'],
    ['nice -n 10', 'wide'],
    ['timeout 30', 'wide'],
    ['timeout 1.5m', 'wide'],
    ['env -i MADE_UP=1', 'wide'],
    ['sudo apt', 'narrow'],
    ['timeout 30 npm', 'narrow'],
    ['env MADE_UP=1 npm', 'narrow'],
  ])('puts a start of `%s` with the %s ones', (command, reach) => {
    const words = `Any command that starts with \`${command}\``;
    expect(read(`Bash(${command} *)`)).toEqual([reach, words]);
    expect(read(`Bash(${command}:*)`)).toEqual([reach, words]);
  });

  it('keeps an exact rule narrow', () => {
    expect(read('Bash(timeout 30)')).toEqual(['narrow', 'This command: `timeout 30`']);
  });

  it.each([
    'this command',
    'this site: example.com',
    'these permissions',
    'more edits to these files',
  ])('leaves plain words alone: %s', (rule) => {
    expect(read(rule)).toEqual(['narrow', undefined]);
  });

  it.each([
    '*',
    'mcp__*',
    'mcp__a__b__c',
    'mcp__a___b',
    'mcp__a__',
    'mcp__github__*',
    'mcp__GitHub__create_issue',
    'mcp__browser',
    'Bash(bash -s stable)',
    'Bash(python3 - build)',
    'Bash(python3 - build *)',
    'Bash(bash /dev/stdin)',
    'Bash(bash "-s" x)',
    'Bash(bash +x)',
    "Bash(bash '/dev/stdin')",
    'Bash(bash /proc/self/fd/0)',
    'Bash(bun run -)',
    'Bash(sudo bash)',
    'Bash(env bash *)',
    'Bash(FOO=1 bash)',
    'Bash(sudo xargs rm)',
    'Bash("bash")',
    'Bash(\\bash)',
    'Bash(BASH)',
    'Bash(python3.12)',
    'Bash(nodejs)',
    'Bash(echo hi # a note)',
    'Bash(**)',
    'Bash(:*)',
    'Bash( *)',
    'Bash()',
    'Bash(ls*)',
    'Bash(touch a*b)',
    'Bash(touch a*b *)',
    "Bash(touch 'a) Bash(*')",
    'Bash(touch a\u202eb)',
    'Bash(touch a\nrm b)',
    'Bash(touch a\rrm b)',
    'Bash(touch a\u2028rm b)',
    'this site: example.com\u200b',
    'Edit(//x/**)',
    'deny: Bash',
    'ask: Bash',
    'removes deny: Bash',
    'replaces every allow rule with: Bash',
    'folder: /projects/made-up',
    'removes folder: /projects/made-up',
    'mode: bypassPermissions',
    'MadeUpTool',
    'constructor',
  ])('shows %j as it came, above the narrow ones', (rule) => {
    expect(read(rule, 'session')).toEqual(['wide', undefined]);
  });

  it('explains the edit mode only when everything ends with the chat', () => {
    expect(read('mode: acceptEdits', 'session')).toEqual([
      'wide',
      'Change and delete files in its folders without asking, for this chat',
    ]);
    for (const scope of ['project', 'user', undefined] as const) {
      expect(read('mode: acceptEdits', scope)).toEqual(['wide', undefined]);
    }
  });

  it('lists every rule once, widest first, and leaves the list it was given alone', () => {
    const adds = ['Write', 'Bash(bash)', 'Bash(npm test)', 'deny: Read', 'Bash'];
    const given = [...adds];
    expect(alwaysAllowLines(adds, 'project').map((line) => line.rule)).toEqual([
      'Bash',
      'Bash(bash)',
      'deny: Read',
      'Write',
      'Bash(npm test)',
    ]);
    expect(adds).toEqual(given);
  });
});

describe('onlyAddsAllows', () => {
  it('is true when every line lets more through', () => {
    expect(
      onlyAddsAllows([
        '*',
        'mcp__*',
        'Bash',
        'Bash(a\nb)',
        'Edit(//x/**)',
        'this site: example.com',
      ])
    ).toBe(true);
  });

  it.each([
    'mode: acceptEdits',
    'folder: /projects/made-up',
    'removes folder: /projects/made-up',
    'removes allow: Bash(ls)',
    'replaces every allow rule with: Bash(ls)',
    'deny: Bash(ls)',
    'ask: Bash',
    '{"type":"somethingNew"}',
  ])('is false with %s on the list', (rule) => {
    expect(onlyAddsAllows(['Bash(ls)', rule])).toBe(false);
  });
});
