/**
 * How many agent chats run at once (`runtimes.maxAgentChats`) follows its own
 * action at every general settings door (DOR-3441 follow-up): `config_patch`
 * and `dorkos config set` here, `PATCH /api/config` in
 * `routes/__tests__/config/config.max-agent-chats.test.ts`. Over 64 is refused
 * for everyone, anyone may lower it, only a person raises it here (an agent is
 * sent to the action, even with a person's yes on a `config_patch` card), and
 * every change writes one `runtimes.max_agent_chats.changed` row.
 *
 * Runs the real handler and guarded writer against a real `ConfigManager` and
 * audit log over a temp data directory.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents, type Db } from '@dorkos/db';

import type { ConfigManager } from '../../config-manager.js';
import '../../../../__tests__/setup/reaches-a-turn.js';

describe('agent chats at once at the general settings doors', () => {
  let tmpDir: string;
  let db: Db;
  let configManager: ConfigManager;
  let write: typeof import('../config-write.js');
  let handlers: typeof import('../operator-tool-handlers.js');

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-config-write-agent-chats-'));
    vi.stubEnv('DORK_HOME', tmpDir);
    configManager = (await import('../../config-manager.js')).initConfigManager(tmpDir);
    write = await import('../config-write.js');
    handlers = await import('../operator-tool-handlers.js');
    const { AuditLog } = await import('../../../record/audit/audit-log.js');
    const { AccountIds } = await import('../../../record/audit/account-ids.js');
    const { initAuditTrail } = await import('../../../record/audit/audit-trail.js');
    const { onAgentChatsRunning } = await import('../agent-chats/max-agent-chats.js');
    onAgentChatsRunning(() => 0);
    db = createTestDb();
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  const stored = () => configManager.get('runtimes').maxAgentChats;
  const rows = () => db.select().from(auditEvents).all();
  const changeRows = () =>
    rows()
      .filter((row) => row.action === 'runtimes.max_agent_chats.changed')
      .map((row) => ({
        row,
        fields: Object.fromEntries(
          (JSON.parse(row.change ?? '[]') as { field: string }[]).map((e) => [e.field, e])
        ),
      }));

  /** An agent's `config_patch`, optionally with a person's yes on its card. */
  async function configPatch(patch: Record<string, unknown>, approved = false) {
    const handler = handlers.createConfigPatchHandler(
      { agentPath: '/projects/foreman', displayName: 'Foreman', createdAt: '2026-01-01' },
      approved ? { via: 'approval', approvalId: 'appr-1' } : undefined,
      { sessionId: 'chat-patch' }
    );
    const result = await handler({ patch });
    return {
      isError: result.isError === true,
      payload: JSON.parse(result.content[0]!.text) as Record<string, unknown>,
    };
  }

  it('sends an agent’s config_patch raise to the action, even with a person’s yes', async () => {
    for (const approved of [false, true]) {
      const { isError, payload } = await configPatch({ runtimes: { maxAgentChats: 12 } }, approved);
      expect(isError).toBe(true);
      expect(payload).toMatchObject({ code: 'MAX_AGENT_CHATS', paths: ['runtimes.maxAgentChats'] });
      expect(String(payload.message)).toContain('set_max_agent_chats');
    }
    expect(stored()).toBe(8);
    expect(changeRows()).toEqual([]);
  });

  it('lets an agent’s config_patch lower it, and logs it', async () => {
    const { isError } = await configPatch({ runtimes: { maxAgentChats: 3 } });
    expect(isError).toBe(false);
    expect(stored()).toBe(3);
    const [{ row, fields }] = changeRows();
    expect(fields['runtimes.maxAgentChats']).toMatchObject({ before: 8, after: 3 });
    expect(fields.allowedBy).toMatchObject({ after: 'lower' });
    expect(fields.markedTurn).toMatchObject({ after: false });
    expect(fields.runningChats).toMatchObject({ after: 0 });
    expect(JSON.parse(row.source)).toMatchObject({ sessionId: 'chat-patch' });
    expect(row.visibility).toBe('space');
    expect(row.summary).toBe('Foreman lowered agent chats at once from 8 to 3');
    // Its own row, not a second `config.changed` one.
    expect(rows().filter((r) => r.action === 'config.changed')).toEqual([]);
  });

  it('refuses 65 at every door with a sentence, and lets a person set 64', async () => {
    const agent = await configPatch({ runtimes: { maxAgentChats: 65 } });
    expect(agent.isError).toBe(true);
    expect(String(agent.payload.message)).toContain('over the most DorkOS allows: 64');

    const over = write.applyGuardedConfigWrite({
      patch: { runtimes: { maxAgentChats: 65 } },
      authority: write.LOCAL_OPERATOR_AUTHORITY,
      source: 'dorkos config set',
      writer: { kind: 'unattributed' },
    });
    if (over.ok || over.kind !== 'refused') throw new Error('expected a refusal');
    expect(over.refusal).toMatchObject({ status: 400, code: 'MAX_AGENT_CHATS' });
    expect(stored()).toBe(8);

    const top = write.applyGuardedConfigWrite({
      patch: { runtimes: { maxAgentChats: 64 } },
      authority: write.LOCAL_OPERATOR_AUTHORITY,
      source: 'dorkos config set',
      writer: { kind: 'unattributed' },
    });
    expect(top.ok).toBe(true);
    expect(stored()).toBe(64);
  });

  it('refuses the action’s write once the setting moved from the before the card showed', () => {
    configManager.set('runtimes', { ...configManager.get('runtimes'), maxAgentChats: 2 });
    const result = write.applyMaxAgentChatsActionWrite(
      16,
      { allowedBy: 'ask', approvalId: 'appr-1', marked: false, expectedBefore: 8 },
      { kind: 'agent', agentName: 'Foreman' }
    );
    if (result.ok || result.kind !== 'refused') throw new Error('expected a refusal');
    expect(result.refusal).toMatchObject({ status: 409, code: 'MAX_AGENT_CHATS' });
    expect(stored()).toBe(2);
    expect(changeRows()).toEqual([]);
  });

  it('answers a person held back by the sign-in bar with that bar, not the agent sentence', () => {
    const signIn = {
      status: 401,
      code: 'operator_cookie_required',
      error: 'Sign in first',
      message: 'Sign in first',
      paths: ['runtimes.maxAgentChats'],
    };
    const result = write.applyGuardedConfigWrite({
      patch: { runtimes: { maxAgentChats: 12 } },
      authority: { refuseOperatorOnly: () => signIn },
      source: 'PATCH /api/config',
      writer: { kind: 'unattributed' },
    });
    if (result.ok || result.kind !== 'refused') throw new Error('expected a refusal');
    expect(result.refusal).toEqual(signIn);
    expect(stored()).toBe(8);
  });

  it('refuses a raise from an agent’s shell at the terminal, and lets it lower', () => {
    // Purpose: fails if an empty agent turn under the terminal's authority, which an agent's
    // shell sends (DOR-5752), is let raise it.
    const fromShell = (maxAgentChats: number) =>
      write.applyGuardedConfigWrite({
        patch: { runtimes: { maxAgentChats } },
        authority: write.LOCAL_OPERATOR_AUTHORITY,
        source: 'dorkos config set',
        writer: { kind: 'unattributed' },
        agentTurn: {},
      });
    const raise = fromShell(12);
    if (raise.ok || raise.kind !== 'refused') throw new Error('expected a refusal');
    expect(raise.refusal).toMatchObject({ status: 403, code: 'MAX_AGENT_CHATS' });
    expect(stored()).toBe(8);
    expect(fromShell(3).ok).toBe(true);
    expect(stored()).toBe(3);
  });

  it('lets the person raise it at the terminal, and the log says it was their own write', () => {
    const result = write.applyGuardedConfigWrite({
      patch: { runtimes: { maxAgentChats: 12 } },
      authority: write.LOCAL_OPERATOR_AUTHORITY,
      source: 'dorkos config set',
      writer: { kind: 'unattributed' },
    });
    expect(result.ok).toBe(true);
    expect(stored()).toBe(12);
    const [{ row, fields }] = changeRows();
    expect(fields.allowedBy).toMatchObject({ after: 'person' });
    expect(fields.markedTurn).toMatchObject({ after: false });
    expect(row.summary).toBe('Raised agent chats at once from 8 to 12');
  });
});
