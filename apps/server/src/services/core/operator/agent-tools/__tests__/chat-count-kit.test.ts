/**
 * `get_session_count` as a computer-side kit read (spec
 * `computer-side-starts-alone` §5.9, C15): the home resolves the folder, the
 * count goes through the kit runner, and an external `/mcp` call stays
 * home-only.
 */
import { describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { KIT_READ_IDS } from '@dorkos/shared/computer-kit';
import type { AgentToolDeps } from '../../../agent-tool-kit/agent-tool-kit.js';
import { composeRegistry } from '../../../capabilities/registry.js';
import { createInProcessKitRunner } from '../../../capability-kit/capability-kit.js';
import { createCoreToolReach } from '../../../../../startup/agent-tool-reach/core-tool-reach.js';
import { chatCountKitTool } from '../../../../session/running-chats/chat-count-kit-tool.js';
import { coreAgentToolsDomain } from '../core-agent-capabilities.js';

const FOLDER = '/made-up/work/pim';

function setup() {
  const computerList = vi.fn(async () => [{ runtime: 'codex', count: 3, complete: true }]);
  const homeList = vi.fn(async () => [{ runtime: 'home', count: 99, complete: true }]);
  const runner = createInProcessKitRunner([chatCountKitTool], {
    logger: noopLogger,
    chatCountDeps: { listSessions: computerList },
  });
  const call = vi.spyOn(runner, 'call');
  const operatorDeps = {
    transcriptReader: { listSessions: homeList },
    defaultCwd: '/made-up/tmp',
    dorkHome: '/made-up/home',
    coreReach: createCoreToolReach(),
  } as unknown as AgentToolDeps;
  const registry = composeRegistry([coreAgentToolsDomain], {
    logger: noopLogger,
    operatorDeps,
    kit: { runner },
  });
  return { registry, call, computerList, homeList };
}

describe('get_session_count through the kit runner', () => {
  it('counts on the computer side, through the runner, for the folder the home resolved', async () => {
    const { registry, call, computerList, homeList } = setup();
    const answer = (await registry.invoke(
      'operator.count_agent_chats',
      { cwd: FOLDER },
      { mcpServer: 'in-session', sessionId: 'chat-pim' }
    )) as Record<string, unknown>;

    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0]?.[0]).toBe(KIT_READ_IDS.chatCount);
    expect(call.mock.calls[0]?.[1]).toEqual({ cwd: FOLDER });
    expect(computerList).toHaveBeenCalledWith(FOLDER);
    expect(homeList).not.toHaveBeenCalled();
    expect(answer).toMatchObject({ count: 3, cwd: FOLDER, complete: true, backgroundWork: 0 });
  });

  it('keeps an external /mcp call on the home', async () => {
    const { registry, call, homeList } = setup();
    const answer = (await registry.invoke(
      'operator.count_agent_chats',
      { cwd: FOLDER },
      { mcpServer: 'external' }
    )) as Record<string, unknown>;

    expect(call).not.toHaveBeenCalled();
    expect(homeList).toHaveBeenCalledWith(FOLDER);
    expect(answer).toMatchObject({ count: 99, cwd: FOLDER });
  });
});
