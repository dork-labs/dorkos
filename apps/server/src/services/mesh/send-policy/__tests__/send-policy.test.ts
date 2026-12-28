/**
 * An agent's send policy (spec `send-to-an-agent` §10.1, DOR-5314): the rule
 * that reads it (P22's policy half), and the owner's two doors over the real
 * store. The doors' cases need the `agent_send_policies` migration.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { auditEvents, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  DEFAULT_AGENT_SEND_POLICY,
  type AgentSendPolicy,
} from '@dorkos/shared/send-policy-schemas';
import { composeRegistry } from '../../../core/capabilities/index.js';
import { personBarPassed } from '../../../core/capabilities/context/owner-authority.js';
import { AuditLog } from '../../../record/audit/audit-log.js';
import { AccountIds } from '../../../record/audit/account-ids.js';
import { initAuditTrail, recordAudit, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import { sendPolicyAdmits, type DirectSender } from '../send-policy-store.js';
import { getSendPolicyCapability, setSendPolicyCapability } from '../send-policy-capabilities.js';

const OWL = '01J0000000000000000000000A';
const ROBIN = '01J0000000000000000000000B';
const OWNER: DirectSender = { kind: 'owner' };
const SCRIPT: DirectSender = { kind: 'program', keyId: 'key-1' };
const AGENT: DirectSender = { kind: 'agent', agentId: ROBIN };
const PEER: DirectSender = { kind: 'peer' };

describe('sendPolicyAdmits (P22, the policy half)', () => {
  it('admits only the owner and the owner’s programs by default', () => {
    const admitted = [OWNER, SCRIPT, AGENT, PEER].map((s) =>
      sendPolicyAdmits(DEFAULT_AGENT_SEND_POLICY, s)
    );
    expect(admitted).toEqual([true, true, false, false]);
  });

  it('admits a listed agent and peers once turned on, and only listed programs', () => {
    const policy: AgentSendPolicy = {
      programs: { mode: 'listed', ids: ['key-2'] },
      agents: { mode: 'listed', ids: [ROBIN] },
      outsidePeers: true,
    };
    const admitted = [OWNER, SCRIPT, AGENT, PEER].map((s) => sendPolicyAdmits(policy, s));
    expect(admitted).toEqual([true, false, true, true]);
    expect(sendPolicyAdmits(policy, { kind: 'agent', agentId: OWL })).toBe(false);
  });
});

describe('agent.get_send_policy and agent.set_send_policy', () => {
  const setUp = (db: Db = createTestDb()) =>
    composeRegistry(
      [{ name: 'agent', capabilities: [getSendPolicyCapability, setSendPolicyCapability] }],
      {
        logger: noopLogger,
        agentSendPolicyDeps: { db, agentExists: (id) => id === OWL, recordAudit },
      }
    );
  afterEach(() => resetAuditTrail());
  const person = { personBar: personBarPassed('person'), userId: 'owner-1' };
  const policy: AgentSendPolicy = {
    programs: { mode: 'all' },
    agents: { mode: 'listed', ids: [ROBIN] },
    outsidePeers: false,
  };

  it('reads the default, replaces it whole, and reads the new one back', async () => {
    const registry = setUp();
    expect(await registry.invoke('agent.get_send_policy', { agentId: OWL }, person)).toMatchObject({
      policy: DEFAULT_AGENT_SEND_POLICY,
      isDefault: true,
      updatedAt: null,
    });
    await registry.invoke('agent.set_send_policy', { agentId: OWL, policy }, person);
    expect(await registry.invoke('agent.get_send_policy', { agentId: OWL }, person)).toMatchObject({
      policy,
      isDefault: false,
    });
  });

  it('records the policy before and after on the audit trail', async () => {
    const db = createTestDb();
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    await setUp(db).invoke('agent.set_send_policy', { agentId: OWL, policy }, person);
    const row = db
      .select()
      .from(auditEvents)
      .all()
      .find((r) => r.action === 'agent.send_policy_changed');
    expect(row?.targetId).toBe(OWL);
    expect(JSON.parse(row?.change ?? '[]')).toEqual([
      { field: 'sendPolicy', before: DEFAULT_AGENT_SEND_POLICY, after: policy },
    ]);
  });

  it('refuses an agent nobody has, and writes nothing', async () => {
    const registry = setUp();
    await expect(
      registry.invoke('agent.set_send_policy', { agentId: ROBIN, policy }, person)
    ).rejects.toMatchObject({ payload: { code: 'SEND_POLICY_AGENT_NOT_FOUND' } });
  });

  it('refuses a program on both doors, and the set writes nothing', async () => {
    const registry = setUp();
    const program = { personBar: personBarPassed('program') };
    const refused = { payload: { code: 'SEND_POLICY_PERSON_ONLY' } };
    await expect(
      registry.invoke('agent.get_send_policy', { agentId: OWL }, program)
    ).rejects.toMatchObject(refused);
    await expect(
      registry.invoke('agent.set_send_policy', { agentId: OWL, policy }, program)
    ).rejects.toMatchObject(refused);
    expect(await registry.invoke('agent.get_send_policy', { agentId: OWL }, person)).toMatchObject({
      isDefault: true,
    });
  });

  it('refuses a call that carries no person proof at all', async () => {
    const registry = setUp();
    await expect(
      registry.invoke('agent.set_send_policy', { agentId: OWL, policy }, {})
    ).rejects.toThrow();
    expect(await registry.invoke('agent.get_send_policy', { agentId: OWL }, person)).toMatchObject({
      isDefault: true,
    });
  });
});
