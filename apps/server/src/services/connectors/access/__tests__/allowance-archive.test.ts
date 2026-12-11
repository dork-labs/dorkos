/**
 * An agent's allowance for Linear archives (DOR-5645, A2c), through the real destructive tool, its
 * real preflight, the real authorization service and the registry's cancel-window step: a covered
 * archive runs at once on an `allowance` approval bound to its authority, with no card and no
 * cancel window. A hard delete, a stranger's chain, a team the yes doesn't name and the hourly cap
 * keep the card. The harness is `allowance-harness.ts`.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { connectorUsageAttempts } from '@dorkos/db';
import { initPermissionGate } from '../../../core/capabilities/permission-enforcement.js';
import {
  ISSUE_ELSEWHERE,
  ISSUE_IN_TEAM,
  OWNER,
  REV,
  TRACKER,
  useAllowanceHarness,
} from './allowance-harness.js';

describe('an agent’s allowance for Linear archives (DOR-5645)', () => {
  const h = useAllowanceHarness();

  /** `n` first attempts of one revision by this agent, five minutes ago. */
  function seed(revisionId: string, n: number, batch = 'a') {
    const startedAt = new Date(Date.now() - 5 * 60_000).toISOString();
    for (let i = 0; i < n; i += 1) {
      h.db
        .insert(connectorUsageAttempts)
        .values({
          attemptId: `seed-${batch}-${revisionId}-${i}`,
          logicalOperationId: `seed-op-${batch}-${revisionId}-${i}`,
          attemptIndex: 1,
          surface: 'mcp',
          actorKind: 'runtime',
          actorId: 'binding-a',
          ownerKind: 'local_install',
          ownerId: OWNER.installationId,
          agentId: 'agent-wren',
          connectionId: TRACKER,
          providerInstanceId: h.providerId,
          providerType: 'fake',
          payer: 'operator_byo',
          operationRevisionId: revisionId,
          startedAt,
        })
        .run();
    }
  }

  it('runs a covered archive at once, on its own approval, with one Activity line', async () => {
    const chat = await h.markedChat();
    expect(await h.destroy(chat, REV.archive, { issue_id: ISSUE_IN_TEAM })).toEqual({
      outcome: 'ran',
      cards: 0,
    });
    expect(h.approvalsSeen).toEqual([
      { via: 'allowance', authorityBindingDigest: expect.any(String) },
    ]);
    expect(h.readsOf(REV.readIssue)).toBe(1);
    expect(h.lines).toEqual([
      expect.objectContaining({
        eventType: 'agent.allowance_write',
        summary: 'Wren is archiving a Linear issue without asking, as you allowed',
      }),
    ]);
  });

  // The allowance skips the answer and the wait, not the window's own rules: Careful keeps the card.
  it('cards a covered archive on Careful', async () => {
    initPermissionGate({
      readConfig: () => ({ preset: 'careful', defaults: { areas: {}, actions: {} } }),
      readAgentPermissions: async () => undefined,
    });
    const chat = await h.markedChat();
    expect((await h.destroy(chat, REV.archive, { issue_id: ISSUE_IN_TEAM })).cards).toBe(1);
    expect(h.wrote()).toEqual([]);
  });

  // Security ruling 4: never on a stranger's chain; and unknown until the origin is wired.
  it.each(['stranger', 'unknown'] as const)('cards an archive in a %s chain', async (origin) => {
    const chat = await h.markedChat(origin);
    expect((await h.destroy(chat, REV.archive, { issue_id: ISSUE_IN_TEAM })).cards).toBe(1);
    expect(h.wrote()).toEqual([]);
    expect(h.readsOf(REV.readIssue)).toBe(0);
  });

  it('cards an archive of an issue in a team the yes does not name', async () => {
    const chat = await h.markedChat();
    expect((await h.destroy(chat, REV.archive, { issue_id: ISSUE_ELSEWHERE })).cards).toBe(1);
    expect(h.wrote()).toEqual([]);
  });

  it('cards an archive by an agent with no yes', async () => {
    h.setLive(undefined);
    const chat = await h.markedChat();
    expect((await h.destroy(chat, REV.archive, { issue_id: ISSUE_IN_TEAM })).cards).toBe(1);
  });

  // Condition 3: a hard delete always asks, whatever the yes says.
  it('cards a hard delete, and spends no read on it', async () => {
    const chat = await h.markedChat();
    expect((await h.destroy(chat, REV.hardDelete, { issue_id: ISSUE_IN_TEAM })).cards).toBe(1);
    expect(h.wrote()).toEqual([]);
    expect(h.readsOf(REV.readIssue)).toBe(0);
  });

  it('cards an archive that names an array of issues', async () => {
    const chat = await h.markedChat();
    const bulk = { issue_id: [ISSUE_IN_TEAM, ISSUE_ELSEWHERE] };
    expect((await h.destroy(chat, REV.archive, bulk)).outcome).not.toBe('ran');
    expect(h.wrote()).toEqual([]);
  });

  // Ten archives an hour, counted apart from writes: thirty writes don't use them up.
  it('runs the 10th archive in the hour and cards the 11th, saying why', async () => {
    const chat = await h.markedChat();
    seed(REV.create, 30);
    seed(REV.hardDelete, 3);
    seed(REV.archive, 9);
    expect((await h.destroy(chat, REV.archive, { issue_id: ISSUE_IN_TEAM })).outcome).toBe('ran');
    seed(REV.archive, 1, 'b');
    expect((await h.destroy(chat, REV.archive, { issue_id: ISSUE_IN_TEAM })).cards).toBe(1);
    expect(h.lines).toContainEqual(
      expect.objectContaining({
        summary: 'Wren reached its limit of 10 Linear archives an hour, so it asks',
      })
    );
  });
});
