/**
 * Claude Code's own card for `connectors.execute_write` (DOR-5645, A2b, case 11): skipped only when
 * the DorkOS gate's own allowance rule allows this exact call, on the tool's own preflight.
 * A call the allowance doesn't cover still reaches the card, and the execute tools never join a
 * safe list.
 *
 * A scheduled run's session stands in for "reaches the card": with nobody there to answer, a call
 * that reaches the card is refused for want of a person, so the two outcomes are plain to tell.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import type { PermissionMode } from '@dorkos/shared/schemas';
import { CONNECTOR_RUNTIME_EXECUTION_CAPABILITY_IDS } from '../../../../connectors/runtime-capability-scope.js';
import { createCapabilityAuthorityBinding } from '../../../../connectors/principal/capability-authority-binding.js';
import { createServerPrincipal } from '../../../../connectors/principal/server-principal.js';
import type { CapabilityPreflightResult } from '../../../../core/capabilities/index.js';
import {
  resetAllowanceLines,
  setAllowanceChainOrigin,
  type AgentAllowanceWrite,
} from '../../../../core/prompts/agent-allowance.js';
import { allowanceCardCheck, setShouldAskActivity } from '../../../../core/prompts/should-ask.js';
import { principalTurnOf } from '../../../../connectors/principal/server-principal.js';
import { setAllowanceCardCheck } from '../../../allowance-card.js';
import { inSessionToolName } from '../../../../core/tool-names/tool-names.js';
import { createCanUseTool } from '../../messaging/interactive-handlers.js';
import type { InteractiveSession, PendingInteraction } from '../../messaging/interaction-wait.js';
import { allowanceSkipsClaudeCard } from '../allowance-skips-card.js';
import { DORKOS_AGENT_TOOLS } from '../auto-allow.js';
import { createHeldTurnHook } from '../held-turn-hook.js';
import { recordTurnLevels } from '../../../../core/turn-power/turn-levels.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtime-constants.js';

const SDK = { name: 'dorkos', source: 'sdk' };
const noopLog = { debug: () => {}, info: () => {} };
const IDENTITY = async () => ({ identity: { agentPath: '/agents/wren', displayName: 'Wren' } });
const WRITE = inSessionToolName('connectors_execute_write');
const CREATE = {
  connectionId: 'connection-tracker',
  operationRevisionId: 'rev-create',
  arguments: {},
};
const QUERY = {
  connectionId: 'connection-tracker',
  operationRevisionId: 'rev-query',
  arguments: {},
};
const ARCHIVE = {
  connectionId: 'connection-tracker',
  operationRevisionId: 'rev-archive',
  arguments: {},
};
const DESTROY = inSessionToolName('connectors_execute_destructive');

const PRINCIPAL = createServerPrincipal({
  kind: 'runtime',
  owner: { kind: 'local_install', installationId: 'install-a' },
  bindingId: 'binding-a',
  runtime: 'claude-code',
  canonicalSessionId: 'chat-a',
  agentId: 'agent-wren',
  agentPath: '/agents/wren',
  canonicalCwd: '/agents/wren',
});

/** What the write tool's preflight reads: case 1's create, or case 6's raw query. */
function preflightFor(input: unknown): CapabilityPreflightResult {
  const revision = (input as { operationRevisionId: string }).operationRevisionId;
  const slugs: Record<string, string> = {
    'rev-create': 'LINEAR_CREATE_LINEAR_ISSUE',
    'rev-archive': 'LINEAR_ARCHIVE_ISSUE',
  };
  const allowance: AgentAllowanceWrite = {
    toolkit: 'linear',
    slug: slugs[revision] ?? 'LINEAR_RUN_QUERY_OR_MUTATION',
    classification: revision === 'rev-archive' ? 'destructive' : 'write',
    allowedTeams: ['team-aurora'],
    touchedTeams: ['team-aurora'],
    writesLastHour: 0,
  };
  return {
    authorityBinding: createCapabilityAuthorityBinding({
      digest: `digest-${revision}`,
      ownerKind: 'local_install',
      ownerId: 'install-a',
      agentId: 'agent-wren',
      sessionId: 'chat-a',
      connectionId: 'connection-tracker',
      operationRevisionId: revision,
    }),
    allowance,
  } as CapabilityPreflightResult;
}

/** A scheduled run in this chat's connector turn: nobody is there to answer a card. */
function session(permissionMode: PermissionMode = 'default') {
  return {
    permissionMode,
    unattended: true,
    pendingInteractions: new Map<string, PendingInteraction>(),
    eventQueue: [] as StreamEvent[],
    eventQueueNotify: vi.fn(),
    connectorTurn: { resolvePrincipal: async () => PRINCIPAL },
  } satisfies InteractiveSession & { permissionMode: PermissionMode; connectorTurn: unknown };
}

function call(toolName: string, input: Record<string, unknown>, mode?: PermissionMode) {
  return createCanUseTool(
    session(mode),
    noopLog,
    undefined,
    IDENTITY
  )(toolName, input, {
    signal: new AbortController().signal,
    toolUseID: `use-${toolName}`,
    mcpServer: SDK,
  });
}

// The chat ran a clean turn this process recorded, as a real Claude Code chat has: the allowance
// counts a turn as unmarked only then (`core/turn-power/marks-from.ts`).
beforeAll(async () => {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'default'
  );
  for await (const _event of runtime.sendMessage('chat-a', 'hi')) {
    // drain
  }
});

