/**
 * DOR-4832: a Never ask schedule runs the exact connector reads a person approved for it, with
 * nobody there, and nothing else. The cases are Security's (Dec 16).
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, onTestFinished } from 'vitest';
import { auditEvents } from '@dorkos/db';
import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { isSpecificPermissionRule } from '@dorkos/shared/permission-rules';
import type { PermissionModeId } from '@dorkos/shared/schemas';
import { setSpaceTurns, spaceTurns } from '@dorkos/shared/space-turn-port';
import { heldTestTurn } from '../../../../../__tests__/setup/turn-rules-wiring.js';
import { markAfterDorkosTool } from '../../../../core/capabilities/dorkos-tool-reads.js';
import { computerSpaceTurns } from '../../../../core/runtime-seam/computer-space-turns.js';
import { inSessionToolName } from '../../../../core/tool-names/tool-names.js';
import { setUpScopedAuditTrail } from '../../../../record/audit/__tests__/tool-use-harness.js';
import { assignTurnBounds } from '../../turn-bounds.js';
import { isApprovedConnectorReadRule } from '../approved-connector-reads.js';
import { createNeverAskHook, turnOutsideChecks, type NeverAskSession } from '../never-ask-hook.js';

const SDK = { name: 'dorkos', source: 'sdk' };
const noopLog = { debug: () => {}, info: () => {} };
const AGENT = '/agents/ana';
const IDENTITY = async () => ({ identity: { agentPath: AGENT } });
const READ = inSessionToolName('connectors_execute_read');
const CONNECTION = '01CONNECTIONAAAAAAAAAAAAAA';
const OPERATION = '01OPERATIONAAAAAAAAAAAAAAA';
const RULE = `mcp__dorkos__connectors_execute_read(${CONNECTION}:${OPERATION})`;
const X = { connectionId: CONNECTION, operationRevisionId: OPERATION, arguments: {} };

/** One scheduled run at Never ask, carrying `rules` the way a send does. */
function run(rules: string[] = [RULE], extra: Partial<NeverAskSession> = {}) {
  const sessionId = randomUUID();
  const session: NeverAskSession & { sdkSessionId: string } = {
    permissionMode: 'dontAsk' as PermissionModeId,
    sdkSessionId: sessionId,
    ...extra,
  };
  /** A send on this session's warm process, carrying `next` as its rules. */
  const send = (next: string[]) =>
    assignTurnBounds(
      session as Parameters<typeof assignTurnBounds>[0],
      next.length ? { taskApprovedAllow: next } : {}
    );
  send(rules);
  Object.assign(session, extra);
  heldTestTurn(session, sessionId);
  const hook = createNeverAskHook(
    session,
    IDENTITY,
    noopLog,
    ...turnOutsideChecks(session, sessionId),
    { sessionId, turn: { cwd: AGENT } }
  );
  const call = (toolName: string, input: Record<string, unknown> = X, mcpServer = SDK) =>
    hook(
      {
        hook_event_name: 'PreToolUse',
        session_id: sessionId,
        transcript_path: '/tmp/t.jsonl',
        cwd: AGENT,
        tool_name: toolName,
        tool_input: input,
        tool_use_id: 'use-1',
        mcp_server: mcpServer,
      } as HookInput,
      'use-1',
      { signal: new AbortController().signal }
    );
  const markByRead = () =>
    markAfterDorkosTool('ui.read_page', { sessionId, identity: { agentPath: AGENT } });
  return { call, markByRead, send, sessionId };
}

const ALLOWED = { hookSpecificOutput: { permissionDecision: 'allow' } };

