/**
 * A run's folder agent is for labels and grouping only (spec
 * `turns-survive-restarts` §3.4.1, T17b 1b). The run record's own plumbing
 * carries it; everything else reads it through `runAgentForDisplay`, and
 * nothing that decides what a turn may do imports even that. The one other
 * file is the claim check (W11, `space-computer-contract` §5.5): it only blanks
 * a computer's claim for an agent not synced to it, before the record sees it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const SERVER = fileURLToPath(new URL('../../../', import.meta.url));
const SHARED = fileURLToPath(new URL('../../../../../../packages/shared/src/', import.meta.url));

/** Every non-test `.ts` file under `root` whose text matches `pattern`, relative to `root`. */
function filesNaming(root: string, pattern: RegExp): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__' && entry.name !== 'node_modules') walk(full);
      } else if (entry.name.endsWith('.ts') && pattern.test(readFileSync(full, 'utf8'))) {
        found.push(relative(root, full));
      }
    }
  };
  walk(root);
  return found.sort();
}

it('only the run record’s plumbing and the display helper name folderAgentId', () => {
  expect(filesNaming(SERVER, /\bfolderAgentId\b/)).toEqual([
    'services/core/hub-relay/agent-sync/synced-agents.ts',
    // Another computer's run facts (W17): it writes only what the claim check kept.
    'services/runs/remote-runs/remote-facts.ts',
    'services/runs/run-facts-sink.ts',
    // The run store's own reads: the usage history groups a turn by its folder agent (DOR-5015).
    'services/runs/run-queries.ts',
    'services/runs/run-rows.ts',
    'services/runs/run-store.ts',
    'services/runs/run-types.ts',
    'services/session/turn-port/facts.ts',
    // The home's claim check for those facts, wired: with no sync, every claim reads as nobody.
    'startup/computers/remote-fact-ports.ts',
  ]);
  expect(filesNaming(SHARED, /\bfolderAgentId\b/)).toEqual(['run-schemas.ts', 'turn-port.ts']);
});

it('nothing that decides what a turn may do imports the display helper', () => {
  const readers = filesNaming(SERVER, /\brunAgentForDisplay\b/);
  const deciding = readers.filter(
    (file) =>
      file.startsWith('services/tools-port/') ||
      file === 'services/runs/run-bindings.ts' ||
      file === 'services/runs/admission.ts' ||
      file === 'services/runs/room-admission.ts'
  );
  expect(deciding).toEqual([]);
});
