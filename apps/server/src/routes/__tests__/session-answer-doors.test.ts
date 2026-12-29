/**
 * Answering a chat from the network, on both of `sessions.answer_ask`'s doors: its own path and
 * `/invoke`. There is no yes there, and words typed into a turn above the runtime's default (as a
 * turn with no record is) are refused; a plain no goes through. What each kind of answer may
 * carry is in `session-answer-network.test.ts`.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { RuntimeNotRegisteredError } from '../../services/core/runtime-registry.js';
import { answerDoorGroup } from './chat-read-routes.js';

const CHAT = '00000000-0000-4000-8000-0000000000da';
const target = swappableServer();
let runtime: FakeAgentRuntime;
let runtimeOf: () => FakeAgentRuntime;
let home: string;

type Door = 'rest' | 'invoke';

/** Answer from the network, as somebody signed in there. */
function answer(door: Door, body: Record<string, unknown>) {
  target.mount(
    honoGroupListener(
      answerDoorGroup(() => runtimeOf()),
      {
        before: async (c, next) => {
          markIngress(c.env.incoming, 'lan');
          c.set('user', { userId: 'owner', credential: 'cookie', sessionId: 'phone' });
          await next();
        },
      }
    )
  );
  return door === 'rest'
    ? request(target.server).post(`/api/sessions/${CHAT}/answers`).send(body)
    : request(target.server)
        .post('/api/capabilities/sessions.answer_ask/invoke')
        .send({ id: CHAT, answer: body });
}

/** Assert the network is told no, and the runtime hears nothing. */
async function expectRefused(door: Door, body: Record<string, unknown>): Promise<void> {
  const res = await answer(door, body);
  expect([res.status, res.body.code]).toEqual([403, 'not_from_network']);
  expect(res.body.heldActionId).toBeUndefined();
  for (const heard of [runtime.approveTool, runtime.submitAnswers]) {
    expect(heard).not.toHaveBeenCalled();
  }
}

const YES = { kind: 'approve', toolCallId: 'tc-1' };
const ALWAYS = { ...YES, alwaysAllow: true };
const TYPED = { kind: 'answer', toolCallId: 'q-1', answers: { '0': 'made-up words' } };
const NO = { kind: 'deny', toolCallId: 'tc-1' };
const NO_WITH_WORDS = { ...NO, reason: 'Do this instead.' };

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-answer-doors-'));
  initConfigManager(home);
});

afterAll(() => rmSync(home, { recursive: true, force: true }));

beforeEach(() => {
  runtime = new FakeAgentRuntime();
  runtimeOf = () => runtime;
  runtime.approveTool.mockReturnValue(true);
  runtime.submitAnswers.mockReturnValue(true);
});

describe('an answer from the network', () => {
  it('refuses a yes on the REST path', async () => {
    await expectRefused('rest', YES);
  });
  it('refuses a yes on /invoke', async () => {
    await expectRefused('invoke', YES);
  });

  it('refuses an always allow on the REST path', async () => {
    await expectRefused('rest', ALWAYS);
  });
  it('refuses an always allow on /invoke', async () => {
    await expectRefused('invoke', ALWAYS);
  });

  it('refuses typed words into a turn above the default on the REST path', async () => {
    await expectRefused('rest', TYPED);
  });
  it('refuses typed words into a turn above the default on /invoke', async () => {
    await expectRefused('invoke', TYPED);
  });

  it('refuses a no that carries words on the REST path', async () => {
    await expectRefused('rest', NO_WITH_WORDS);
  });
  it('refuses a no that carries words on /invoke', async () => {
    await expectRefused('invoke', NO_WITH_WORDS);
  });

  it('takes a plain no on the REST path', async () => {
    expect((await answer('rest', NO)).status).toBe(200);
    expect(runtime.approveTool).toHaveBeenCalledOnce();
  });
  it('takes a plain no on /invoke', async () => {
    expect((await answer('invoke', NO)).status).toBe(200);
    expect(runtime.approveTool).toHaveBeenCalledOnce();
  });
});

describe('an answer to a chat whose runtime isn’t running here', () => {
  it.each(['rest', 'invoke'] as const)('says so, on %s', async (door) => {
    runtimeOf = () => {
      throw new RuntimeNotRegisteredError('made-up-runtime', CHAT);
    };
    const res = await answer(door, NO);
    expect([res.status, res.body.code]).toEqual([503, 'runtime_not_available']);
    expect(runtime.approveTool).not.toHaveBeenCalled();
  });
});
