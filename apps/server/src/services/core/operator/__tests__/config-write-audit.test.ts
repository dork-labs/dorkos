/**
 * Config changes in the audit log (spec `audit-trail` PR2): every changed leaf
 * with its value before and after, under whoever made the change, with secret
 * values emptied. Before this, a config change left only key names in a
 * rotating server log.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents, type Db } from '@dorkos/db';
import '../../../../__tests__/setup/reaches-a-turn.js';

describe('config changes in the audit log', () => {
  let tmpDir: string;
  let db: Db;
  let write: typeof import('../config-write.js');
  let configManager: import('../../config-manager.js').ConfigManager;
  let runWithAuditActor: typeof import('../../../record/audit/audit-context.js').runWithAuditActor;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-config-audit-'));
    process.env.DORK_HOME = tmpDir;
    configManager = (await import('../../config-manager.js')).initConfigManager(tmpDir);
    write = await import('../config-write.js');
    ({ runWithAuditActor } = await import('../../../record/audit/audit-context.js'));
    const { AuditLog } = await import('../../../record/audit/audit-log.js');
    const { AccountIds } = await import('../../../record/audit/account-ids.js');
    const { initAuditTrail } = await import('../../../record/audit/audit-trail.js');
    db = createTestDb();
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.resetModules();
  });

  const rows = () => db.select().from(auditEvents).all();

  it('records each changed setting with before and after, under the person who changed it', () => {
    const owner = {
      actor: { accountId: 'install:inst-1', kind: 'person' as const, name: 'Owner' },
      surface: 'app' as const,
    };
    const before = configManager.get('scheduler').maxConcurrentRuns;
    runWithAuditActor(owner, () =>
      write.applyGuardedConfigWrite({
        patch: { scheduler: { maxConcurrentRuns: before === 2 ? 3 : 2 } },
        authority: write.LOCAL_OPERATOR_AUTHORITY,
        source: 'settings',
        writer: { kind: 'unattributed' },
      })
    );

    const [row] = rows();
    expect(row).toMatchObject({
      action: 'config.changed',
      actorId: 'install:inst-1',
      targetId: 'config.json',
    });
    expect(JSON.parse(row!.change!)).toEqual([
      { field: 'scheduler.maxConcurrentRuns', before, after: before === 2 ? 3 : 2 },
    ]);
  });

  it('keeps a secret setting’s name and none of its values', () => {
    write.applyGuardedConfigWrite({
      patch: { tunnel: { authtoken: 'supersecret-key-value' } },
      authority: write.LOCAL_OPERATOR_AUTHORITY,
      source: 'settings',
      writer: { kind: 'unattributed' },
    });
    const all = JSON.stringify(rows());
    expect(all).not.toContain('supersecret-key-value');
    expect(JSON.parse(rows()[0]!.change!)).toEqual([{ field: 'tunnel.authtoken', redacted: true }]);
  });

  it('records a purpose-built writer’s change, naming the writer', () => {
    const before = configManager.get('scheduler');
    const after = { ...before, retentionCount: before.retentionCount + 1 };
    write.logConfigWrite('the task scheduler', 'scheduler', before, after);
    expect(rows()[0]).toMatchObject({
      action: 'config.changed',
      summary: expect.stringContaining('through the task scheduler'),
    });
  });

  it('keeps where usage data goes out of every row an agent can read', async () => {
    const { AuditLog } = await import('../../../record/audit/audit-log.js');
    const telemetry = configManager.get('telemetry');
    const destination = {
      id: 'td_0123456789abcdef',
      name: 'Made-up name',
      enabled: true,
      format: 'otlp' as const,
      endpoint: 'https://otel.made-up.test/secret-path',
      headers: [
        {
          name: 'x-made-up-header',
          valueRef: 'file:telemetry-destination:td_0123456789abcdef:header-0',
        },
      ],
    };
    const added = {
      ...telemetry,
      destinations: { alsoSendToDorkos: false, list: [destination] },
    };
    const renamed = {
      ...added,
      destinations: { alsoSendToDorkos: false, list: [{ ...destination, name: 'Other name' }] },
    };
    write.logConfigWrite('where usage data goes', 'telemetry', telemetry, added);
    write.logConfigWrite('where usage data goes', 'telemetry', added, renamed);
    write.logConfigWrite('where usage data goes', 'telemetry', renamed, telemetry);

    expect(rows()).toHaveLength(3);
    const stored = JSON.stringify(rows());
    for (const shown of [
      'otel.made-up.test',
      'secret-path',
      'x-made-up-header',
      'file:',
      'Made-up name',
      'Other name',
    ]) {
      expect(stored).not.toContain(shown);
    }
    const agent = { kind: 'agent' as const, accountId: '01AGENTMADEUP' };
    expect(new AuditLog(db).query({ limit: 50 }, agent).events).toEqual([]);
  });

  it('records nothing when nothing changed', () => {
    const same = configManager.get('scheduler');
    write.logConfigWrite('the task scheduler', 'scheduler', same, same);
    expect(rows()).toEqual([]);
  });
});