beforeEach(() => {
  resetAllowanceLines();
  setAllowanceChainOrigin(() => 'team');
  // The space side's answer, as boot wires it, over a stand-in for the tool's own preflight.
  setAllowanceCardCheck(
    allowanceCardCheck(async (_principal, _tool, input) => preflightFor(input), principalTurnOf)
  );
});
afterEach(() => {
  setAllowanceChainOrigin(() => 'unknown');
  setAllowanceCardCheck(undefined);
});

describe('Claude Code’s card for an allowed Linear write (DOR-5645)', () => {
  it('allows case 1’s create with no card', async () => {
    expect(await call(WRITE, CREATE)).toEqual({ behavior: 'allow', updatedInput: CREATE });
  });

  it('still sends case 6’s raw query to the card', async () => {
    expect(await call(WRITE, QUERY)).toMatchObject({ behavior: 'deny' });
  });

  it('decides by the same rule: a stranger’s chain reaches the card', async () => {
    setAllowanceChainOrigin(() => 'stranger');
    expect(await call(WRITE, CREATE)).toMatchObject({ behavior: 'deny' });
  });

  // A mode that allows the call anyway asks nothing: no reads, and no line crediting a yes.
  it('does not ask the allowance where no card would show', async () => {
    const asked = vi.fn(async () => true);
    setAllowanceCardCheck(asked);
    expect(await call(WRITE, CREATE, 'bypassPermissions')).toMatchObject({ behavior: 'allow' });
    expect(asked).not.toHaveBeenCalled();
  });

  // Never ask calls no `canUseTool`, so the hook that asks about a kept rule answers there.
  it('lets an allowed write run at Never ask beside a kept rule, and asks about any other', async () => {
    const hook = createHeldTurnHook(
      session('dontAsk'),
      IDENTITY,
      noopLog,
      { cwd: '/agents/wren', roots: ['/agents/wren'] },
      { mustAsk: async () => true }
    );
    const decide = (tool_input: unknown) =>
      hook(
        { hook_event_name: 'PreToolUse', tool_name: WRITE, tool_input, mcp_server: SDK } as never,
        'use-1',
        { signal: new AbortController().signal }
      );
    expect(await decide(CREATE)).toEqual({});
    expect(await decide(QUERY)).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'ask' },
    });
  });

  it('never skips the card in Plan', async () => {
    expect(await call(WRITE, CREATE, 'plan')).toMatchObject({ behavior: 'deny' });
  });

  it.each([
    ['the dotted name', inSessionToolName('connectors.execute_write'), CREATE, true],
    ['the read tool', inSessionToolName('connectors_execute_read'), CREATE, false],
    ['an archive', DESTROY, ARCHIVE, true],
    [
      'an archive by the dotted name',
      inSessionToolName('connectors.execute_destructive'),
      ARCHIVE,
      true,
    ],
    ['a write sent to the destructive tool', DESTROY, CREATE, false],
    ['an archive sent to the write tool', WRITE, ARCHIVE, false],
  ])('answers for %s', async (_label, toolName, input, expected) => {
    expect(await allowanceSkipsClaudeCard(session(), toolName, input, IDENTITY)).toBe(expected);
  });

  // An archive's own cancel-window step decides it again and writes its line, so this gate's
  // answer for an archive writes none. A write's answer writes the one line.
  it('writes no Activity line for an archive, and one for a write', async () => {
    const lines: unknown[] = [];
    setShouldAskActivity({ emit: async (event) => void lines.push(event) });
    try {
      expect(await allowanceSkipsClaudeCard(session(), DESTROY, ARCHIVE, IDENTITY)).toBe(true);
      expect(lines).toEqual([]);
      expect(await allowanceSkipsClaudeCard(session(), WRITE, CREATE, IDENTITY)).toBe(true);
      expect(lines).toHaveLength(1);
    } finally {
      setShouldAskActivity(undefined);
    }
  });

  it('keeps the card with no connector turn, no preflight, or a refusal', async () => {
    const { connectorTurn: _none, ...bare } = session();
    expect(await allowanceSkipsClaudeCard(bare, WRITE, CREATE, IDENTITY)).toBe(false);
    setAllowanceCardCheck(async () => {
      throw new Error('That account isn’t one this agent can use.');
    });
    expect(await allowanceSkipsClaudeCard(session(), WRITE, CREATE, IDENTITY)).toBe(false);
    setAllowanceCardCheck(undefined);
    expect(await allowanceSkipsClaudeCard(session(), WRITE, CREATE, IDENTITY)).toBe(false);
  });

  // A saved connected-app row decides reads as well, and Plan still shows its card.
  it('leaves every execute tool to DorkOS while a saved row decides the call', async () => {
    const decides = vi.fn(async () => true);
    setAllowanceCardCheck(
      allowanceCardCheck(async (_p, _tool, input) => preflightFor(input), principalTurnOf, decides)
    );
    const read = inSessionToolName('connectors_execute_read');
    for (const tool of [read, WRITE, DESTROY]) {
      expect(await call(tool, QUERY)).toEqual({ behavior: 'allow', updatedInput: QUERY });
    }
    expect(decides).toHaveBeenCalledTimes(3);
    expect(await call(read, QUERY, 'plan')).toMatchObject({ behavior: 'deny' });
    expect(decides).toHaveBeenCalledTimes(3);
  });

  // The census: the allowance is a per-call answer; no execute tool is on a safe list.
  it('keeps every execute tool off the safe lists', () => {
    for (const id of CONNECTOR_RUNTIME_EXECUTION_CAPABILITY_IDS) {
      expect(DORKOS_AGENT_TOOLS.has(inSessionToolName(id))).toBe(false);
      expect(DORKOS_AGENT_TOOLS.has(inSessionToolName(id.replace('.', '_')))).toBe(false);
    }
  });
});
