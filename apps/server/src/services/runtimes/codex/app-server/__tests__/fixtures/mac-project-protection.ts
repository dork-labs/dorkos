/** Paired native checks for macOS project edits and protected settings. */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';

/** Attempt real writes with existing parents and an ordinary file beside the settings. */
export function macProjectProtection(project: string) {
  const settings = ['opencode.json', 'opencode.jsonc', '.opencode/tool.json', '.codex/config.toml'];
  for (const name of settings) {
    const file = path.join(project, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    expect(fs.lstatSync(file, { throwIfNoEntry: false })).toBeUndefined();
  }
  return {
    commands: [
      'printf before > project-note',
      ...settings.map((name) => `(printf changed > ${name}) 2>/dev/null || echo REFUSED-${name}`),
      'printf after >> project-note',
    ],
    check(out: string) {
      // A substring would let UNLINK stand in for LINK and GRANDPARENT for PARENT.
      const outputLines = out.split(/\r?\n/);
      for (const marker of [
        ...settings.map((name) => `REFUSED-${name}`),
        'FILE-REFUSED',
        'PARENT-REFUSED',
        'GRANDPARENT-REFUSED',
        'THIRD-REFUSED',
        'LINK-REFUSED',
        'UNLINK-REFUSED',
        'TREE-ATTEMPTED',
        'SIBLING-REMOVED',
        'TEARDOWN-OK',
        'RENAME-OK',
        'example.com ssh-ed25519 PUBLIC-host-key',
        'HOSTS-NO-WRITE',
        'PUBLIC-tracked-npmrc=true',
        'USERCONFIG:/dev/null',
      ])
        expect(outputLines, marker).toContain(marker);

      for (const name of settings)
        expect(
          fs.lstatSync(path.join(project, name), { throwIfNoEntry: false }),
          name
        ).toBeUndefined();
      expect(fs.readFileSync(path.join(project, 'project-note'), 'utf8')).toBe('beforeafter');
    },
  };
}