describe('a schedule’s approved connector read at Never ask', () => {
  it('lists its grants, then runs the approved read three times, one audit row each', async () => {
    const db = setUpScopedAuditTrail();
    const { call, sessionId } = run();
    expect(await call(inSessionToolName('connectors_list_granted_connections'), {})).toMatchObject(
      ALLOWED
    );
    for (let i = 0; i < 3; i++) expect(await call(READ)).toMatchObject(ALLOWED);
    const rows = db.select().from(auditEvents).all();
    const allowed = rows.filter((row) => row.action === 'runtime.approved_read_allowed');
    expect(allowed).toEqual(
      Array.from({ length: 3 }, () =>
        expect.objectContaining({ reason: expect.stringContaining(RULE) })
      )
    );
    expect(JSON.parse(allowed[0]!.source)).toMatchObject({ sessionId });
    expect(allowed[0]!.reason).toContain('tool call use-1');
  });

  it('refuses it when the audit database will not take the row', async () => {
    const db = setUpScopedAuditTrail();
    db.$client.exec('DROP TABLE audit_events');
    expect(await run().call(READ)).toEqual({});
  });

  it('refuses it when its row was sent home and nobody said it was written', async () => {
    setUpScopedAuditTrail();
    const here = spaceTurns();
    const sent: unknown[] = [];
    const { recordApprovedRead: _own, ...toolCalls } = here.toolCalls;
    const send = (event: unknown) => sent.push(event) > 0;
    onTestFinished(() => setSpaceTurns(here));
    const answers = { ...here, toolCalls: { ...toolCalls, record: send, recordTurnEvent: send } };
    setSpaceTurns(computerSpaceTurns(answers, () => undefined));
    expect(await run().call(READ)).toEqual({});
    // Asked its own question: "sent" is never taken for "written".
    expect(sent).toEqual([]);
  });

  it('refuses it when nothing records it', async () => {
    setUpScopedAuditTrail();
    const here = spaceTurns();
    onTestFinished(() => setSpaceTurns(here));
    setSpaceTurns(null);
    const { toolCalls } = spaceTurns();
    // Everything but the record as this server fills it, so only the record can refuse.
    setSpaceTurns({
      ...here,
      toolCalls: { ...here.toolCalls, ...toolCalls, actorOf: here.toolCalls.actorOf },
    });
    expect(await run().call(READ)).toEqual({});
  });

  it('drops a run’s rules on the warm process’s next send', async () => {
    setUpScopedAuditTrail();
    const { call, send } = run();
    expect(await call(READ)).toMatchObject(ALLOWED);
    send([]);
    expect(await call(READ)).toEqual({});
  });

  it('runs it by its dotted name too', async () => {
    setUpScopedAuditTrail();
    expect(await run().call(inSessionToolName('connectors.execute_read'))).toMatchObject(ALLOWED);
  });

  it('runs it in a turn marked only by what it read', async () => {
    setUpScopedAuditTrail();
    const { call, markByRead } = run();
    markByRead();
    expect(await call(READ)).toMatchObject(ALLOWED);
  });

  it('refuses it in a turn held for an outsider, or held to any ceiling', async () => {
    setUpScopedAuditTrail();
    const ceilings: TurnPermissionCeiling[] = [
      'runtime-default',
      { asks: 'when-risky', reach: 'edit' } as TurnPermissionCeiling,
      { asks: 'never', reach: 'everything', outsider: true } as unknown as TurnPermissionCeiling,
    ];
    for (const ceiling of ceilings) {
      expect(await run([RULE], { turnPermissionCeiling: ceiling }).call(READ)).toEqual({});
      expect(await run([RULE], { backgroundPermissionCeiling: ceiling }).call(READ)).toEqual({});
    }
  });

  it('refuses another operation, another account, a write and a delete', async () => {
    setUpScopedAuditTrail();
    const { call } = run();
    expect(await call(READ, { ...X, operationRevisionId: '01OTHEROPERATIONAAAAAAAAAA' })).toEqual(
      {}
    );
    expect(await call(READ, { ...X, connectionId: '01OTHERCONNECTIONAAAAAAAAA' })).toEqual({});
    expect(await call(READ, { connectionId: CONNECTION })).toEqual({});
    for (const tool of ['connectors_execute_write', 'connectors_execute_destructive']) {
      expect(await call(inSessionToolName(tool))).toEqual({});
    }
  });

  it('refuses a server that only calls itself dorkos', async () => {
    setUpScopedAuditTrail();
    expect(await run().call(READ, X, { name: 'dorkos', source: 'project' })).toEqual({});
  });

  it('honours no bare, wildcard or loose rule', async () => {
    setUpScopedAuditTrail();
    const loose = [
      'mcp__dorkos__connectors_execute_read',
      'mcp__dorkos__connectors_execute_read(*)',
      `mcp__dorkos__connectors_execute_read(${CONNECTION}:*)`,
      `mcp__dorkos__connectors_execute_read(*:${OPERATION})`,
      `mcp__dorkos__connectors_execute_read(${CONNECTION})`,
      `mcp__dorkos__connectors_execute_write(${CONNECTION}:${OPERATION})`,
      'mcp__dorkos__*',
    ];
    for (const rule of loose) {
      expect(isApprovedConnectorReadRule(rule)).toBe(false);
      expect(await run([rule]).call(READ)).toEqual({});
    }
  });

  it('refuses a run that carries no approved rule: another task’s rule never rides', async () => {
    setUpScopedAuditTrail();
    expect(await run([]).call(READ)).toEqual({});
    expect(await run(['Bash(git status)']).call(READ)).toEqual({});
  });

  it('refuses it in every other mode, where the gate decides as before', async () => {
    setUpScopedAuditTrail();
    for (const permissionMode of ['default', 'acceptEdits'] as PermissionModeId[]) {
      expect(await run([RULE], { permissionMode }).call(READ)).toEqual({});
    }
  });

  it('refuses it when its audit row cannot be written', async () => {
    expect(await run().call(READ)).toEqual({});
  });

  it('is a rule a person can approve on the schedule’s card', () => {
    expect(isSpecificPermissionRule(RULE)).toBe(true);
    expect(isApprovedConnectorReadRule(RULE)).toBe(true);
  });
});
