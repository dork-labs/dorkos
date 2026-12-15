/**
 * Audit rows an earlier release wrote under a retired name (DOR-5699). Rows are
 * append-only and hash-chained, so a stored `commitment.kept` stays exactly that
 * forever; every reader still finds it under the name the record uses now, `todo.`.
 */
import { describe, it, expect } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { composeRegistry } from '../../../core/capabilities/registry.js';
import { AuditLog } from '../audit-log.js';
import { auditDomain } from '../audit-capabilities.js';
import { AccountIds } from '../account-ids.js';
import type { AuditQueryResult } from '@dorkos/shared/audit-schemas';

const LOGGER = { debug() {}, info() {}, warn() {}, error() {} };

/** A log holding one stored old-name row, one new to-do row and one unrelated row. */
function setup() {
  const db = createTestDb();
  const log = new AuditLog(db);
  const base = {
    actor: { accountId: 'agent-juno', kind: 'agent' as const, name: 'Juno' },
    source: { surface: 'mcp' as const },
    outcome: 'ok' as const,
    visibility: 'space' as const,
  };
  log.record({
    ...base,
    action: 'commitment.kept',
    operation: 'modify',
    target: { type: 'commitment', id: 'p-old', containerId: 'agent-juno' },
    summary: 'Send the weekly numbers',
  });
  log.record({
    ...base,
    action: 'todo.kept',
    operation: 'modify',
    target: { type: 'todo', id: 'p-new', containerId: 'agent-juno' },
    summary: 'Book the venue',
  });
  log.record({
    ...base,
    action: 'config.changed',
    operation: 'execute',
    summary: 'Changed a setting',
  });
  const accounts = new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null });
  const registry = composeRegistry([auditDomain], {
    logger: LOGGER,
    auditDeps: {
      log,
      accounts,
      sessionVisibilities: () => new Map(),
      readTranscript: async () => undefined,
    },
  });
  return { log, registry };
}

const summaries = (result: AuditQueryResult) => result.events.map((e) => e.summary);

describe('audit rows under a retired name (DOR-5699)', () => {
  it('shows a stored commitment row in Activity, unchanged', () => {
    const { log } = setup();
    const page = log.query({ limit: 50 }, { kind: 'owner' });
    const old = page.events.find((e) => e.summary === 'Send the weekly numbers');
    expect(old).toMatchObject({ action: 'commitment.kept', target: { type: 'commitment' } });
  });

  it.each(['todo', 'todo.', 'todo.kept', 't'])(
    'finds it with audit_query for %s, beside the new rows',
    async (action) => {
      const { registry } = setup();
      const result = (await registry.invoke('audit.query', { action }, {})) as AuditQueryResult;
      expect(summaries(result)).toEqual(['Book the venue', 'Send the weekly numbers']);
    }
  );

  it.each(['commitment', 'commitment.', 'commitment.kept'])(
    'still answers the old name %s, now with the new rows too',
    async (action) => {
      const { registry } = setup();
      const result = (await registry.invoke('audit.query', { action }, {})) as AuditQueryResult;
      expect(summaries(result)).toEqual(['Book the venue', 'Send the weekly numbers']);
    }
  );

  it('keeps a prefix that names neither family exact', async () => {
    const { registry } = setup();
    const kept = (await registry.invoke(
      'audit.query',
      { action: 'todo.dropped' },
      {}
    )) as AuditQueryResult;
    expect(kept.events).toEqual([]);
    const config = (await registry.invoke('audit.query', { action: 'c' }, {})) as AuditQueryResult;
    expect(summaries(config)).toEqual(['Changed a setting', 'Send the weekly numbers']);
  });
});
