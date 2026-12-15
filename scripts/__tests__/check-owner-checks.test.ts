/**
 * The owner-checks ratchet's checker (`scripts/owner-checks/check-owner-checks.ts`,
 * spec `member-checks` §11, V1): it counts every owner test by resolved binding,
 * whatever it is spelled as; the two exempt places count nothing; and the
 * baseline's entries may only fall, in either section.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXEMPT, FUNCTION_HOMES } from '../../apps/server/eslint-rules/owner-checks.js';
import { measure } from '../owner-checks/check-owner-checks.ts';
import {
  BASELINE_PATH,
  compare,
  lowered,
  raisedAgainst,
  readBaseline,
  renamesSince,
  type Baseline,
  type Entry,
} from '../owner-checks/owner-checks-baseline.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Building a TypeScript program over the fixture takes a few seconds on a loaded machine. */
const PROGRAM_TIMEOUT_MS = 60_000;

/** The fixture tree: the defining modules, then one file per form the checker must see. */
const FIXTURE: Record<string, string> = {
  'apps/server/tsconfig.build.json': JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      module: 'ES2022',
      moduleResolution: 'Bundler',
      strict: true,
      noEmit: true,
      skipLibCheck: true,
    },
    include: ['src/**/*'],
  }),
  'apps/server/src/services/core/auth/index.ts': [
    'export interface Account { id: string; name: string }',
    'export function readOwnerAccount(): Account | null { return null; }',
  ].join('\n'),
  'apps/server/src/services/core/auth/reexport.ts':
    "export { readOwnerAccount as ownerRead } from './index.js';",
  'apps/server/src/routes/room-error-response.ts': [
    "import { readOwnerAccount } from '../services/core/auth/index.js';",
    'export function isOwnerCaller(caller: { id: string } | undefined): boolean {',
    '  return caller?.id === readOwnerAccount()?.id;',
    '}',
  ].join('\n'),
  'apps/server/src/services/core/member-checks/directory.ts': [
    "export interface Member { readonly level: 'owner' | 'member' }",
    'export interface MemberDirectory { ownerAccountOf(space: string): string | null }',
  ].join('\n'),
  // The plain call, which the lint rule sees too.
  'apps/server/src/services/plain.ts': [
    "import { readOwnerAccount } from './core/auth/index.js';",
    'export const plain = () => readOwnerAccount();',
  ].join('\n'),
  // A renamed import, a re-export and a local alias: each still the owner read.
  'apps/server/src/services/renamed.ts': [
    "import { readOwnerAccount as who } from './core/auth/index.js';",
    "import { ownerRead } from './core/auth/reexport.js';",
    'const alias = who;',
    'export const renamed = () => [who(), ownerRead(), alias()];',
  ].join('\n'),
  // A destructured dependency, passed on as a value, and handed in by a property.
  'apps/server/src/services/destructured.ts': [
    'interface Deps { isOwner: (id: string) => boolean }',
    'export function check(deps: Deps, id: string): boolean {',
    '  const { isOwner: owns } = deps;',
    '  return owns(id);',
    '}',
    'export const wiring: Deps = { isOwner: (id) => id === "x" };',
  ].join('\n'),
  // The wrapper, the directory's owner read and a member's level.
  'apps/server/src/services/wrapped.ts': [
    "import { isOwnerCaller } from '../routes/room-error-response.js';",
    "import type { Member, MemberDirectory } from './core/member-checks/directory.js';",
    'export const a = (c: { id: string }) => isOwnerCaller(c);',
    "export const b = (d: MemberDirectory) => d.ownerAccountOf('s');",
    "export const c = (member: Member) => member.level === 'owner';",
  ].join('\n'),
  // Not owner tests: a boolean that shares a name, a function of another module that shares one,
  // a literal field, a type position and an import.
  'apps/server/src/services/not-counted.ts': [
    "import type { readOwnerAccount as T } from './core/auth/index.js';",
    'type R = ReturnType<typeof T>;',
    'function readOwnerAccount(): string { return "mine"; }',
    'export function local(isOwner: boolean, r?: R): string {',
    '  const schema = { ownerExists: true };',
    "  return isOwner && schema.ownerExists && r !== undefined ? readOwnerAccount() : '';",
    '}',
  ].join('\n'),
  // The computer-owner check (this computer's own things, M5) is not an owner test of space data.
  'apps/server/src/services/core/computer-owner/computer-owner.ts': [
    'export const computerOwner = () => ({',
    '  is: (user?: { userId: string }) => user?.userId === "x",',
    '  accountId: (): string | null => null,',
    '});',
  ].join('\n'),
  'apps/server/src/routes/local-browser.ts': [
    "import { computerOwner } from '../services/core/computer-owner/computer-owner.js';",
    'export const mine = (u: { userId: string }) => computerOwner().is(u) && computerOwner().accountId();',
  ].join('\n'),
  // The two places exempt by name read the owner and the level without a count.
  'apps/server/src/services/core/member-checks/gate.ts': [
    "import { readOwnerAccount } from '../auth/index.js';",
    "import type { Member } from './directory.js';",
    "export const may = (m: Member) => m.level === 'owner' && readOwnerAccount() !== null;",
  ].join('\n'),
  'apps/server/src/startup/steps/computer-owner.ts': [
    "import { readOwnerAccount } from '../../services/core/auth/index.js';",
    'export const ownerReader = () => readOwnerAccount();',
  ].join('\n'),
  // Tests are not counted.
  'apps/server/src/services/__tests__/plain.test.ts': [
    "import { readOwnerAccount } from '../core/auth/index.js';",
    'readOwnerAccount();',
  ].join('\n'),
};

