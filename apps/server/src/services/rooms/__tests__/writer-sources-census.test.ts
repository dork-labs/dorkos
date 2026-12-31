/**
 * Only the server sets a room post's `writer_sources` (spec `fewer-asks` §8.2.1): the writer, in
 * the insert's own transaction, from its own record of the chats that wrote the post, and the
 * Community mirror, which stores its stranger source on import and widens the set on an edit.
 * `writer_ever_outside`, beside it, follows the same rule. Every other writer of `room_entries`
 * leaves both columns alone, so no route, tool, mini app or room-files sync can set them. A new
 * writer of the table fails here until it is placed. The post's `chain_origin` is the room writer's
 * alone: a row any other writer adds has none.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../..');

/** Where production code that could write the table lives. */
const ROOTS = ['apps/server/src', 'packages'];

/** Every writer of `room_entries`, and whether it sets the column from server state. */
const WRITERS: Record<string, 'sets-from-server-state' | 'leaves-it'> = {
  'apps/server/src/services/rooms/messages/room-entry-writer.ts': 'sets-from-server-state',
  'apps/server/src/services/communities/remote/mirror-store/entry-import.ts':
    'sets-from-server-state',
  'apps/server/src/services/communities/remote/mirror-store/redactions.ts':
    'sets-from-server-state',
  'apps/server/src/services/rooms/room-store.ts': 'leaves-it',
  'apps/server/src/services/rooms/limits/entry-marks-store.ts': 'leaves-it',
};

const WRITES =
  /\b(?:insert|update)\(\s*roomEntries\s*\)|\b(?:INSERT\s+INTO|UPDATE)\s+room_entries\b/;

/** Folders that hold no production source. */
const SKIP_DIRS = new Set(['node_modules', 'dist', '__tests__', 'drizzle', '.turbo']);

/** Production TypeScript under one folder: no tests, fixtures, builds or migrations. */
function sourcesUnder(dir: string): string[] {
  return fs.readdirSync(path.join(REPO, dir), { withFileTypes: true }).flatMap((item) => {
    const rel = path.posix.join(dir, item.name);
    if (item.isDirectory()) return SKIP_DIRS.has(item.name) ? [] : sourcesUnder(rel);
    return /\.tsx?$/.test(item.name) && !/\.test\.tsx?$/.test(item.name) ? [rel] : [];
  });
}

/** Who sets `writer_ever_outside`: an imported post has no writer chat here, so it keeps none. */
const SETS_EVER = [
  'apps/server/src/services/communities/remote/mirror-store/redactions.ts',
  'apps/server/src/services/rooms/messages/room-entry-writer.ts',
];

describe('who writes room_entries.writer_sources', () => {
  const files = ROOTS.flatMap(sourcesUnder).map((file) => ({
    file,
    text: fs.readFileSync(path.join(REPO, file), 'utf8'),
  }));

  it('every writer of room_entries is placed, and placed right', () => {
    const writers = files.filter(({ text }) => WRITES.test(text)).map(({ file }) => file);
    expect(writers.sort()).toEqual(Object.keys(WRITERS).sort());
    for (const { file, text } of files.filter(({ file }) => file in WRITERS)) {
      expect(/\bwriterSources\b/.test(text), file).toBe(WRITERS[file] === 'sets-from-server-state');
      expect(/\bchainOrigin\b/.test(text), file).toBe(file.endsWith('/room-entry-writer.ts'));
    }
  });

  it('nothing else names the column in SQL, and the writer takes nothing a caller says', () => {
    const named = files
      .filter(({ text }) => /\bwriter_sources\b/.test(text))
      .map(({ file }) => file)
      .filter((file) => !file.startsWith('packages/db/src/schema/'));
    // Prose that explains the column is fine; SQL that sets it is not.
    for (const file of named) {
      const text = files.find((one) => one.file === file)!.text;
      const sets =
        /\bSET\b[^;]*\bwriter_sources\s*=/.test(text) ||
        /INSERT\s+INTO\s+room_entries\s*\([^)]*\bwriter_sources\b/.test(text);
      expect(sets, file).toBe(false);
    }
    const ever = files.filter(
      ({ file, text }) => file in WRITERS && /\bwriterEverOutside\b/.test(text)
    );
    expect(ever.map(({ file }) => file).sort()).toEqual(SETS_EVER);
    // The writer works the value out from its own record of the verified chats, never from input.
    const writer = files.find(({ file }) => file.endsWith('room-entry-writer.ts'))!.text;
    expect(writer).toMatch(/const writerSources = writerSourcesOf\(/);
    expect(writer).toMatch(/const writerEverOutside = writerEverOutsideOf\(/);
    expect(writer).toMatch(/const chainOrigin = postOriginOf\(/);
    expect(writer).not.toMatch(
      /(?:input|opts)\??\.(?:writerSources|writerEverOutside|chainOrigin)/
    );
  });
});
