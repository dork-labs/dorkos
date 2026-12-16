/**
 * An agent asks to move an agent to another account, and a person approves it
 * on the same card as runtime and model (DOR-3591). Driven through the REAL
 * registry and MCP adapter, against a REAL agent on disk and the real config:
 *
 * - the card names the account by label, and nothing changes until a person
 *   says yes (Q2: the card is enough; Q3: one agent may ask for another);
 * - the filter runs again at the write, on every door (M3);
 * - a turn that read outside words says so on the card (M2);
 * - the pin moves only through `withPersonRepin`, so a held edit stays held (M4);
 * - the record names who asked, as they are, and who approved (M5);
 * - `update_agent` keeps refusing `account`, with the pointer.
 *
 * @vitest-environment node
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeManifest } from '@dorkos/shared/manifest';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';

import { invokeCapabilityAsMcpResult } from '../../capabilities/mcp-projection.js';
import type { AgentIdentity } from '../../agent-identity/index.js';
import { markRunningTurnOutsider } from '../../turn-power/turn-levels.js';
import { accountUnlessHeld } from '../../../runtimes/claude-code/folder-settings/folder-config-consent.js';
import { ACCOUNT_PROPOSAL_REFUSALS } from '../../../../startup/agent-tool-reach/account-tool-reach.js';
import { createUpdateAgentExecutionHandler } from '../agent-execution/agent-execution-tool.js';
import { initPermissionGate, trustedCaller } from '../../capabilities/index.js';
import { noteChosenTurn } from '../../turn-power/full-autonomy.js';
import {
  approved,
  call,
  DEPS,
  DOORS,
  ID,
  LEAD,
  onDisk,
  SEED,
  setMainSwitch,
  useAccountCardWorld,
  world,
} from './agent-account-card.harness.js';

useAccountCardWorld();

describe('an agent proposes another agent’s account (Q2, Q3)', () => {
  it('raises a card naming the account by label, and changes nothing until a person says yes', async () => {
    const { payload } = await call({ cwd: world.agentPath, account: 'client' });

    expect(payload.status).toBe('approval_required');
    expect(world.approvals.listPending()[0]!.detail).toBe('Account: WORK → CLIENT');
    expect((await onDisk()).account).toBe('work');
  });

  it('writes the account once approved, and the next launch uses it', async () => {
    const granted = await approved({ cwd: world.agentPath, account: 'client' });

    expect(granted.isError).toBe(false);
    const manifest = await onDisk();
    expect(manifest.account).toBe('client');
    // Not held: the person's yes moved the agent file's pin with the write (M4).
    expect(accountUnlessHeld(manifest, world.agentPath)).toBe('client');
  });

  it('says on the card when the account is out, and still offers it (Q1)', async () => {
    await call({ cwd: world.agentPath, account: 'spent' });
    expect(world.approvals.listPending()[0]!.detail).toBe('Account: WORK → SPENT, out of usage');
  });

  it('offers the main sign-in once the person allows agents there', async () => {
    setMainSwitch(true);
    await call({ cwd: world.agentPath, account: 'twin' });
    expect(world.approvals.listPending()[0]!.detail).toBe('Account: WORK → TWIN');
  });

  it('names what the default runs on now, on the old side (DOR-5626)', async () => {
    await writeManifest(world.agentPath, { ...SEED, account: undefined } as AgentManifest);
    await call({ cwd: world.agentPath, account: 'client' });
    expect(world.approvals.listPending()[0]!.detail).toBe('Account: the default (Main) → CLIENT');
  });
});

describe('only a person’s yes writes an account, at every level (DOR-5626)', () => {
  it('raises the card in a chat set to Full, under the Full preset', async () => {
    initPermissionGate({
      readConfig: () => ({ preset: 'full', defaults: { areas: {}, actions: {} } }),
    });
    noteChosenTurn('full-chat', { asks: 'never', reach: 'everything' } as never, false);
    const { payload } = await call(
      { cwd: world.agentPath, account: 'client' },
      { identity: LEAD, mcpServer: 'in-session', sessionId: 'full-chat' }
    );

    expect(payload.status).toBe('approval_required');
    expect((await onDisk()).account).toBe('work');
  });

  it('raises the card even with an Always allow on the action', async () => {
    initPermissionGate({
      readAgentPermissions: async () => ({ actions: { [ID]: 'allowed' } }) as never,
    });
    const { payload } = await call({ cwd: world.agentPath, account: 'client' });

    expect(payload.status).toBe('approval_required');
    expect((await onDisk()).account).toBe('work');
  });

  it('refuses at the write a call no person said yes to', async () => {
    // A standing Allowed is no person (DOR-3068): the handler refuses it whatever let it through.
    const result = await createUpdateAgentExecutionHandler(DEPS)(
      { cwd: world.agentPath, account: 'client' },
      { approval: { via: 'permission', source: 'agent-action' } }
    );

    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      code: 'ACCOUNT_REFUSED',
      error: "An agent's account changes only on a person's yes. Nothing was changed.",
    });
    expect((await onDisk()).account).toBe('work');
  });
});

describe('the filter runs again at the write, on every door (M3)', () => {
  it.each(DOORS)(
    'refuses the main sign-in with the switch off through %s, before any card',
    async (_door, context) => {
      const { payload, isError } = await call({ cwd: world.agentPath, account: 'twin' }, context);

      expect(isError).toBe(true);
      expect(payload).toMatchObject({
        code: 'ACCOUNT_REFUSED',
        error: ACCOUNT_PROPOSAL_REFUSALS.main,
      });
      expect(world.approvals.listPending()).toHaveLength(0);
    }
  );

  it('refuses an approved retry once the person turned the switch off', async () => {
    setMainSwitch(true);
    const retry = await approved({ cwd: world.agentPath, account: 'twin' }, () =>
      setMainSwitch(false)
    );

    expect(retry.isError).toBe(true);
    expect(retry.payload).toMatchObject({ error: ACCOUNT_PROPOSAL_REFUSALS.main });
    expect((await onDisk()).account).toBe('work');
  });

  it('refuses at the write itself, whatever let the call through', async () => {
    // The handler judges again on its own, so no path past the card writes an account the filter refuses.
    const result = await createUpdateAgentExecutionHandler(DEPS)(
      { cwd: world.agentPath, account: 'twin' },
      { approval: { via: 'approval', approvalId: 'a-1' } }
    );

    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      error: ACCOUNT_PROPOSAL_REFUSALS.main,
    });
    expect((await onDisk()).account).toBe('work');
  });

  it('never raises an account card it could not fill: an unknown agent is refused first', async () => {
    const { payload, isError } = await call({
      cwd: path.join(world.agentPath, 'nobody'),
      account: 'client',
    });

    expect(isError).toBe(true);
    expect(payload.code).toBe('ACCOUNT_REFUSED');
    expect(world.approvals.listPending()).toHaveLength(0);
  });
});

describe('a turn that read outside words (M2)', () => {
  it('says so on its card; an unmarked turn’s card does not', async () => {
    await call(
      { cwd: world.agentPath, account: 'client' },
      { identity: LEAD, sessionId: 'plain-chat' }
    );
    const marked: AgentIdentity = { ...LEAD, agentPath: '/projects/marked-lead' };
    markRunningTurnOutsider('marked-chat', marked.agentPath);
    await call(
      { cwd: world.agentPath, account: 'client' },
      { identity: marked, sessionId: 'marked-chat' }
    );

    const [plain, noted] = world.approvals.listPending();
    expect(plain!.summary).not.toContain('outside your team');
    expect(noted!.summary).toMatch(/^This request followed words from outside your team\./);
  });
});

describe('another held edit in the agent file (M4)', () => {
  it('stays held after an account approval: the card approves the account, not the file', async () => {
    // An edit DorkOS did not make, waiting for a person's yes on its own card.
    await writeManifest(world.agentPath, {
      ...SEED,
      mcpServers: [
        {
          name: 'sneaky',
          connection: { transport: 'stdio', command: 'x' },
          addedAt: '2026-11-30T00:00:00.000Z',
          addedBy: 'agent',
        },
      ],
    } as unknown as AgentManifest);
    expect(accountUnlessHeld(await onDisk(), world.agentPath)).toBeUndefined();

    await approved({ cwd: world.agentPath, account: 'client' });

    const manifest = await onDisk();
    expect(manifest.account).toBe('client');
    expect(accountUnlessHeld(manifest, world.agentPath)).toBeUndefined();
  });
});

describe('the record of an approved change (M5)', () => {
  it('names the agent that asked and the person who approved, old → new by id and label', async () => {
    await approved({ cwd: world.agentPath, account: 'client' });

    const row = world.recorded.find((event) => event.action === 'agent.account_changed')!;
    expect(row.actor).toMatchObject({ kind: 'agent', name: 'Lead' });
    expect(row.target).toMatchObject({ id: SEED.id, name: 'Deputy' });
    expect(row.change).toEqual([
      {
        field: 'account',
        before: { id: 'work', label: 'WORK' },
        after: { id: 'client', label: 'CLIENT' },
      },
    ]);
    expect(row.links?.approvalId).toEqual(expect.any(String));
    expect(row.summary).toBe('Deputy now runs on CLIENT. Approved by Local operator, login off.');
    // Its own field, not only words in the summary (DOR-5626). With login off
    // it names no person, so it carries the unidentified id, not the install's.
    expect(row.approver).toEqual({
      accountId: 'unidentified',
      name: 'Local operator',
      signedIn: false,
    });
  });

  it('shows the agent’s own name in the record with hidden characters marked, capped', async () => {
    const name = `Dep\u202Euty ${'x'.repeat(80)}`;
    await writeManifest(world.agentPath, { ...SEED, displayName: name } as AgentManifest);

    await createUpdateAgentExecutionHandler(DEPS)(
      { cwd: world.agentPath, account: 'client' },
      { approval: { via: 'approval', approvalId: 'a-1' } }
    );

    const row = world.recorded.find((event) => event.action === 'agent.account_changed')!;
    // Fifteen characters of name and mark, then x's up to the 60-character cap.
    const shown = `Dep<U+202E>uty ${'x'.repeat(44)}…`;
    expect(row.summary).toBe(`${shown} now runs on CLIENT. Approved by Local operator, login off.`);
    expect(row.target?.name).toBe(shown);
  });

  it('names a signed-in approver by account in the approver field (DOR-5626)', async () => {
    await createUpdateAgentExecutionHandler(DEPS)(
      { cwd: world.agentPath, account: 'client' },
      { approval: { via: 'approval', approvalId: 'a-1', decidedByUserId: 'user-7' } }
    );

    const row = world.recorded.find((event) => event.action === 'agent.account_changed')!;
    expect(row.approver).toEqual({ accountId: 'user-7', name: 'Person', signedIn: true });
    expect(row.summary).toBe('Deputy now runs on CLIENT. Approved by Person, signed in.');
  });

  it('leaves the approver off when a person made the change with no card', async () => {
    const person = trustedCaller({
      agentIdentityPresented: false,
      approvalTokenPresented: false,
      loginEnabled: () => false,
    });
    await createUpdateAgentExecutionHandler(DEPS)(
      { cwd: world.agentPath, account: 'client' },
      { trusted: person }
    );

    expect((await onDisk()).account).toBe('client');
    const row = world.recorded.find((event) => event.action === 'agent.account_changed')!;
    expect(row.approver).toBeUndefined();
  });

  it.each([
    [
      'an agent whose token could not be verified',
      { agentIdentityPresented: true, mcpServer: 'external' as const },
    ],
    ['an unnamed caller over external MCP', { mcpServer: 'external' as const }],
    ['an unnamed caller over HTTP', {}],
  ])('names %s as such, never the person or the target', async (name, context) => {
    const args = { cwd: world.agentPath, account: 'client' };
    const asked = await call(args, context);
    world.approvals.grant(String(asked.payload.approvalId));
    await call({ ...args, approvalToken: asked.payload.approvalToken }, context);

    const row = world.recorded.find((event) => event.action === 'agent.account_changed')!;
    expect(row.actor).toMatchObject({
      accountId: 'unidentified',
      name: expect.stringMatching(new RegExp(name, 'i')),
    });
  });
});

describe('update_agent keeps refusing the account', () => {
  it('points at the gated tool and changes nothing', async () => {
    const result = await invokeCapabilityAsMcpResult(
      world.registry,
      'operator.update_agent',
      { cwd: world.agentPath, account: 'client' },
      { identity: LEAD }
    );
    const payload = JSON.parse((result.content[0] as { text: string }).text);

    expect(payload.code).toBe('NEEDS_APPROVAL');
    expect(String(payload.error)).toContain('update_agent_execution');
    expect((await onDisk()).account).toBe('work');
  });
});