let fixture: string;

/** A stub for every counted function at its home, so the checker finds each one. */
function withStubs(): Record<string, string> {
  const files: Record<string, string> = { ...FIXTURE };
  for (const [name, homes] of Object.entries(FUNCTION_HOMES)) {
    for (const home of homes) {
      const path = `apps/server/src/${home}`;
      if (files[path]?.includes(`function ${name}(`)) continue;
      files[path] = `${files[path] ?? ''}\nexport function ${name}(): boolean { return false; }`;
    }
  }
  return files;
}

beforeAll(() => {
  fixture = mkdtempSync(join(tmpdir(), 'owner-checks-'));
  for (const [path, text] of Object.entries(withStubs())) {
    mkdirSync(dirname(join(fixture, path)), { recursive: true });
    writeFileSync(join(fixture, path), `${text}\n`);
  }
});

afterAll(() => rmSync(fixture, { recursive: true, force: true }));

describe('measure', { timeout: PROGRAM_TIMEOUT_MS }, () => {
  it('V1: counts every form by resolved binding, and nothing in the exempt places or tests', () => {
    // Purpose: fails if a rename, alias, re-export, destructured dependency, wrapper or
    // directory read slips past the count, or if an exempt place, a test, a boolean that
    // shares a name, a same-named local function or the computer-owner check is counted.
    const { counts } = measure(fixture);
    expect(counts).toEqual({
      'routes/room-error-response.ts|readOwnerAccount': 1,
      'services/destructured.ts|isOwner': 2,
      'services/plain.ts|readOwnerAccount': 1,
      'services/renamed.ts|readOwnerAccount': 4,
      'services/wrapped.ts|isOwnerCaller': 1,
      'services/wrapped.ts|level': 1,
      'services/wrapped.ts|ownerAccountOf': 1,
    });
  });
});

const entry = (cls: Entry['class'], n: number, step?: string): Entry => ({
  class: cls,
  n,
  ...(step ? { step } : {}),
  reason: 'a test entry',
});

const BASE: Baseline = {
  $comment: '',
  counted: { 'services/plain.ts': { readOwnerAccount: [entry('a', 1, 'G7')] } },
  allowed: {
    'routes/config.ts': { readOwnerAccount: [entry('b', 2), entry('c', 1)] },
  },
};

