/**
 * The agent-shell read door with a Linear query in place of an exact action (DOR-5645): the door
 * runs it through the checked query capability with the chat's own principal, on the shell's
 * surface, and takes exactly one of the two shapes.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { initPermissionGate } from '../../../../core/capabilities/permission-enforcement.js';
import { readSourcesOf } from '../../../../core/turn-power/live-outsider-turns.js';
import {
  ISSUE_QUERY,
  LINEAR_A,
  REV,
  freshSession,
  grantRead,
  outcomeOf,
  shellRead,
  usageRows,
  useLinearQueryHarness,
} from './linear-query.fixtures.js';

describe('the shell read door, with a Linear query', () => {
  const h = useLinearQueryHarness();
  const linearQuery = { document: ISSUE_QUERY, variables: { id: 'DOR-1' } };

  it('runs the query for the chat, on the shell’s surface, and marks that chat', async () => {
    grantRead(h.db, LINEAR_A);
    const chat = freshSession();
    expect(await outcomeOf(shellRead(h, chat, { connectionId: LINEAR_A, linearQuery }))).toBe(
      'ran'
    );
    expect(h.commands).toHaveLength(1);
    expect(usageRows(h.db)[0]).toMatchObject({ surface: 'cli' });
    expect(h.audit.find((row) => row.action === 'connectors.linear_query')).toMatchObject({
      outcome: 'ok',
      source: { surface: 'flow-cli', sessionId: chat },
    });
    expect(readSourcesOf(chat)).toMatchObject([{ kind: 'connector', connectionId: LINEAR_A }]);
  });

  it('sends nothing while the owner has Read set to Blocked', async () => {
    grantRead(h.db, LINEAR_A);
    initPermissionGate({
      readConfig: () => ({
        preset: 'trusted',
        defaults: { areas: {}, actions: { 'app_every.read': 'blocked' } },
      }),
      readAgentPermissions: async () => undefined,
    });
    const call = shellRead(h, freshSession(), { connectionId: LINEAR_A, linearQuery });
    expect(await outcomeOf(call)).toContain('blocked for this agent');
    expect(h.commands).toHaveLength(0);
  });

  it.each([
    ['both shapes', { operationRevisionId: REV.readIssue, arguments: {}, linearQuery }],
    ['neither shape', {}],
    ['half an exact read', { operationRevisionId: REV.readIssue, linearQuery }],
  ])('refuses %s, sending nothing', async (_name, body) => {
    grantRead(h.db, LINEAR_A);
    const call = shellRead(h, freshSession(), { connectionId: LINEAR_A, ...body });
    expect(await outcomeOf(call)).toContain('or linearQuery: exactly one');
    expect(h.commands).toHaveLength(0);
  });
});
