/**
 * Behaviour 2: deferred checks. All 50 migrations apply; every deferred trigger and the one
 * deferred foreign key (0013) is deferrable and initially deferred; a transaction that breaks one
 * mid-way and mends it commits; one that does not mend it fails at COMMIT, not before.
 * Assertions from migrate.integration.test.ts:431 (tgdeferrable AND tginitdeferred).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  loadFixture,
  MIGRATIONS_DIR,
  startSpace,
  type Fixture,
  type RunningSpace,
} from '../space-harness.ts';
import { BACKEND, freePort } from './backend.ts';

let space: RunningSpace;
let fixture: Fixture;

beforeAll(async () => {
  space = await startSpace({ backend: BACKEND, port: await freePort() });
  fixture = await loadFixture(space, 1);
});
afterAll(async () => {
  await space.stop();
});

/** Every deferred constraint trigger the migrations create, by name, read from their SQL. */
function deferredTriggerNames(): string[] {
  const names = new Set<string>();
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql'))) {
    const sql = readFileSync(`${MIGRATIONS_DIR}${file}`, 'utf8');
    for (const match of sql.matchAll(
      /CREATE CONSTRAINT TRIGGER\s+(\w+)[\s\S]*?DEFERRABLE INITIALLY DEFERRED/g
    ))
      names.add(match[1]);
  }
  return [...names].sort();
}

describe(`deferred checks on ${BACKEND}`, () => {
  it('applies all 50 migrations', async () => {
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql'));
    expect(files).toHaveLength(50);
    const applied = await space.pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM community_migrations'
    );
    expect(Number(applied.rows[0].count)).toBe(50);
  });

  it('reports every deferred trigger and the deferred foreign key as deferred', async () => {
    // Later migrations drop some of the triggers earlier ones made; judge the ones that remain.
    const declared = deferredTriggerNames();
    const live = await space.pool.query<{ tgname: string; deferred: boolean }>(
      `SELECT DISTINCT tgname, (tgdeferrable AND tginitdeferred) AS deferred FROM pg_trigger
       WHERE NOT tgisinternal AND tgconstraint <> 0 ORDER BY tgname`
    );
    expect(live.rows.length).toBeGreaterThanOrEqual(5);
    expect(live.rows.filter((r) => !r.deferred)).toEqual([]);
    expect(live.rows.map((r) => r.tgname).filter((n) => !declared.includes(n))).toEqual([]);
    for (const name of ['entries_number_at_commit', 'members_owner_lifecycle'])
      expect(live.rows.map((r) => r.tgname)).toContain(name);
    const fk = await space.pool.query(
      `SELECT condeferrable, condeferred FROM pg_constraint
       WHERE conname='entry_redactions_channel_tenant_fk'`
    );
    expect(fk.rows).toEqual([{ condeferrable: true, condeferred: true }]);
  });

  it('commits a transaction that breaks a deferred check and mends it', async () => {
    const client = await space.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("UPDATE members SET active=false WHERE community_id=$1 AND role='owner'", [
        fixture.communityId,
      ]);
      await client.query("UPDATE members SET active=true WHERE community_id=$1 AND role='owner'", [
        fixture.communityId,
      ]);
      await expect(client.query('COMMIT')).resolves.toBeDefined();
    } finally {
      client.release();
    }
  });

  it('fails at COMMIT, not before, when the break is not mended', async () => {
    const client = await space.pool.connect();
    try {
      await client.query('BEGIN');
      await expect(
        client.query("UPDATE members SET active=false WHERE community_id=$1 AND role='owner'", [
          fixture.communityId,
        ])
      ).resolves.toBeDefined();
      await expect(client.query('COMMIT')).rejects.toThrow(/exactly one active owner/);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    const owners = await space.pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM members WHERE community_id=$1 AND role='owner' AND active",
      [fixture.communityId]
    );
    expect(owners.rows[0].count).toBe('1');
  });
});