describe('the baseline only falls', () => {
  it('compare: an owner test with no entry is new, one past its entries grew, one below is stale', () => {
    // Purpose: fails if an owner test could land with no class, or a drop could go unlocked.
    const findings = compare(
      {
        'services/plain.ts|readOwnerAccount': 2,
        'routes/config.ts|readOwnerAccount': 2,
        'services/fresh.ts|isOwner': 1,
      },
      BASE
    );
    expect(findings.map((f) => `${f.kind} ${f.file} ${f.name}`).sort()).toEqual([
      'grew services/plain.ts readOwnerAccount',
      'new services/fresh.ts isOwner',
      'stale routes/config.ts readOwnerAccount',
    ]);
  });

  it('raisedAgainst: refuses an entry raised by hand and an added allowed entry', () => {
    // Purpose: fails if a hand edit could raise a number or file a site under a new class
    // without the base having it, in either section.
    const current: Baseline = {
      ...BASE,
      counted: { 'services/plain.ts': { readOwnerAccount: [entry('a', 2, 'G7')] } },
      allowed: {
        'routes/config.ts': { readOwnerAccount: [entry('b', 2), entry('c', 1), entry('e', 1)] },
      },
    };
    expect(raisedAgainst(current, BASE).map((f) => `${f.file} ${f.entry} ${f.count}`)).toEqual([
      'services/plain.ts counted a 2',
      'routes/config.ts allowed e 1',
    ]);
    expect(raisedAgainst(BASE, BASE)).toEqual([]);
  });

  it('raisedAgainst: a same-file rename is a move; growing, adding or moving across file, class or step is raised', () => {
    // Purpose: fails if the move rule (Security, C6) lets a hand edit add a site under a new name.
    const raised = (counted: Baseline['counted']) =>
      raisedAgainst({ ...BASE, counted }, BASE).map(
        (f) => `${f.file} ${f.name} ${f.entry} ${f.count}`
      );
    expect(raised({ 'services/plain.ts': { ownerAccount: [entry('a', 1, 'G7')] } })).toEqual([]);
    expect(raised({ 'services/plain.ts': { ownerAccount: [entry('a', 2, 'G7')] } })).toEqual([
      'services/plain.ts ownerAccount counted a 2',
    ]);
    expect(
      raised({
        'services/plain.ts': {
          readOwnerAccount: [entry('a', 1, 'G7')],
          ownerAccount: [entry('a', 1, 'G7')],
        },
      })
    ).toEqual(['services/plain.ts ownerAccount counted a 1']);
    expect(raised({ 'services/other.ts': { ownerAccount: [entry('a', 1, 'G7')] } })).toEqual([
      'services/other.ts ownerAccount counted a 1',
    ]);
    expect(raised({ 'services/plain.ts': { ownerAccount: [entry('d', 1, 'G7')] } })).toEqual([
      'services/plain.ts ownerAccount counted d 1',
    ]);
    expect(raised({ 'services/plain.ts': { ownerAccount: [entry('a', 1, 'G11')] } })).toEqual([
      'services/plain.ts ownerAccount counted a 1',
    ]);
  });

  it('raisedAgainst: a file git renamed keeps its entries; anything more is still raised', () => {
    // Purpose: fails if a rename lets a hand edit add or raise an entry, or if an unrenamed
    // key could take over another file's entries (architecture, DOR-5598).
    const renames: Record<string, string> = { 'routes/config.ts': 'routes/settings.ts' };
    const moved = (allowed: Baseline['allowed'], with_ = renames) =>
      raisedAgainst({ ...BASE, allowed }, BASE, with_).map(
        (f) => `${f.file} ${f.name} ${f.entry} ${f.count}`
      );
    const same = { readOwnerAccount: [entry('b', 2), entry('c', 1)] };
    expect(moved({ 'routes/settings.ts': same })).toEqual([]);
    expect(moved({ 'routes/settings.ts': { ...same, isOwner: [entry('c', 1)] } })).toEqual([
      'routes/settings.ts isOwner allowed c 1',
    ]);
    expect(
      moved({ 'routes/settings.ts': { readOwnerAccount: [entry('b', 2), entry('c', 2)] } })
    ).toEqual(['routes/settings.ts readOwnerAccount allowed c 2']);
    expect(
      moved({ 'routes/settings.ts': { readOwnerAccount: [entry('b', 2), entry('e', 1)] } })
    ).toEqual(['routes/settings.ts readOwnerAccount allowed e 1']);
    // Without git's rename it is still a move: each class and name's total across files holds.
    expect(moved({ 'routes/settings.ts': same }, {})).toEqual([]);
    // The old file still has its entries: the new one is an addition, not a move.
    expect(moved({ 'routes/config.ts': same, 'routes/settings.ts': same })).toEqual([
      'routes/settings.ts readOwnerAccount allowed b 2',
      'routes/settings.ts readOwnerAccount allowed c 1',
    ]);
  });

  it('raisedAgainst: an allowed entry may move between files when its class and name total holds (DOR-4978)', () => {
    // Purpose: fails if the cross-file move rule (Security, DOR-4978) lets a hand edit add an owner
    // test, change its class or name on the way, or move a `counted` entry across files.
    const base: Baseline = {
      $comment: '',
      counted: { 'services/plain.ts': { readOwnerAccount: [entry('a', 1, 'G7')] } },
      allowed: {
        'routes/onboarding.ts': {
          readOwnerAccount: [entry('e', 1)],
          refuseUnlessAccountOwner: [entry('b', 1)],
        },
      },
    };
    const raised = (current: Pick<Baseline, 'counted' | 'allowed'>) =>
      raisedAgainst(current, base).map((f) => `${f.file} ${f.name} ${f.entry} ${f.count}`);
    const onboarding = { readOwnerAccount: [entry('e', 1)] };
    // (a) The bar's move: onboarding -1, the bar's file +1, class b, same name.
    expect(
      raised({
        counted: base.counted,
        allowed: {
          'routes/onboarding.ts': onboarding,
          'lib/http/account-owner-bar.ts': { refuseUnlessAccountOwner: [entry('b', 1)] },
        },
      })
    ).toEqual([]);
    // (b) A new class-b entry with no matching drop.
    expect(
      raised({
        counted: base.counted,
        allowed: {
          ...base.allowed,
          'lib/http/account-owner-bar.ts': { refuseUnlessAccountOwner: [entry('b', 1)] },
        },
      })
    ).toEqual(['lib/http/account-owner-bar.ts refuseUnlessAccountOwner allowed b 1']);
    // (c) A move that also changes class, b to e.
    expect(
      raised({
        counted: base.counted,
        allowed: {
          'routes/onboarding.ts': onboarding,
          'lib/http/account-owner-bar.ts': { refuseUnlessAccountOwner: [entry('e', 1)] },
        },
      })
    ).toEqual(['lib/http/account-owner-bar.ts refuseUnlessAccountOwner allowed e 1']);
    // (d) One name dropped, another added.
    expect(
      raised({
        counted: base.counted,
        allowed: {
          'routes/onboarding.ts': onboarding,
          'lib/http/account-owner-bar.ts': { isInstallOwner: [entry('b', 1)] },
        },
      })
    ).toEqual(['lib/http/account-owner-bar.ts isInstallOwner allowed b 1']);
    // (e) A `counted` entry moved across files is still raised.
    expect(
      raised({
        counted: { 'services/other.ts': { readOwnerAccount: [entry('a', 1, 'G7')] } },
        allowed: base.allowed,
      })
    ).toEqual(['services/other.ts readOwnerAccount counted a 1']);
  });

  it('renamesSince: reads the server files git records as renamed since the base', () => {
    // Purpose: fails if a copy, an add or a file outside the server counts as a rename.
    const repo = mkdtempSync(join(tmpdir(), 'owner-checks-renames-'));
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
        cwd: repo,
        stdio: 'pipe',
      });
    try {
      const body = Array.from({ length: 20 }, (_, i) => `export const line${i} = ${i};`).join('\n');
      mkdirSync(join(repo, 'apps/server/src/routes'), { recursive: true });
      writeFileSync(join(repo, 'apps/server/src/routes/old.ts'), body);
      writeFileSync(join(repo, 'outside.ts'), body);
      git('init', '-q');
      git('add', '-A');
      git('commit', '-q', '-m', 'base');
      git('mv', 'apps/server/src/routes/old.ts', 'apps/server/src/routes/new.ts');
      git('mv', 'outside.ts', 'moved.ts');
      writeFileSync(join(repo, 'apps/server/src/routes/added.ts'), 'export const a = 1;');
      git('add', '-A');
      git('commit', '-q', '-m', 'rename');
      expect(renamesSince(repo, 'HEAD~1')).toEqual({ 'routes/old.ts': 'routes/new.ts' });
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('EXEMPT is exactly these places', () => {
    // Purpose: fails if a file or folder joins the exemption without Security reading it.
    expect(EXEMPT).toEqual([
      'services/core/member-checks/',
      'startup/steps/computer-owner.ts',
      'startup/member-directory.ts',
      'services/core/person-gate/person-gate.ts',
      'startup/person-gate.ts',
    ]);
  });

  it('--update lowers counted entries first, drops empty ones, and never raises', () => {
    // Purpose: fails if --update could raise an entry, keep a stale one, or spend a drop on
    // the allowed list while a site to move is still counted.
    const base: Baseline = {
      ...BASE,
      counted: { 'routes/config.ts': { readOwnerAccount: [entry('a', 1, 'G7')] } },
    };
    const next = lowered(
      { 'routes/config.ts|readOwnerAccount': 3, 'services/plain.ts|readOwnerAccount': 5 },
      base
    );
    expect(next.counted).toEqual({});
    expect(next.allowed).toEqual({
      'routes/config.ts': { readOwnerAccount: [entry('b', 2), entry('c', 1)] },
    });
  });

  it('readBaseline refuses an entry with no reason, a counted entry with no step, or a class in the wrong section', () => {
    // Purpose: fails if a site could be filed without the line that says why, or a site that
    // stays could sit in the section that must empty.
    const text = (b: unknown) => JSON.stringify(b);
    const noReason = {
      counted: {},
      allowed: { f: { isOwner: [{ class: 'e', n: 1, reason: '' }] } },
    };
    const noStep = {
      counted: { f: { isOwner: [{ class: 'a', n: 1, reason: 'r' }] } },
      allowed: {},
    };
    const wrong = {
      counted: { f: { isOwner: [{ class: 'e', n: 1, step: 'G7', reason: 'r' }] } },
      allowed: {},
    };
    for (const bad of [noReason, noStep, wrong]) {
      expect(() => readBaseline(text(bad), 'test')).toThrow(/must be entries/u);
    }
  });

  it('the committed baseline is valid', () => {
    // Purpose: fails if the baseline in the tree breaks its own schema.
    const baseline = readBaseline(readFileSync(join(ROOT, BASELINE_PATH), 'utf8'), BASELINE_PATH);
    expect(Object.keys(baseline.allowed).length).toBeGreaterThan(0);
  });
});
