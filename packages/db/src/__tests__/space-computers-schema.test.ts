/**
 * The computer record's tables hold their own rules (spec
 * `space-computer-contract` §8 and §9, W5): a ULID id, a closed kind, one home
 * with no channel, a cloud id only on a cloud computer, an install hash only on
 * the home, one live record per channel, and a placement that always names a
 * record that stays.
 */
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDb, runMigrations, spaceComputerAgents, spaceComputers, type Db } from '../index.js';

const ID = (n: number) => `01JAAAAAAAAAAAAAAAAAAAAA${String(n).padStart(2, '0')}`;
const AT = '2026-12-01T00:00:00.000Z';

function db(): Db {
  const made = createDb(':memory:');
  runMigrations(made);
  return made;
}

/** One record, overriding what a row checks. */
function insert(target: Db, row: Partial<typeof spaceComputers.$inferInsert>) {
  target
    .insert(spaceComputers)
    .values({
      id: ID(1),
      channelComputerId: 'box-1',
      name: 'Box',
      kind: 'added',
      linkedAt: AT,
      ...row,
    })
    .run();
}

describe('space_computers', () => {
  it('takes a linked computer and the home, with an empty event list', () => {
    const target = db();
    insert(target, {});
    insert(target, {
      id: ID(2),
      channelComputerId: null,
      kind: 'own',
      installHostHash: '0123456789abcdef0123456789abcdef',
    });
    const rows = target.select().from(spaceComputers).all();
    expect(rows.map((row) => row.kind).sort()).toEqual(['added', 'own']);
    expect(rows[0]?.eventsJson).toBe('[]');
  });

  it.each([
    ['an id that is no ULID', { id: 'not-a-ulid' }],
    ['a kind off the list', { kind: 'mac' as never }],
    ['a linked computer with no channel', { channelComputerId: null }],
    ['the home with a channel', { kind: 'own' as const }],
    ['a cloud computer with no cloud id', { kind: 'cloud' as const }],
    ['a cloud id on another kind', { cloudComputerId: 'cc_1' }],
    ['an install hash off the home', { installHostHash: '0123456789abcdef0123456789abcdef' }],
    ['events that are not JSON', { eventsJson: 'nope' }],
    ['features that are not JSON', { featuresJson: '{' }],
  ])('refuses %s', (_label, row) => {
    expect(() => insert(db(), row)).toThrow(/CHECK constraint failed/);
  });

  it('refuses an unlinked home, a malformed install hash and a second home', () => {
    const own = { channelComputerId: null, kind: 'own' as const };
    expect(() => insert(db(), { ...own, unlinkedAt: AT })).toThrow(/CHECK/);
    expect(() => insert(db(), { ...own, installHostHash: 'ABCDEF' })).toThrow(/CHECK/);
    const target = db();
    insert(target, own);
    expect(() => insert(target, { ...own, id: ID(2) })).toThrow(/UNIQUE/);
  });

  it('holds one live record per channel, and any number unlinked', () => {
    const target = db();
    insert(target, { unlinkedAt: AT });
    insert(target, { id: ID(2) });
    expect(() => insert(target, { id: ID(3) })).toThrow(/UNIQUE/);
  });
});

describe('space_computer_agents', () => {
  it('places an agent on a record, and keeps the record from going', () => {
    const target = db();
    insert(target, {});
    target
      .insert(spaceComputerAgents)
      .values({ agentId: 'agent-1', hostId: ID(1), placedAt: AT })
      .run();
    expect(() =>
      target
        .insert(spaceComputerAgents)
        .values({ agentId: 'agent-2', hostId: ID(9), placedAt: AT })
        .run()
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      target
        .delete(spaceComputers)
        .where(eq(spaceComputers.id, ID(1)))
        .run()
    ).toThrow(/FOREIGN KEY/);
  });
});
