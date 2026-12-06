/**
 * Property 8 of a protected source's start (spec `turns-survive-restarts`
 * §4.7, T11b, F83): the dispatcher asks the acceptance service nothing. A
 * protected source's receipt is claimed on the space side and its start handed
 * over through the turn port, so no computer-side dispatch file imports
 * `services/conversations/private-messages`, carries a receipt on a plan, or names the
 * receipts table. A source check, because a launch path that reached a receipt
 * again would work, silently, outside the run record.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SESSION = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The dispatcher, the launch path and the computer face, every non-test file under each. */
const FOLDERS = ['message-dispatcher', 'launch', 'turn-port'];

/** The single files beside them that start or carry a turn, or re-export the folder. */
const FILES = ['trigger-turn.ts', 'message-dispatcher.ts', 'message-queue-store.ts', 'index.ts'];

/** What reaching a protected receipt from computer-side dispatch looks like. */
const CROSSINGS = [
  /private-messages\//u,
  /\bprivateReceiptId\b/u,
  /\bprivateDispatchSignal\b/u,
  /\bsessionMessageAcceptanceReceipts\b/u,
  /\bPrivateSessionMessage\w*/u,
];

function sourcesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === '__tests__' ? [] : sourcesUnder(full);
    return name.endsWith('.ts') ? [full] : [];
  });
}

const SOURCES = [
  ...FOLDERS.flatMap((folder) => sourcesUnder(path.join(SESSION, folder))),
  ...FILES.map((file) => path.join(SESSION, file)),
].map((file) => path.relative(SESSION, file));

describe('the dispatcher imports nothing from private-messages (F83)', () => {
  it('reads every dispatch file it guards', () => {
    // Purpose: fails if a moved folder leaves this check reading nothing.
    expect(SOURCES).toEqual(
      expect.arrayContaining([
        'message-dispatcher/adopt.ts',
        'message-dispatcher/launch.ts',
        'message-dispatcher/park.ts',
        'message-dispatcher/run-turn.ts',
        'message-dispatcher/turn-deps.ts',
        'launch/protected-launch.ts',
        'turn-port/computer-turn-port.ts',
        'trigger-turn.ts',
      ])
    );
  });

  it.each(SOURCES)('%s', (file) => {
    const source = readFileSync(path.join(SESSION, file), 'utf8');
    for (const crossing of CROSSINGS) expect(source).not.toMatch(crossing);
  });
});
