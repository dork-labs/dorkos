/**
 * The split of `requirePersonAtThisComputer` (spec `member-checks` §9.2, V18; Security t2d,
 * R3 and R4): over the real stores, for every cell of the caller matrix and G10's extra cells,
 * the front door's bar, its split spelled out (`personHereRefusal` + `isInstallOwner`) and the
 * local browser's form (`personHereRefusal` + `computerOwner().is`) all give main's answer,
 * written by hand from reading the function. And no file calls `personHereRefusal` without its
 * identity test beside it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lexWithoutComments } from '../../../../../scripts/lib/code-only.mjs';
import { isInstallOwner } from '../../services/core/auth/install-owner.js';
import { computerOwner } from '../../services/core/computer-owner/computer-owner.js';
import {
  G10_EXTRA_CELLS,
  PARITY_CELLS,
  requestFactsOf,
  type G10CellId,
} from '../../services/core/member-checks/__tests__/parity/caller-matrix.js';
import {
  closeParityWorld,
  enterPosture,
  openParityWorld,
  type ParityWorld,
} from '../../services/core/member-checks/__tests__/parity/posture.js';
import { personHereRefusal, requirePersonAtThisComputer } from '../caller-authority.js';
import '../../__tests__/wire-computer-owner.js';

const A = undefined;
const PLACE = 'not-at-this-computer';
const PERSON = 'not-a-person';
/** Main's `requirePersonAtThisComputer` for a change (`POST`), read from the function. */
const MAIN: Readonly<Record<G10CellId, typeof PLACE | typeof PERSON | undefined>> = {
  'owner-session-here-login-off': A,
  'owner-session-here-login-on': A,
  'owner-session-network': PLACE,
  'owner-session-another-device': A,
  'nothing-no-owner': A,
  'nothing-login-off': PERSON,
  'nothing-login-on': PERSON,
  'agent-clean': PERSON,
  'agent-marked': PERSON,
  'agent-unresolved': PERSON,
  'agent-revoked': PERSON,
  'program-login-off': PERSON,
  'program-login-on': PERSON,
  'peer-login-off': PERSON,
  'peer-login-on': PERSON,
  'other-account-login-on': PERSON,
  'other-account-network-login-off': PLACE,
  'owner-session-network-login-on': PLACE,
  'owner-session-another-device-login-on': A,
  'program-no-owner-login-off': PERSON,
  'program-no-owner-login-on': PERSON,
  'other-account-here-login-off': PERSON,
  'other-account-another-device-login-off': PERSON,
  'other-account-another-device-login-on': PERSON,
};

let world: ParityWorld;
beforeAll(() => (world = openParityWorld()));
afterAll(() => closeParityWorld(world));

describe('the person-at-this-computer split', () => {
  it.each([...PARITY_CELLS, ...G10_EXTRA_CELLS])('$id', (cell) => {
    // Purpose: fails if the front door's bar, its split, or the local browser's form answers
    // any cell other than main did.
    enterPosture(world, cell);
    const facts = requestFactsOf(cell, 'POST');
    const split = (owns: (user: { userId: string }) => boolean) =>
      personHereRefusal(facts) ?? (facts.user && !owns(facts.user) ? PERSON : undefined);
    expect(requirePersonAtThisComputer(facts)).toBe(MAIN[cell.id]);
    expect(split(isInstallOwner)).toBe(MAIN[cell.id]);
    expect(split((user) => computerOwner().is(user))).toBe(MAIN[cell.id]);
  });
});

/** Every server source file under `dir`, tests left out. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(path);
    return /\.ts$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}
const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

describe('the census', () => {
  it('pairs every call of personHereRefusal with an identity test in the same file', () => {
    // Purpose: fails if a file asks the place, person and session halves without the owner.
    const callers = sources(fileURLToPath(new URL('../../', import.meta.url))).flatMap((path) => {
      const text = readFileSync(path, 'utf8');
      // Lexing every file is slow; a file whose raw text never names the bar cannot call it.
      if (!text.includes('personHereRefusal(')) return [];
      const { code, parseErrors } = lexWithoutComments(text, path);
      expect(parseErrors, `${path} did not parse`).toBe(0);
      const calls =
        count(code, /personHereRefusal\(/g) - count(code, /function personHereRefusal\(/g);
      if (calls === 0) return [];
      const pairs = count(code, /computerOwner\(\)\.is\(/g) + count(code, /isInstallOwner\(/g);
      return [{ path: path.split('/src/')[1], paired: pairs >= calls }];
    });
    // Three routes, the local-browser bar (`isLocalBrowserPerson`, which the two Agent browser
    // profile routes now share instead of each asking), the front door's own bar, and the
    // no-owner person proof (`todos/caller.ts`).
    expect(callers.length).toBe(6);
    expect(callers.filter((caller) => !caller.paired)).toEqual([]);
  });
});
