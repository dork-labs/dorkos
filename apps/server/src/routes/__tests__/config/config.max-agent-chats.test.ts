/**
 * `PATCH /api/config` and how many agent chats run at once (DOR-3441 follow-up):
 * the same rule as the action. The person in the app raises it (the Control
 * Center row from #5475 writes here); an agent's request is refused a raise and
 * sent to `set_max_agent_chats`, may still lower it, and 65 is refused for
 * everyone. Every refusal checks the store too.
 */
import { beforeEach, describe, it, expect } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents, type Db } from '@dorkos/db';
import { asAgent, asPerson, server, store, useFreshConfigApp } from './config.fixtures.js';

/** PATCH the setting as whoever the fixture's caller names now. */
const send = (maxAgentChats: number) =>
  request(server).patch('/api/config').send({ runtimes: { maxAgentChats } });

describe('PATCH /api/config, agent chats at once', () => {
  useFreshConfigApp();
  let db: Db;

  beforeEach(async () => {
    // The fresh router's own audit trail, imported after its `vi.resetModules()`.
    const { initAuditTrail } = await import('../../../services/record/audit/audit-trail.js');
    const { AuditLog } = await import('../../../services/record/audit/audit-log.js');
    const { AccountIds } = await import('../../../services/record/audit/account-ids.js');
    db = createTestDb();
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
  });

  it('lets the person raise it, and logs it as their own write', async () => {
    const response = await asPerson(send(12));
    expect(response.status).toBe(200);
    expect((await store()).get('runtimes').maxAgentChats).toBe(12);
    const rows = db
      .select()
      .from(auditEvents)
      .all()
      .filter((row) => row.action === 'runtimes.max_agent_chats.changed');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.visibility).toBe('space');
    expect(JSON.parse(rows[0]!.change ?? '[]')).toEqual(
      expect.arrayContaining([
        { field: 'runtimes.maxAgentChats', before: 8, after: 12 },
        { field: 'allowedBy', after: 'person' },
      ])
    );
  });

  it('refuses an agent’s raise and points at the action, but lets it lower', async () => {
    asAgent();
    const raised = await send(12);
    expect(raised.status).toBe(403);
    expect(raised.body.paths).toEqual(['runtimes.maxAgentChats']);
    expect(raised.body.message).toContain('set_max_agent_chats');
    expect((await store()).get('runtimes').maxAgentChats).toBe(8);

    const lowered = await send(2);
    expect(lowered.status).toBe(200);
    expect((await store()).get('runtimes').maxAgentChats).toBe(2);
  });

  it('refuses 65 even for the person, with a sentence', async () => {
    const response = await asPerson(send(65));
    expect(response.status).toBe(400);
    expect(response.body.message).toContain('over the most DorkOS allows: 64');
    expect((await store()).get('runtimes').maxAgentChats).toBe(8);
  });
});
