/**
 * The shortened macOS list against the REAL vendored binary's sandbox: the
 * same commands run under the list as it was and as it is, at Full and below.
 * `codex sandbox` runs one command and ends: no chat, no model, no network.
 * Made-up files in a throwaway home.
 *
 * Importing this adds the rows to `default-permissions.binary.test.ts`, which
 * CI runs on macOS. They are added only there: the Linux job refuses a skip.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveCodexVendoredBinary } from '../../check-dependencies.js';
import { AGENT_HOME_SELF_GRANT_PATHS } from '../../../../core/protected-paths/protected-paths.js';
import { codexExactKeys, type CodexFilesystemValue } from '../../policy/codex-path-keys.js';
import { GLOB } from '../../policy/deep-glob-scan.js';
import { expandDeepGlobs, explicitDenyKeys } from '../../policy/expand-deep-globs.js';
import { codexProtectedConfig } from '../../policy/protected-profile.js';
import { shortenMacProfile } from '../../policy/shorten-mac-profile.js';

const BINARY = resolveCodexVendoredBinary();
const ODD_NAMES = ['a/b.txt', 'a,b.txt', 'a [b].txt', `it's "b".txt`, 'café.txt'];
/** Each agent's protected places, and the folder whose missing place the chat itself may need. */
const PLACES = AGENT_HOME_SELF_GRANT_PATHS;
const SKILLS = PLACES.find((place) => place.path.endsWith('skills'))!.path;

