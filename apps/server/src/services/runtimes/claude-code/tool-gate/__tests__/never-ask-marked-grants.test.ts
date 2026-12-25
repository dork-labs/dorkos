/**
 * DOR-4832: why a Never ask schedule's own-grant read was refused. Its run read a page
 * first, which marks the turn (`dorkos-tool-reads.ts`), and a marked turn lists no grants
 * (DOR-3205). The refusal stays; what changes is that the run is told the mark is why, where
 * Claude Code's own text only names the mode.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import type { PermissionModeId } from '@dorkos/shared/schemas';
import { heldTestSession } from '../../../../../__tests__/setup/turn-rules-wiring.js';
import { markAfterDorkosTool } from '../../../../core/capabilities/dorkos-tool-reads.js';
import { inSessionToolName } from '../../../../core/tool-names/tool-names.js';
import { createNeverAskHook, turnOutsideChecks } from '../never-ask-hook.js';

const SDK = { name: 'dorkos', source: 'sdk' };
const noopLog = { debug: () => {}, info: () => {} };
const AGENT = '/agents/ana';
const IDENTITY = async () => ({ identity: { agentPath: AGENT } });
const LIST_GRANTS = inSessionToolName('connectors_list_granted_connections');

/** One scheduled run's Never ask turn, with the launch's real outside-words checks. */
function run(permissionMode: PermissionModeId = 'dontAsk') {
  const sessionId = randomUUID();
  const session = heldTestSession(sessionId, { permissionMode, sdkSessionId: sessionId });
  const [isMarked, readOutsideWords] = turnOutsideChecks(session, sessionId);
  const hook = createNeverAskHook(session, IDENTITY, noopLog, isMarked, readOutsideWords);
  const call = (toolName: string, mcpServer = SDK) =>
    hook(
      {
        hook_event_name: 'PreToolUse',
        session_id: sessionId,
        transcript_path: '/tmp/t.jsonl',
        cwd: AGENT,
        tool_name: toolName,
        tool_input: {},
        tool_use_id: 'use-1',
        mcp_server: mcpServer,
      } as HookInput,
      'use-1',
      { signal: new AbortController().signal }
    );
  const readCanvas = () =>
    markAfterDorkosTool('ui.read_page', { sessionId, identity: { agentPath: AGENT } });
  return { call, readCanvas };
}

describe('a Never ask schedule listing its own grants', () => {
  it('lists them when it asks first', async () => {
    const { call } = run();
    expect(await call(LIST_GRANTS)).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'allow' },
    });
  });

  it('is refused after a page read, and told the read is why', async () => {
    const { call, readCanvas } = run();
    readCanvas();
    expect(await call(LIST_GRANTS)).toMatchObject({
      hookSpecificOutput: {
        permissionDecision: 'deny',
        permissionDecisionReason: expect.stringContaining('words from outside the team'),
      },
    });
  });

  it('says nothing to a server that only calls itself dorkos, marked or not', async () => {
    const { call, readCanvas } = run();
    readCanvas();
    expect(await call(LIST_GRANTS, { name: 'dorkos', source: 'project' })).toEqual({});
  });

  it('says nothing in any other mode, so the gate there decides as before', async () => {
    for (const mode of ['default', 'acceptEdits'] as PermissionModeId[]) {
      const { call, readCanvas } = run(mode);
      readCanvas();
      expect(await call(LIST_GRANTS)).toEqual({});
    }
  });
});
