/**
 * @vitest-environment node
 *
 * Who may start an OpenCode helper, from the request that sends the turn to the pinned OpenCode.
 * Only the model is a stand-in, on this computer.
 */
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { sessionMetadata } from '@dorkos/db';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import request from '@dorkos/test-utils/supertest';
import { honoGroupListener } from '../../../../http/__tests__/hono-group-listener.js';
import { initBoundary } from '../../../../lib/boundary.js';
import {
  installPrograms,
  keyUser,
  type FixtureKey,
} from '../../../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../../../lib/program-reach/program-reach.js';
import { createSessionRoutes } from '../../../../routes/sessions.js';
import { chatDoorGroup } from '../../../../routes/__tests__/chat-read-routes.js';
import { registerClaudeCodeFacts } from '../../../../startup/register-claude-code-facts.js';
import { markIngress } from '../../../core/remote/ingress-mark.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { dispatchMessage, resetMessageDispatcher } from '../../../session/message-dispatcher.js';
import { MessageQueueStore, setMessageQueueStore } from '../../../session/message-queue-store.js';
import {
  disposeProjector,
  getOrCreateProjector,
} from '../../../session/session-state-projector.js';
import {
  ASK,
  binary,
  cleanups,
  forgetAsked,
  helperRan,
  modelRead,
  startPinnedOpenCode,
} from './helper-turns.fixtures.js';

const key = (id: string, asks: string, reach: string): FixtureKey => ({
  id,
  row: { reach: 'all', levelJson: JSON.stringify({ asks, reach }), files: true },
});
const KEYS: Record<string, FixtureKey> = {
  'key-read-only': key('key-read-only', 'always', 'read'),
  'key-ask': key('key-ask', 'always', 'edit'),
  'key-act': key('key-act', 'when-risky', 'edit'),
  'key-full': key('key-full', 'never', 'everything'),
};

const target = swappableServer();
const app = () =>
  target.mount(
    honoGroupListener([{ path: '/api/sessions', routes: createSessionRoutes() }, chatDoorGroup()], {
      before: async (c, next) => {
        const via = c.req.header('x-test-via')!;
        if (via === 'laptop') markIngress(c.env.incoming, 'lan');
        const person = {
          userId: 'owner',
          credential: 'cookie' as const,
          sessionId: 'sign-in-laptop',
        };
        const nobody = { userId: 'owner', credential: 'api-key' as const };
        c.set('user', via in KEYS ? keyUser(via) : via === 'nobody' ? nobody : person);
        await next();
      },
    })
  );

/** The pinned OpenCode in a made-up home whose own settings add `agent`, and a way to send to it. */
async function start(signal: AbortSignal, agent: object = {}) {
  const { runtime, db, workspace, settled } = await startPinnedOpenCode({
    signal,
    under: tmpdir(),
    agent,
    db: async (root) => {
      registerClaudeCodeFacts();
      await initBoundary(root);
      const programs = installPrograms(Object.values(KEYS));
      setMessageQueueStore(new MessageQueueStore(programs));
      return programs;
    },
  });
  cleanups.push(() => {
    resetMessageDispatcher();
    setMessageQueueStore(undefined);
    installProgramReach(null);
  });

  /** A new chat in the project, which no agent owns. */
  function chat(): string {
    const sessionId = randomUUID();
    db.insert(sessionMetadata)
      .values({
        sessionId,
        runtime: 'opencode',
        agentPath: null,
        createdAt: new Date().toISOString(),
      })
      .run();
    runtime.ensureSession(sessionId, { cwd: workspace, permissionMode: 'default' });
    cleanups.push(() => disposeProjector(sessionId));
    return sessionId;
  }

  /** Send a turn whose model tries to start a helper, and say whether it started. */
  async function turn(sessionId: string, from: string | Partial<MessageOpts>, content = ASK) {
    forgetAsked();
    settled.delete(sessionId);
    if (typeof from === 'string') {
      const sent = await request(app())
        .post(`/api/sessions/${sessionId}/messages`)
        .set('x-test-via', from)
        // A caller DorkOS can't identify may not name a folder, only use a chat that has one.
        .send(from === 'nobody' ? { content } : { content, cwd: workspace });
      expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    } else {
      await dispatchMessage({
        origin: { kind: 'session-relay' },
        sessionId,
        clientId: 'made-up',
        content,
        projector: getOrCreateProjector(sessionId),
        runtime: runtimeRegistry.get('opencode'),
        cwd: workspace,
        ...from,
      });
    }
    await vi.waitFor(() => expect(settled.get(sessionId), JSON.stringify(from)).toBe('ok'), 20_000);
    expect(modelRead(content)).toBe(true);
    return helperRan(content);
  }
  return { chat, turn };
}

const ON = true;
const OFF = false;
const MARKED = { carriedMarks: { outsider: true } } as const;

it.skipIf(!binary)(
  'helpers start by who sent the turn',
  async ({ signal }) => {
    const { chat, turn } = await start(signal);
    const ROWS: [string, string | Partial<MessageOpts>, boolean][] = [
      ['the owner', 'owner', ON],
      ['a key at Full autonomy', 'key-full', ON],
      ['another of the owner’s agents', { turnStarter: 'agent-message' }, ON],
      ['that agent, passing on marked work', { turnStarter: 'agent-message', ...MARKED }, ON],
      ['a key that may act', 'key-act', OFF],
      ['a key that asks first', 'key-ask', OFF],
      ['a key that only reads', 'key-read-only', OFF],
      ['a caller it can’t identify', 'nobody', OFF],
      ['a device not let run agents', 'laptop', OFF],
      ['an outside app', { wordsFrom: 'outside', ...MARKED }, OFF],
    ];
    const seen: Record<string, boolean> = {};
    for (const [who, from] of ROWS) {
      const sessionId = chat();
      // A chat keeps its folder from its first turn, and this caller may not name one.
      if (from === 'nobody') await turn(sessionId, 'owner', 'hello');
      seen[who] = await turn(sessionId, from);
    }
    expect(seen).toEqual(Object.fromEntries(ROWS.map(([who, , expected]) => [who, expected])));

    // One chat, its senders taking turns.
    const shared = chat();
    const inTurn = [];
    for (const from of ['key-ask', 'owner', 'nobody', 'owner', 'laptop', 'owner'])
      inTurn.push(await turn(shared, from));
    expect(inTurn).toEqual([OFF, ON, OFF, ON, OFF, ON]);
  },
  150_000
);

it.skipIf(!binary)(
  'helpers stay off for everyone when an agent here would skip the asks',
  async ({ signal }) => {
    const runner = { mode: 'subagent', description: 'Made up', permission: { bash: 'allow' } };
    const { chat, turn } = await start(signal, { runner });
    const shared = chat();
    const seen = [];
    for (const from of ['key-ask', 'owner', 'key-full']) seen.push(await turn(shared, from));
    expect(seen).toEqual([OFF, OFF, OFF]);
  },
  150_000
);
