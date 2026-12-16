/**
 * Only the wake store's folder touches `wake_registrations` and `wake_fires`
 * (spec `one-wake-and-watchers` §4.3), as only the run store touches
 * `turn_runs` (`services/runs/__tests__/run-store.test.ts`).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** The tables' Drizzle names and their SQL names, as a source would spell them. */
const NAMES =
  /\bwakeRegistrations\b|\bwakeFires\b|['"`]wake_registrations['"`]|['"`]wake_fires['"`]/;

describe('only services/runs/wakes touches the wake tables (§4.3)', () => {
  it('no other server source names them', () => {
    // Fails on any server source outside the folder that names either table.
    const src = fileURLToPath(new URL('../../../../', import.meta.url));
    const offenders: string[] = [];
    const scanned: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__' && entry.name !== 'node_modules') walk(full);
        } else if (entry.name.endsWith('.ts')) {
          const rel = relative(src, full).split('\\').join('/');
          scanned.push(rel);
          if (rel.startsWith('services/runs/wakes/')) continue;
          if (NAMES.test(readFileSync(full, 'utf8'))) offenders.push(rel);
        }
      }
    };
    walk(src);
    // A walk that read the wrong folder would pass with no offenders: prove it read the server.
    expect(scanned).toContain('services/runs/wakes/wake-store.ts');
    expect(scanned.length).toBeGreaterThan(500);
    expect(offenders).toEqual([]);
  });
});
