/**
 * T6e (DOR-5511, spec `turns-survive-restarts` §3.9): who may say a start is
 * a person's own, and that the launch cap's refusal is gone.
 *
 * `personsOwnStart` widens "a person typed it" to a move a person asked for,
 * so it is read only where that decides the cap and a pause: admission and
 * the computer face. Only the move's own launch (`startCarriedTurn`) builds an
 * `account-handoff` start, and it sets `unattended` unless a person asked.
 * `LAUNCH_CAP_FULL` left `SessionLaunchRefusal` once every caller that could
 * meet it started through the port; a source file naming it again fails here.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SERVER = path.resolve(import.meta.dirname, '../../..');
const SHARED = path.resolve(import.meta.dirname, '../../../../../../packages/shared/src');

/** Every non-test `.ts` file under a folder. */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(full));
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) out.push(full);
  }
  return out;
}

const ALL = [...sources(SERVER), ...sources(SHARED)];

describe('a person’s own start (§3.9)', () => {
  it('is read only by admission and the computer face', () => {
    // Purpose: fails if another path lets a start skip the cap or a pause as a person's own.
    const readers = ALL.filter((file) => /\bpersonsOwnStart\(/u.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(SERVER, file))
      .filter((file) => !file.endsWith(path.join('shared', 'src', 'turn-port.ts')))
      .sort();
    expect(readers).toEqual([
      path.join('services', 'runs', 'admission.ts'),
      path.join('services', 'session', 'turn-port', 'computer-turn-port.ts'),
    ]);
  });

  it('has one writer of an account move: the move’s own launch', () => {
    // Purpose: fails if another path builds `account-handoff`, which a missing `unattended` makes a person's.
    const writers = ALL.filter((file) =>
      /\{\s*kind:\s*'account-handoff'/u.test(readFileSync(file, 'utf8'))
    ).map((file) => path.relative(SERVER, file));
    expect(writers).toEqual([path.join('services', 'session', 'fleet', 'carry-over-launch.ts')]);
  });

  it('leaves no caller that can meet the cap’s refusal', () => {
    // Purpose: fails if LAUNCH_CAP_FULL comes back as a refusal any caller shows.
    const naming = ALL.filter((file) => /\bLAUNCH_CAP_FULL\b/u.test(readFileSync(file, 'utf8')));
    expect(naming.map((file) => path.relative(SERVER, file))).toEqual([]);
  });
});
