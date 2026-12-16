/**
 * The agent-shell connector doors against the MCP path (DOR-5645, Security's conformance rows):
 * the same principal, the same allowance answer, the same card, the same marks and the same calls
 * reaching the app, through the real registry, the real write and read capabilities, their real
 * preflight and the real permission gate (`allowance-harness.ts`). Then every refusal Security
 * named: no hold, a turn that ended (before or during a read), not the shell door, a principal for
 * another chat, no principal, a destructive operation through the write door, and an account the
 * agent was never given.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { connectionOperationGrants, connections, connectorOperationRevisions } from '@dorkos/db';
import type { ConnectorExternalAccountRef } from '@dorkos/shared/connector-provider';
import { createServerPrincipal } from '../../principal/server-principal.js';
import { initAuditTrail, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import { currentAuditActor } from '../../../record/audit/audit-context.js';
import {
  MAIL,
  REV,
  TEAM,
  TRACKER,
  useAllowanceHarness,
} from '../../access/__tests__/allowance-harness.js';

const WRITE = 'connectors.shell_execute_write';
const READ = 'connectors.shell_execute_read';
const LIST = 'connectors.shell_list_granted_operations';

const create = (connectionId = TRACKER, operationRevisionId = REV.create) => ({
  connectionId,
  operationRevisionId,
  arguments: { team_id: TEAM, title: 'Water the garden' },
});

/** A connection and one write on it, granted to another agent only. */
const OTHERS = 'connection-bramble';
const REV_OTHERS = 'rev-bramble-create';