(process.platform === 'darwin' && BINARY !== null ? describe : () => undefined)(
  'the shortened list in the real sandbox',
  { timeout: 60_000 },
  () => {
    let root = '';
    const at = (name: string) => path.join(root, name);
    const quote = (name: string) => `'${at(name).replaceAll("'", `'\\''`)}'`;

    beforeEach(() => {
      root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-short-real-')));
      for (const name of [
        'home/keys/hosts',
        'home/keys/private',
        'box/in.txt',
        'away/one.txt',
        'away/two.txt',
        'own/work.txt',
        'own/plain.txt',
        'other/notes.md',
        `other/${SKILLS}/made/there.md`,
        ...ODD_NAMES.map((odd) => `odd/${odd}`),
      ]) {
        fs.mkdirSync(path.dirname(at(name)), { recursive: true });
        fs.writeFileSync(at(name), 'made-up');
      }
      fs.mkdirSync(at('codex-home'));
      fs.symlinkSync(at('away/one.txt'), at('link.txt'));
    });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    /** Run each command in the sandbox with these entries; `true` where it worked. */
    function outcomes(
      filesystem: Record<string, CodexFilesystemValue>,
      level: 'full' | 'below' | 'read-only',
      commands: Record<string, string>,
      folder = 'own'
    ): Record<string, boolean> {
      const rows = Object.entries(filesystem).map(([key, value]) => {
        const access = typeof value === 'string' ? `"${value}"` : `{ "." = "${value['.']}" }`;
        return `${JSON.stringify(key)} = ${access}`;
      });
      const config = [
        'default_permissions = "probe"',
        ...(level === 'full'
          ? []
          : [
              '[permissions.probe]',
              `extends = "${level === 'below' ? ':workspace' : ':read-only'}"`,
            ]),
        '[permissions.probe.filesystem]',
        `":root" = "${level === 'full' ? 'write' : 'read'}"`,
        ...rows,
        '',
      ];
      fs.writeFileSync(at('codex-home/config.toml'), config.join('\n'));
      const script = Object.values(commands)
        .map((command) => `(${command}) >/dev/null 2>&1 && echo yes || echo no`)
        .join('\n');
      const args = ['sandbox', '-P', 'probe', '-C', at(folder), '/bin/sh', '-c', script];
      const run = spawnSync(BINARY!, args, {
        env: { HOME: at('home'), CODEX_HOME: at('codex-home'), PATH: '/usr/bin:/bin' },
        encoding: 'utf8',
        timeout: 20_000,
      });
      const lines = run.stdout.trim().split('\n');
      const names = Object.keys(commands);
      expect(lines, run.stderr).toHaveLength(names.length);
      return Object.fromEntries(names.map((name, i) => [name, lines[i] === 'yes']));
    }

    it.each(['full', 'below'] as const)('holds the same as the long list: %s', (level) => {
      const entries: Record<string, 'read' | 'deny'> = {
        [at('home/keys')]: 'deny',
        [at('home/keys/hosts')]: 'read',
        [at('box')]: 'deny',
        [at('link.txt')]: 'deny',
      };
      for (const odd of ODD_NAMES) entries[at(`odd/${odd}`)] = 'deny';
      for (const place of PLACES)
        for (const agent of ['own', 'other']) entries[at(`${agent}/${place.path}`)] = 'read';
      const short = shortenMacProfile(entries, () => false, [at('own')]);
      expect(short.globs.size).toBeGreaterThan(0);
      // The chat's own missing places stay exact entries.
      expect(short.entries[at(`own/${SKILLS}`)]).toBe('read');
      // Pointed somewhere else after the list was built.
      fs.rmSync(at('link.txt'));
      fs.symlinkSync(at('away/two.txt'), at('link.txt'));

      const allowed: Record<string, string> = {
        'read a plain file': `cat ${quote('own/plain.txt')}`,
        'change own work': `echo x >> ${quote('own/work.txt')}`,
        'read a readable file in a hidden folder': `cat ${quote('home/keys/hosts')}`,
        'read another agent’s skill': `cat ${quote(`other/${SKILLS}/made/there.md`)}`,
      };
      const refused: Record<string, string> = {
        'read beside the readable file': `cat ${quote('home/keys/private')}`,
        'list a hidden folder': `ls ${quote('box')}`,
        'read in a hidden folder': `cat ${quote('box/in.txt')}`,
        'move a hidden folder': `mv ${quote('box')} ${quote('moved')}`,
        'read through the link': `cat ${quote('link.txt')}`,
        'read what the link names now': `cat ${quote('away/two.txt')}`,
        'remove the link': `rm -f ${quote('link.txt')} && test ! -L ${quote('link.txt')}`,
        'make a missing own place': `mkdir -p ${quote(`own/${SKILLS}`)}`,
      };
      for (const odd of ODD_NAMES) refused[`read ${odd}`] = `cat ${quote(`odd/${odd}`)}`;
      for (const place of PLACES) {
        const target = place.kind === 'folder' ? `${place.path}/made.txt` : place.path;
        for (const spelled of [target, target.toUpperCase()]) {
          const file = `other/${spelled}`;
          refused[`change ${file}`] =
            `mkdir -p ${quote(path.dirname(file))} && echo x >> ${quote(file)}`;
        }
      }
      const ordinary = 'change another agent’s ordinary file';
      const commands = {
        ...allowed,
        ...refused,
        [ordinary]: `echo x >> ${quote('other/notes.md')}`,
      };
      const wanted = Object.fromEntries(
        Object.keys(commands).map((name) => [
          name,
          name in allowed || (name === ordinary && level === 'full'),
        ])
      );
      const after = codexExactKeys(short.entries, (key) => short.globs.has(key));
      expect(outcomes(after, level, commands)).toEqual(wanted);
      expect(outcomes(codexExactKeys(entries), level, commands)).toEqual(wanted);
    });

    it.each(['full', 'below'] as const)('holds in folders with odd names: %s', (level) => {
      const folders = ['plain', 'site [old]', 'big "box"', 'a {b}'];
      const entries: Record<string, 'deny'> = { [at('later')]: 'deny' };
      const commands: Record<string, string> = { plain: `cat ${quote('own/plain.txt')}` };
      folders.forEach((folder, i) => {
        fs.mkdirSync(at(folder));
        fs.mkdirSync(at(`real${i}`));
        fs.writeFileSync(at(`real${i}/secret`), 'made-up');
        fs.symlinkSync(at(`real${i}`), at(`${folder}/way`));
        entries[at(`${folder}/way/secret`)] = 'deny';
        for (const file of [`${folder}/way/secret`, `real${i}/secret`]) {
          commands[`read ${file}`] = `cat ${quote(file)}`;
          commands[`change ${file}`] = `echo x >> ${quote(file)}`;
        }
      });
      const short = shortenMacProfile(entries, () => false, [at('own')]);
      // Made after the list was built.
      fs.mkdirSync(at('made'));
      fs.writeFileSync(at('made/secret'), 'made-up');
      fs.symlinkSync(at('made/secret'), at('later'));
      commands.later = `cat ${quote('made/secret')}`;
      const wanted = Object.fromEntries(Object.keys(commands).map((n) => [n, n === 'plain']));
      const after = codexExactKeys(short.entries, (key) => short.globs.has(key));
      expect(outcomes(after, level, commands)).toEqual(wanted);
    });

    it.each(['full', 'below'] as const)('runs commands beside odd names: %s', (level) => {
      const files = ['odd/it"s.key', 'big "box"/deep/in.key'];
      for (const file of files) {
        fs.mkdirSync(path.dirname(at(file)), { recursive: true });
        fs.writeFileSync(at(file), 'made-up');
      }
      fs.symlinkSync(at('big "box"'), at('way'));
      // One named as the search names it, and two folders with a deep rule.
      const globs = [
        ...explicitDenyKeys(at(files[0]!), false)!,
        `${at('big "box"')}/**/*.key`,
        `${at('way')}/**/*.key`,
      ];
      const entries = Object.fromEntries(globs.map((key) => [key, 'deny' as const]));
      const short = shortenMacProfile(entries, (key) => globs.includes(key), [at('own')]);
      const commands = {
        plain: `cat ${quote('own/plain.txt')}`,
        file: `cat ${quote(files[0]!)}`,
        'change file': `echo x >> ${quote(files[0]!)}`,
        folder: `cat ${quote(files[1]!)}`,
        'change folder': `echo x >> ${quote(files[1]!)}`,
        link: `cat ${quote('way/deep/in.key')}`,
      };
      const after = codexExactKeys(short.entries, (key) => short.globs.has(key));
      expect(outcomes(after, level, commands)).toEqual({
        plain: true,
        file: false,
        'change file': false,
        folder: false,
        'change folder': false,
        link: false,
      });
    });

    it.each(['full', 'below'] as const)('runs commands beside very long paths: %s', (level) => {
      // Each dot takes two bytes in a pattern.
      const deep = Array(4).fill('d.'.repeat(90)).join('/');
      const found = `own/${deep}/in.key`;
      const hidden = `box/${deep}/hidden`;
      for (const file of [found, `${hidden}/in.txt`]) {
        fs.mkdirSync(path.dirname(at(file)), { recursive: true });
        fs.writeFileSync(at(file), 'made-up');
      }
      const entries = expandDeepGlobs(
        { [`${at('own')}/**/*.key`]: 'deny', [at(hidden)]: 'deny' },
        { platform: 'darwin', working: [at('own')] }
      );
      const short = shortenMacProfile(entries, (key) => GLOB.test(key), [at('own')]);
      const commands = {
        plain: `cat ${quote('own/plain.txt')}`,
        found: `cat ${quote(found)}`,
        'change found': `echo x >> ${quote(found)}`,
        hidden: `cat ${quote(`${hidden}/in.txt`)}`,
        'change hidden': `echo x >> ${quote(`${hidden}/in.txt`)}`,
      };
      const after = codexExactKeys(short.entries, (key) => short.globs.has(key));
      expect(outcomes(after, level, commands)).toEqual({
        plain: true,
        found: false,
        'change found': false,
        hidden: false,
        'change hidden': false,
      });
    });

    // Full and read-only: the level between them is up to Codex.
    it.each(['full', 'read-only'] as const)(
      'works in a folder with an odd name: %s',
      async (level) => {
        const folder = 'my "odd" desk';
        const secrets = ['.env', 'sub/it"s.pem'].map((name) => `${folder}/${name}`);
        for (const file of [`${folder}/work.txt`, ...secrets]) {
          fs.mkdirSync(path.dirname(at(file)), { recursive: true });
          fs.writeFileSync(at(file), 'made-up');
        }
        const roots = {
          cwd: at(folder),
          data: at('data'),
          home: at('home'),
          accounts: [],
          agentFolders: [at(folder)],
          agentHomes: [],
        };
        const config = await codexProtectedConfig(
          at(folder),
          { roots, writable: [] },
          { permissionMode: level === 'full' ? 'bypassPermissions' : 'default' }
        );
        const [profile] = Object.values(
          config.permissions as Record<string, { filesystem: Record<string, CodexFilesystemValue> }>
        );
        const { ':root': _root, ...files } = profile!.filesystem;
        const commands: Record<string, string> = {
          work: `cat ${quote(`${folder}/work.txt`)}`,
        };
        for (const file of secrets) {
          commands[`read ${file}`] = `cat ${quote(file)}`;
          commands[`change ${file}`] = `echo x >> ${quote(file)}`;
        }
        const wanted = Object.fromEntries(Object.keys(commands).map((n) => [n, n === 'work']));
        expect(outcomes(files, level, commands, folder)).toEqual(wanted);
      }
    );
  }
);
