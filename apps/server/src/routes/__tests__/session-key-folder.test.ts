/**
 * A key's message to a chat, through the route's own hand-over, the turn port
 * and the launch path (DOR-5325): the key is the request's, its level is the
 * one its owner set, and the folder is the one the chat stands in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestFacts } from '../../http/request-facts.js';
import {
  installProgramReach,
  isFullAutonomy,
  programTurnOf,
} from '../../lib/program-reach/program-reach.js';
import { installPrograms, keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import {
  AGENT,
  answered,
  chat,
  launched,
  record,
  useHandOverNow,
} from '../../services/runs/__tests__/hand-over-now.fixture.js';
import { KEY_NEEDS_FULL_FOLDER_MESSAGE } from '../../services/session/launch/launch-caller.js';
import {
  sessionAgentFacts,
  setSessionAgentFacts,
} from '../../services/session/turn-port/agent-facts.js';
import { callerFactsFor } from '../capability-caller-facts.js';
import { handOverChatBox, type ChatBoxMessage } from '../session-chat-box.js';
import { httpLaunchOf } from '../session-launcher.js';

useHandOverNow();

const wired = sessionAgentFacts();

const level = (asks: string, reach: string) => ({
  reach: 'all' as const,
  levelJson: JSON.stringify({ asks, reach }),
});

beforeEach(() => {
  installPrograms([
    { id: 'key-act', row: level('when-risky', 'edit') },
    { id: 'key-full', row: level('never', 'everything') },
  ]);
  setSessionAgentFacts({
    ...wired,
    keyHasFullAutonomy: (keyId) => isFullAutonomy(programTurnOf(keyId).bound),
  });
});

afterEach(() => {
  installProgramReach(null);
  setSessionAgentFacts(wired);
  vi.unstubAllEnvs();
});

/** Post to a chat the agent runs, as a key. */
async function send(sessionId: string, keyId: string) {
  const facts = {
    headers: { host: 'localhost' },
    peerAddress: '127.0.0.1',
    connectionEncrypted: false,
    method: 'POST',
    ingress: 'direct',
    user: keyUser(keyId),
  } as unknown as RequestFacts;
  const turns = {
    handOver: (input: Parameters<typeof record.handOver>[0]) => record.handOver(input),
    port: () => record.port,
  };
  const message: ChatBoxMessage = {
    sessionId,
    request: { content: 'hello' },
    origin: { kind: 'agent-launch' as const },
    launch: httpLaunchOf(facts, sessionId),
    clientId: 'build-bot',
    workspaceCaller: { trusted: false as const, requestedBy: 'Build bot' },
    sender: callerFactsFor(facts, { callerFacts: ['messageSender'] })!.messageSender!,
    meshCore: { listWithPaths: () => [{ id: AGENT.id, projectPath: AGENT.home }] as never },
  };
  const answer = await handOverChatBox(turns, message);
  if (!answer) throw new Error('The run record is not wired.');
  return 'refused' in answer
    ? { status: answer.refused.status, body: answer.refused }
    : { status: 202, body: answer };
}

describe('a key’s message to a chat an agent runs', () => {
  it('starts its turn, at Act and at Full autonomy', async () => {
    for (const keyId of ['key-act', 'key-full']) {
      expect((await send(chat(), keyId)).status, keyId).toBe(202);
      expect(launched.at(-1)!.launcher).toEqual({ kind: 'program', keyId });
    }
  });

  it('needs Full autonomy where the chat’s folder holds files that run on their own', async () => {
    // The agent's folder is where git, fish and login items keep their settings.
    vi.stubEnv('XDG_CONFIG_HOME', AGENT.home);
    const refused = await send(chat(), 'key-act');
    expect(refused).toMatchObject({
      status: 403,
      body: { code: 'protected_folder', detail: KEY_NEEDS_FULL_FOLDER_MESSAGE },
    });
    expect(answered).toEqual([]);
    expect((await send(chat(), 'key-full')).status).toBe(202);
    await vi.waitFor(() => expect(answered).toEqual(['hello']));
  });
});