describe('the agent-shell doors, against the MCP path', () => {
  const h = useAllowanceHarness();

  function grantToAnotherAgent() {
    h.db
      .insert(connections)
      .values({
        id: OTHERS,
        providerInstanceId: h.providerId,
        externalAccountRef: `account-${OTHERS}` as ConnectorExternalAccountRef,
        toolkit: 'linear',
        label: 'Bramble',
        identityHint: 'bramble@example.com',
        status: 'active',
        lifecycleState: 'connected',
        enabled: true,
        grantReconciliationStatus: 'ready',
        createdAt: '2026-12-01T12:00:00.000Z',
        updatedAt: '2026-12-01T12:00:00.000Z',
      })
      .run();
    h.db
      .insert(connectorOperationRevisions)
      .values({
        id: REV_OTHERS,
        providerInstanceId: h.providerId,
        toolkit: 'linear',
        operationSlug: 'LINEAR_CREATE_LINEAR_ISSUE',
        toolkitVersion: '2026-12-01',
        schemaHash: `sha256:${REV_OTHERS}`,
        providerRevisionRef: `provider-${REV_OTHERS}`,
        capabilityClassification: 'write',
        retryPolicy: 'never' as const,
        inputSchemaJson: JSON.stringify({ type: 'object' }),
        discoveredAt: '2026-12-01T12:00:00.000Z',
      })
      .run();
    h.db
      .insert(connectionOperationGrants)
      .values({
        id: `grant-${REV_OTHERS}`,
        subjectType: 'agent' as const,
        subjectId: 'agent-bramble',
        agentId: 'agent-bramble',
        connectionId: OTHERS,
        operationRevisionId: REV_OTHERS,
        createdBy: 'operator',
        createdAt: '2026-12-01T12:00:00.000Z',
      })
      .run();
  }

  /** A marked chat with a live turn, as the shell's own chat is while `flow` runs. */
  async function liveChat(...args: Parameters<typeof h.markedChat>) {
    const chat = await h.markedChat(...args);
    h.setShellLive(chat, true);
    return chat;
  }

  it('runs an allowed write with no card, exactly as the MCP tool does', async () => {
    const viaMcp = await liveChat();
    const viaShell = await liveChat();
    expect(await h.write(viaMcp, REV.create, create().arguments)).toEqual({
      outcome: 'ran',
      cards: 0,
    });
    expect(await h.shell(WRITE, viaShell, create())).toEqual({ outcome: 'ran', cards: 0 });
    const writes = h.calls().filter((call) => call.capabilityId === 'connectors.execute_write');
    // The same real capability reached the app both times; only the usage surface differs.
    expect(writes.map((call) => call.surface)).toEqual(['mcp', 'cli']);
    // As the shell chat's own principal: the same claims its MCP tool would carry.
    expect(writes[1]!.principal?.claims).toEqual(h.principalFor(viaShell).claims);
  });

  it('runs a carded write once the person says yes, with the token the retry brings back', async () => {
    h.setLive(undefined);
    const chat = await liveChat();
    const asked = await h.shell(WRITE, chat, create());
    expect(asked.cards).toBe(1);
    h.grantCard(asked.approvalId!);
    const retried = await h.shell(WRITE, chat, create(), { approvalToken: asked.approvalToken });
    expect(retried.outcome).toBe('ran');
    expect(h.wrote()).toHaveLength(1);
  });

  it('cards a write the allowance does not cover, as the MCP tool does, and sends nothing', async () => {
    h.setLive(undefined);
    const viaMcp = await liveChat();
    const viaShell = await liveChat();
    expect((await h.write(viaMcp, REV.create, create().arguments)).cards).toBe(1);
    const shell = await h.shell(WRITE, viaShell, create());
    expect(shell.cards).toBe(2);
    expect(shell.outcome).not.toBe('ran');
    expect(h.wrote()).toEqual([]);
  });

  it('cards a write from a stranger’s chain, as the MCP tool does', async () => {
    const viaShell = await liveChat('stranger');
    expect((await h.shell(WRITE, viaShell, create())).cards).toBe(1);
    expect(h.wrote()).toEqual([]);
  });

  it('marks the turn with the connection’s own source on a read, as the MCP tool does', async () => {
    // An unmarked chat: after a read of the tracker, a write to the mail app is someone else's
    // turn's words reaching another app, so it cards; a write back to the tracker does not.
    const viaMcp = await liveChat('team', null);
    const viaShell = await liveChat('team', null);
    await h.read(viaMcp, REV.readIssue, { issue_id: 'issue-garden' });
    expect(
      (
        await h.shell(READ, viaShell, {
          connectionId: TRACKER,
          operationRevisionId: REV.readIssue,
          arguments: { issue_id: 'issue-garden' },
        })
      ).outcome
    ).toBe('ran');
    const mail = create(MAIL, REV.mailSend);
    expect((await h.write(viaMcp, REV.mailSend, mail.arguments, MAIL)).cards).toBe(1);
    expect((await h.shell(WRITE, viaShell, mail)).cards).toBe(2);
    expect((await h.shell(WRITE, viaShell, create())).outcome).toBe('ran');
  });

  it('lists an account’s operations through the door', async () => {
    const chat = await liveChat();
    expect((await h.shell(LIST, chat, { connectionId: TRACKER })).outcome).toBe('ran');
  });

  it('runs the whole call under the flow-cli audit surface: the door’s part and the real call’s', async () => {
    initAuditTrail({
      log: { record: (input: unknown) => input },
      accounts: {
        forAgentIdentity: () => ({ accountId: 'agent-wren', kind: 'agent', name: 'Wren' }),
        system: () => ({ accountId: 'system', kind: 'system', name: 'DorkOS' }),
      },
    } as never);
    const seen: (string | undefined)[] = [];
    try {
      const chat = await liveChat();
      // Inside the door, before the real call: what the gate's and the card's rows are written as.
      h.setShellPrincipal((id) => {
        seen.push(currentAuditActor()?.surface);
        return h.principalFor(id);
      });
      // Inside the real call, at the app.
      h.setDuringCall(() => seen.push(currentAuditActor()?.surface));
      expect((await h.shell(WRITE, chat, create())).outcome).toBe('ran');
    } finally {
      resetAuditTrail();
    }
    expect(seen).toEqual(['flow-cli', 'flow-cli']);
  });

  // Security's S7 row: the agent's own mode decides Claude's card, so the door repeats none; what
  // DorkOS itself would ask about still asks through the door, in any mode.
  it('still asks in a no-ask mode where DorkOS would ask, and runs where the MCP tool runs', async () => {
    const full = { mode: 'bypassPermissions' };
    const strangers = await liveChat('stranger', undefined, full);
    expect(await h.shell(WRITE, strangers, create())).toMatchObject({ cards: 1 });
    expect(h.wrote()).toEqual([]);
    const viaMcp = await liveChat('team', null, full);
    const viaShell = await liveChat('team', null, full);
    expect((await h.write(viaMcp, REV.create, create().arguments)).outcome).toBe('ran');
    expect((await h.shell(WRITE, viaShell, create())).outcome).toBe('ran');
  });

  describe('refuses', () => {
    it('a token that holds no chat', async () => {
      const chat = await liveChat();
      expect((await h.shell(WRITE, chat, create(), { noHold: true })).outcome).toBe(
        'CHAT_TOKEN_REQUIRED'
      );
      expect(h.wrote()).toEqual([]);
    });

    it('a call after the chat’s turn ended, with call_ended', async () => {
      const chat = await liveChat();
      h.setShellLive(chat, false);
      expect((await h.shell(WRITE, chat, create())).outcome).toBe('CALL_ENDED');
      expect(h.wrote()).toEqual([]);
    });

    it('a read that finishes after the turn ended, returning nothing', async () => {
      const chat = await liveChat();
      // The turn ends while the read is at the app.
      h.setDuringCall(() => h.setShellLive(chat, false));
      const read = {
        connectionId: TRACKER,
        operationRevisionId: REV.readIssue,
        arguments: { issue_id: 'issue-garden' },
      };
      expect((await h.shell(READ, chat, read)).outcome).toBe('CALL_ENDED');
      expect(h.readsOf(REV.readIssue)).toBe(1);
    });

    it('a write whose turn ended while its principal resolved, sending nothing', async () => {
      const chat = await liveChat();
      h.setShellPrincipal((id) => {
        h.setShellLive(id, false);
        return h.principalFor(id);
      });
      expect((await h.shell(WRITE, chat, create())).outcome).toBe('CALL_ENDED');
      expect(h.wrote()).toEqual([]);
    });

    it('an ended turn with no principal left, with call_ended', async () => {
      const chat = await liveChat();
      h.setShellPrincipal((id) => {
        h.setShellLive(id, false);
        return undefined;
      });
      expect((await h.shell(WRITE, chat, create())).outcome).toBe('CALL_ENDED');
    });

    it('a principal for the same chat but another agent', async () => {
      const chat = await liveChat();
      h.setShellPrincipal((id) =>
        createServerPrincipal({
          ...(h.principalFor(id).claims as Extract<
            ReturnType<typeof h.principalFor>['claims'],
            { kind: 'runtime' }
          >),
          agentId: 'agent-bramble',
          agentPath: '/agents/bramble',
        })
      );
      expect((await h.shell(WRITE, chat, create())).outcome).toBe('CHAT_TOKEN_REQUIRED');
      expect(h.wrote()).toEqual([]);
    });

    it('a request that is not the shell door (a browser, a cookie, the network)', async () => {
      const chat = await liveChat();
      expect((await h.shell(WRITE, chat, create(), { door: false })).outcome).toBe(
        'CHAT_TOKEN_REQUIRED'
      );
      expect(h.wrote()).toEqual([]);
    });

    it('a principal that names another chat', async () => {
      const chat = await liveChat();
      h.setShellPrincipal(() => h.principalFor('another-chat'));
      expect((await h.shell(WRITE, chat, create())).outcome).toBe('CHAT_TOKEN_REQUIRED');
      expect(h.wrote()).toEqual([]);
    });

    it('a live turn with no connected apps open', async () => {
      const chat = await liveChat();
      h.setShellPrincipal(() => undefined);
      expect((await h.shell(WRITE, chat, create())).outcome).toBe('CHAT_TOKEN_REQUIRED');
    });

    it('a destructive operation through the write door', async () => {
      const chat = await liveChat();
      const archive = {
        connectionId: TRACKER,
        operationRevisionId: REV.archive,
        arguments: { issue_id: 'issue-garden' },
      };
      const refused = await h.shell(WRITE, chat, archive);
      expect(refused).toEqual({ outcome: 'CONNECTOR_CAPABILITY_MISMATCH', cards: 0 });
      expect(h.wrote()).toEqual([]);
    });

    it('an account granted to another agent, not this one', async () => {
      const chat = await liveChat();
      grantToAnotherAgent();
      const refused = await h.shell(WRITE, chat, create(OTHERS, REV_OTHERS));
      expect(refused).toEqual({ outcome: 'CONNECTOR_GRANT_REQUIRED', cards: 0 });
      expect(h.wrote()).toEqual([]);
    });
  });
});
