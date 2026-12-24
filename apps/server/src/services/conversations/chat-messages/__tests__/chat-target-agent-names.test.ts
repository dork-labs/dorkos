/**
 * `chat_send` names an agent the way every send does, through the one resolver
 * (spec `send-to-an-agent` §5.1, P31, DOR-5316): an agent id and a
 * `dork:agent:` reference land in the same DM chat; a reference of another kind
 * and an address get their own answers, and a bare chat id still reaches the
 * chat path.
 */
import { describe, expect, it, vi } from 'vitest';
import type { SessionFacts } from '../../../extensions/agent-send/agent-send-defaults.js';
import { resolveChatTarget, type ChatTargetDeps } from '../chat-target.js';
import type { ChatMessageStore } from '../chat-message-store.js';

const BO = '01J0000000000000000000000B';
const KEPT = '00000000-0000-4000-8000-00000000c001';
const CALLER = { sessionId: '00000000-0000-4000-8000-00000000c002', agentPath: '/made-up/ana' };

function deps(): ChatTargetDeps & { describeSession: ReturnType<typeof vi.fn> } {
  const describeSession = vi.fn(async (sessionId: string): Promise<SessionFacts> => ({
    bound: sessionId === KEPT,
    launchOrigin: sessionId === KEPT ? 'chat-message' : null,
    agentPath: sessionId === KEPT ? '/made-up/bo' : null,
    startedByExtension: null,
    roomBound: false,
  }));
  return {
    store: {
      dmChat: (from: string, agentId: string) =>
        from === CALLER.agentPath && agentId === BO ? KEPT : null,
    } as unknown as ChatMessageStore,
    meshCore: () =>
      ({
        get: (id: string) => (id === BO ? { id } : undefined),
        getProjectPath: (id: string) => (id === BO ? '/made-up/bo' : undefined),
      }) as never,
    describeSession,
    canonicalId: async (sessionId) => sessionId,
  };
}

describe('chat_send to an agent', () => {
  it.each([BO, `dork:agent:${BO}`])('lands %s in the kept DM chat', async (to) => {
    const target = await resolveChatTarget(deps(), CALLER, to, undefined);
    expect(target).toMatchObject({ sessionId: KEPT, agent: { id: BO, path: '/made-up/bo' } });
  });

  it.each([
    ['a reference to an agent nobody has', 'dork:agent:01J0000000000000000000000Z', 'NOT_FOUND'],
    ['a reference of another kind', `dork:room:${BO}`, 'INVALID_INPUT'],
    ['an address, until the space has a slug', 'dork:acme/bo', 'INVALID_INPUT'],
  ])('refuses %s without reading it as a chat id', async (_label, to, code) => {
    const d = deps();
    await expect(resolveChatTarget(d, CALLER, to, undefined)).rejects.toMatchObject({ code });
    expect(d.describeSession).not.toHaveBeenCalled();
  });

  it('reads a bare id no agent has as a chat id', async () => {
    const d = deps();
    await expect(resolveChatTarget(d, CALLER, BO.replace('B', 'Q'), undefined)).rejects.toThrow();
    expect(d.describeSession).toHaveBeenCalledWith(BO.replace('B', 'Q'));
  });
});
