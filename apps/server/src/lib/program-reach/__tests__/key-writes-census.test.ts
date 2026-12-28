/**
 * The census of what a program's key may change: every capability that changes
 * something, and is not a person's alone, has a stated answer in `KEY_WRITES`.
 * A new one with no answer fails here, and is refused to every key until
 * someone states one.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extensionDomainName } from '@dorkos/shared/capabilities';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { composeCapabilityRegistryForDocs } from '../../../services/core/self-description/dorkos-registry.js';
import { installProgramReach } from '../program-reach.js';
import { KEY_WRITES, keyWriteAnswer, keyWritesOf } from '../key-writes.js';
import { everyKeyReachesAll, installPrograms, keyUser } from './program-fixture.js';

const all = composeCapabilityRegistryForDocs().capabilities;
/** A person's own capability refuses every key already (`person_only`). */
const writes = all
  .filter((capability) => capability.tier !== 'observe')
  .filter((capability) => capability.surfaces.http?.audience !== 'person')
  .map((capability) => capability.id);

describe('what a key may change, census', () => {
  it('answers every capability that changes something', () => {
    expect(writes.length).toBeGreaterThan(100);
    expect(writes.filter((id) => keyWriteAnswer(id) === undefined)).toEqual([]);
  });

  it('has no row for a capability that is gone', () => {
    const ids = all.map((capability) => capability.id);
    const used = (row: string) =>
      ids.some((id) => (row.endsWith('.*') ? id.startsWith(row.slice(0, -1)) : id === row));
    expect(Object.keys(KEY_WRITES).filter((row) => !used(row))).toEqual([]);
  });

  it('lets every key call only these two, which note what went wrong', () => {
    const open = Object.keys(KEY_WRITES).filter((row) => KEY_WRITES[row] === 'records');
    expect(open.sort()).toEqual(['errors.report', 'sessions.report_stream_health']);
  });
});

describe('a key', () => {
  beforeEach(() => {
    installPrograms([
      { id: 'full', row: { reach: 'all', levelJson: '{"asks":"never","reach":"everything"}' } },
      { id: 'unreadable', row: { reach: 'all', levelJson: '{"asks":"never"}' } },
    ]);
  });
  afterEach(() => installProgramReach(null));

  const codeFor = (user: Parameters<typeof keyWritesOf>[0]['user'], id: string) =>
    keyWritesOf({ user })?.refusal(id, 'act')?.code;

  it('is refused a tool with no stated answer, whatever its level', () => {
    expect(codeFor(keyUser('full'), 'invented.change_it')).toBe('person_only');
  });

  it.each([
    'todos.add',
    'todos.update',
    'todos.run_again',
    'todo_promises.add',
    'todo_promises.update',
  ])('is refused an agent’s own to-do tool at any level, before a card: %s', (id) => {
    expect(codeFor(keyUser('full'), id)).toBe('person_only');
    expect(codeFor(keyUser('no-level'), id)).toBe('person_only');
    expect(keyWritesOf({ user: keyUser('no-level') })?.asks({ id, tier: 'act', input: {} })).toBe(
      false
    );
  });

  it('is Read only when its level cannot be read or it has no record id', () => {
    expect(codeFor(keyUser('unreadable'), 'operator.update_agent')).toBe('key_read_only');
    expect(codeFor({ credential: 'api-key' }, 'operator.update_agent')).toBe('key_read_only');
  });

  it('is asked about before it opens a terminal at any level but Full autonomy', () => {
    const asks = (id: string) =>
      keyWritesOf({ user: keyUser('full') })?.asks({ id, tier: 'act', input: { cwd: '/x' } });
    expect(asks('terminal.create')).toBe(false);
    // A level added later that never asks, but does not reach everything.
    everyKeyReachesAll({ asks: 'never', reach: 'edit' });
    expect([asks('terminal.create'), asks('terminal.close')]).toEqual([true, false]);
  });

  it('needs Full autonomy for a `full` row, and nobody is asked', () => {
    const rows = KEY_WRITES as Record<string, (typeof KEY_WRITES)[string]>;
    rows['testfull.change_it'] = 'full';
    const at = (level: Parameters<typeof everyKeyReachesAll>[0]) => {
      everyKeyReachesAll(level);
      const rule = keyWritesOf({ user: keyUser('any') })!;
      const call = { id: 'testfull.change_it', tier: 'destructive', input: {} } as const;
      return [rule.refusal(call.id, call.tier)?.code, rule.asks(call)];
    };
    try {
      const { 'Full autonomy': full, ...lower } = PROGRAM_LEVELS;
      // The last is a level added later that never asks, but does not reach everything.
      for (const level of [null, ...Object.values(lower), { asks: 'never', reach: 'edit' }]) {
        expect(at(level as typeof full), JSON.stringify(level)).toEqual(['key_needs_full', false]);
      }
      expect(at(full)).toEqual([undefined, false]);
    } finally {
      delete rows['testfull.change_it'];
    }
  });

  it('meets its level on a mini app’s tool', () => {
    const tool = `${extensionDomainName('northwind')}.send_order`;
    expect(codeFor(keyUser('full'), tool)).toBeUndefined();
    expect(codeFor(keyUser('no-level'), tool)).toBe('key_read_only');
  });
});
