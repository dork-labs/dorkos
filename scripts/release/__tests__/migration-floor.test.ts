/**
 * The config migration floor, planned over the fixture release point (last
 * release 0.20.0, a patch's worth of fragments): the release reaches the
 * newest pending key, follows a chain of stacked keys to its top, and refuses
 * a key the table's rule never opens.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS_FILE } from '../migration-table.ts';
import { planJson, type ReleasePlan } from '../plan.ts';
import { fixtureRepo, FIXTURE_MIGRATIONS, type FixtureRepo } from './fixture-repo.ts';

let repo: FixtureRepo;
beforeEach(() => {
  repo = fixtureRepo();
});
afterEach(() => repo.cleanup());

const ADDED =
  '---\ncovers:\n  - "feat(todos): to-dos for everyone"\n---\n\n### Added\n\n- Add to-dos.\n';

/** Write the fixture table (or `table`) with `keys` appended, in the order given. */
function withKeys(keys: string[], table = FIXTURE_MIGRATIONS): void {
  const added = keys.map((key) => `  '${key}': later,\n`).join('');
  repo.write(MIGRATIONS_FILE, table.replace('} as const;', `${added}} as const;`));
}

function versionOf(plan: ReleasePlan): string {
  return plan.changes.find((entry) => entry.path === 'VERSION')?.after ?? '';
}

describe('the config migration floor', () => {
  it('leaves the bump alone when every key has run, the leading 1.0.0 sentinel included', () => {
    const plan = repo.plan();
    expect(plan.decision).toMatchObject({ version: '0.20.1', bump: 'patch' });
    expect(plan.decision.migrationKey).toBeUndefined();
    expect(plan.prBody).not.toContain('Config migrations');
  });

  it('raises a patch to the newest key and says why in the plan and the PR body', () => {
    withKeys(['0.21.0']);
    const plan = repo.plan();
    expect(plan.decision).toMatchObject({
      version: '0.21.0',
      bump: 'minor',
      migrationKey: '0.21.0',
      raisedFrom: '0.20.1',
    });
    expect(plan.decision.reason).toContain("config migration key '0.21.0'");
    expect(plan.decision.reason).not.toContain('stacked');
    expect(versionOf(plan)).toBe('0.21.0');
    expect(JSON.parse(planJson(plan))).toMatchObject({
      migrationKey: '0.21.0',
      raisedFrom: '0.20.1',
    });
    expect(plan.prBody).toContain('raised from 0.20.1 to reach the key `0.21.0`');
  });

  it('keeps a bump that already reaches the key, and names the key', () => {
    withKeys(['0.20.1']);
    const plan = repo.plan();
    expect(plan.decision).toMatchObject({ version: '0.20.1', migrationKey: '0.20.1' });
    expect(plan.decision.raisedFrom).toBeUndefined();
    expect(plan.prBody).toContain('the newest key, `0.20.1`, runs in this release');
  });

  it('refuses a key that is neither the next patch nor the next minor, the sentinel moved included', () => {
    for (const key of ['0.22.0', '0.20.2', '0.21.1']) {
      withKeys([key]);
      expect(() => repo.plan(), key).toThrow(`'${key}', which is neither the next patch`);
    }
    withKeys(['1.0.0'], FIXTURE_MIGRATIONS.replace("'1.0.0'", "'0.18.0'"));
    expect(() => repo.plan()).toThrow(/'1.0.0', which is neither/);
  });

  it('follows two stacked keys to the top one, and names the chain', () => {
    withKeys(['0.21.0', '0.22.0']);
    const plan = repo.plan();
    expect(plan.decision).toMatchObject({
      version: '0.22.0',
      bump: 'minor',
      migrationKey: '0.22.0',
      raisedFrom: '0.20.1',
    });
    expect(plan.decision.reason).toContain(
      "config migration key '0.22.0', the top of the stacked pending keys 0.21.0, 0.22.0,"
    );
    expect(versionOf(plan)).toBe('0.22.0');
    expect(plan.prBody).toContain('raised from 0.20.1 to reach the key `0.22.0`');
  });

  it('follows three stacked keys, in any table order, above a minor the fragments call for', () => {
    repo.write('changelog/unreleased/261102-000000-todos.md', ADDED);
    withKeys(['0.23.0', '0.21.0', '0.22.0']);
    expect(repo.plan().decision).toMatchObject({
      version: '0.23.0',
      migrationKey: '0.23.0',
      raisedFrom: '0.21.0',
    });
  });

  it('follows a chain that opens at the next patch, then climbs a minor', () => {
    withKeys(['0.20.1', '0.21.0']);
    expect(repo.plan().decision).toMatchObject({ version: '0.21.0', raisedFrom: '0.20.1' });
    withKeys(['0.20.1', '0.20.2']);
    expect(() => repo.plan()).toThrow(
      "'0.20.2', which is neither the next patch (0.20.1) nor the next minor (0.21.0) after 0.20.0, nor the next minor (0.21.0) after the pending key '0.20.1'"
    );
  });

  it('refuses a gap in the chain, naming the key that breaks it', () => {
    withKeys(['0.21.0', '0.23.0', '0.24.0']);
    expect(() => repo.plan()).toThrow(
      /'0.23.0', which is neither the next patch .* nor the next minor \(0.22.0\) after the pending key '0.21.0' below it, so it breaks the chain of stacked keys. It is almost surely a typo/
    );
    withKeys(['0.21.0', '1.0.0'], FIXTURE_MIGRATIONS.replace("'1.0.0'", "'0.18.0'"));
    expect(() => repo.plan()).toThrow(/'1.0.0', which is neither/);
  });

  it('refuses a chain whose first key the rule never opens', () => {
    withKeys(['0.22.0', '0.23.0']);
    expect(() => repo.plan()).toThrow(
      "'0.22.0', which is neither the next patch (0.20.1) nor the next minor (0.21.0) after 0.20.0. It is almost surely a typo"
    );
  });

  it('lets --version name any version at or above the newest key, and refuses one below it', () => {
    withKeys(['0.21.0']);
    expect(() => repo.plan({ version: '0.20.5' })).toThrow(/below the newest config migration key/);
    expect(repo.plan({ version: '0.21.0' }).version).toBe('0.21.0');
    withKeys(['0.23.0']);
    expect(repo.plan({ version: '0.23.0' }).decision).toMatchObject({ migrationKey: '0.23.0' });
    withKeys(['0.21.0', '0.22.0']);
    expect(() => repo.plan({ version: '0.21.0' })).toThrow(
      /below the newest config migration key, '0.22.0'/
    );
  });

  it('refuses a table it cannot read rather than planning past it', () => {
    repo.write(MIGRATIONS_FILE, 'export const OTHER = {};\n');
    expect(() => repo.plan()).toThrow(/cannot tell which migrations it must reach/);
    repo.remove(MIGRATIONS_FILE);
    expect(() => repo.plan()).toThrow(/has no file apps\/server/);
  });
});
