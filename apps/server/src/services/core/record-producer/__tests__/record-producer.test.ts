/**
 * Where a computer's records go is decided in one place: only the turn port's
 * facts sink (`session/turn-port/facts.ts`) fills the port's slot, so no other
 * code can point records at a writer of its own.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const PORT = path.join('services', 'core', 'record-producer', 'record-producer.ts');

/** Every non-test source file under `apps/server/src`. */
function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

describe('the record sink slot', () => {
  it('is set only by the turn port’s facts sink', () => {
    const setters = sourceFiles(SRC)
      .filter((file) => fs.readFileSync(file, 'utf8').includes('setRecordSinkSlot'))
      .map((file) => path.relative(SRC, file))
      .sort();
    expect(setters).toEqual(
      [PORT, path.join('services', 'session', 'turn-port', 'facts.ts')].sort()
    );
  });
});
