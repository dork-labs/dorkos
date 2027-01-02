/**
 * Census (spec `one-wake-and-watchers` K1, P26): only the `wake_chat`
 * handler's watcher delivery starts a turn with origin `watcher-wake`.
 *
 * It reads every non-test source file of the server and the packages with
 * comments blanked, and finds each origin built as an object literal with
 * `kind: 'watcher-wake'`. The one allowed is `wakes/wake-delivery.ts`, the
 * handler's work. Every other file that names the origin at all is a reader
 * (a switch, a lookup table, the schema) and is listed below, so a new file
 * that names it is a decision, not an accident. A fixture second caller fails.
 *
 * A heuristic, not a proof: an origin built from a shared constant, a spread
 * or a decoded wire word would pass. The reader list is what catches a new
 * file reaching for the origin at all.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { lexWithoutComments } from '../../../../../../../scripts/lib/code-only.mjs';

const REPO = path.resolve(__dirname, '../../../../../../..');

/** The one file that may build a `watcher-wake` origin: the handler's delivery. */
const STARTER = 'apps/server/src/services/runs/wakes/wake-delivery.ts';

/** Files that read the origin and never build one, each with why. */
const READERS: Record<string, string> = {
  'apps/server/src/services/core/session-relay/relay-serves.ts': 'which origins relay serves',
  'apps/server/src/services/record/audit/session-visibility.ts': 'who may read such a chat',
  'apps/server/src/services/runs/remote-runs/left-behind.ts':
    'how it ends when its chat stays behind',
  'apps/server/src/services/session/origin/turn-origin.ts': 'its seed and its wire word',
  'apps/server/src/services/session/turn-port/launch-reads.ts': 'the computer face’s refusals',
  'packages/shared/src/turn-command-intent.ts': 'whether its words wait in the composer',
  'packages/shared/src/turn-origin-marks.ts': 'its outside mark',
  'packages/shared/src/turn-origin.ts': 'the union and its schema',
};

/** Every directory a caller of the space face can live in. */
const ROOTS = [
  'apps/server/src',
  ...fs
    .readdirSync(path.join(REPO, 'packages'))
    .map((name) => `packages/${name}/src`)
    .filter((dir) => fs.existsSync(path.join(REPO, dir))),
];

/** Every non-test source file under a directory, relative to the repo. */
function sourceFiles(dir: string): string[] {
  return fs.readdirSync(path.join(REPO, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return ['__tests__', 'node_modules', 'dist'].includes(entry.name) ? [] : sourceFiles(rel);
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [rel] : [];
  });
}

/** A source with its comments blanked, so a comment can neither add a caller nor hide one. */
function withoutComments(source: string, fileName = 'scan.ts'): string {
  const { code, parseErrors } = lexWithoutComments(source, fileName);
  if (parseErrors > 0) throw new Error(`${fileName} did not parse, so the census cannot read it`);
  return code;
}

/** An origin built as an object literal: `kind: 'watcher-wake'`, any quote; not the union's `readonly` member. */
const BUILDS = /(?<!readonly\s+)\bkind\s*:\s*(['"`])watcher-wake\1/;
/** Any mention of the origin's name. */
const NAMES = /(['"`])watcher-wake\1/;

/** What the census finds wrong in a set of files: each line names a file and why. */
function problems(files: ReadonlyArray<{ path: string; source: string }>): string[] {
  const found: string[] = [];
  for (const file of files) {
    const source = withoutComments(file.source, file.path);
    if (BUILDS.test(source) && file.path !== STARTER) {
      found.push(`${file.path} builds a watcher-wake origin; only ${STARTER} may (K1)`);
    } else if (NAMES.test(source) && file.path !== STARTER && !(file.path in READERS)) {
      found.push(`${file.path} names watcher-wake; list it as a reader, with why, or remove it`);
    }
  }
  return found;
}

/** The files whose text names the origin at all: blanking comments can only remove a hit. */
const repoFiles = ROOTS.flatMap(sourceFiles)
  .map((rel) => ({ path: rel, source: fs.readFileSync(path.join(REPO, rel), 'utf8') }))
  .filter((file) => file.source.includes('watcher-wake'));

describe('who starts a watcher-wake turn (K1, P26)', () => {
  it('is only the wake_chat handler’s delivery', () => {
    const files = repoFiles;
    expect(problems(files)).toEqual([]);
    const starter = files.find((file) => file.path === STARTER);
    expect(starter && BUILDS.test(withoutComments(starter.source))).toBe(true);
  });

  it('lists only readers that still name it, so the list cannot go stale', () => {
    const named = new Set(
      repoFiles.filter((file) => NAMES.test(withoutComments(file.source))).map((file) => file.path)
    );
    expect(Object.keys(READERS).filter((reader) => !named.has(reader))).toEqual([]);
  });

  it('fails on a fixture second caller', () => {
    const caller = {
      path: 'apps/server/src/services/extensions/fixture-second-caller.ts',
      source: `port.start({ origin: { kind: "watcher-wake" }, sessionId, content });`,
    };
    expect(problems([caller])).toEqual([
      `${caller.path} builds a watcher-wake origin; only ${STARTER} may (K1)`,
    ]);
    // A reader that starts building one is caught too.
    const reader = {
      path: Object.keys(READERS)[0]!,
      source: `const o = { kind: 'watcher-wake' };`,
    };
    expect(problems([reader])).toHaveLength(1);
    // A comment never counts.
    expect(problems([{ ...caller, source: `// origin: { kind: 'watcher-wake' }` }])).toEqual([]);
  });
});
