/**
 * @vitest-environment node
 *
 * Who may start an OpenCode helper, from the request that sends the turn to the pinned OpenCode.
 * Only the model is a stand-in, on this computer.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, inject, it, vi } from 'vitest';
// A turn reads agent homes through the agent facts port, wired as boot does.
import '../../../core/agent-identity/__tests__/wire-test-facts.js';
import { sessionMetadata } from '@dorkos/db';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { listeningServer, swappableServer } from '@dorkos/test-utils/listening-server';
import request from '@dorkos/test-utils/supertest';
import { registerWithTestRunIds } from '../../../../__tests__/setup/turn-rules-wiring.js';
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
import { initAuth } from '../../../core/auth/index.js';
import { initConfigManager } from '../../../core/config-manager.js';
import { markIngress } from '../../../core/remote/ingress-mark.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import {
  dispatchMessage,
  onDispatchLifecycle,
  resetMessageDispatcher,
} from '../../../session/message-dispatcher.js';
import { MessageQueueStore, setMessageQueueStore } from '../../../session/message-queue-store.js';
import {
  disposeProjector,
  getOrCreateProjector,
} from '../../../session/session-state-projector.js';
import type { OpenCodeServerManager } from '../server-manager.js';
import { createPinnedManagerCustody } from './pinned-manager-custody.js';
import { OFFLINE_PROXY_ENV, pinnedOpenCode } from './pinned-opencode.js';

const binary = pinnedOpenCode();
/** What the helper is asked. */
const CHILD = 'Made-up helper work';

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

let bodies: string[] = [];
/** A model that starts one helper, then stops. */
const model = listeningServer((req, res) => {
  let raw = '';
  req.setEncoding('utf8').on('data', (part: string) => (raw += part));
  req.on('end', () => {
    bodies.push(raw);
    const { tools, messages } = JSON.parse(raw) as {
      tools?: unknown[];
      messages: { role: string; content: unknown }[];
    };
    const last = messages.at(-1)!;
    const starts =
      !!tools?.length &&
      last.role === 'user' &&
      JSON.stringify(last.content).includes('start a helper');
    const args = { description: 'Look', prompt: CHILD, subagent_type: 'general' };
    const called = { name: 'task', arguments: JSON.stringify(args) };
    const tool_calls = [
      { index: 0, id: `call_${bodies.length}`, type: 'function', function: called },
    ];
    const send = (delta: object, finish_reason: string | null) =>
      res.write(
        `data: ${JSON.stringify({
          id: 'fixture',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'x',
          choices: [{ index: 0, delta, finish_reason }],
        })}\n\n`
      );
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    send(starts ? { role: 'assistant', tool_calls } : { role: 'assistant', content: 'done' }, null);
    send({}, starts ? 'tool_calls' : 'stop');
    res.end('data: [DONE]\n\n');
  });
});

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

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
  vi.unstubAllEnvs();
});

/** The pinned OpenCode in a made-up home whose own settings add `agent`, and a way to send to it. */
async function start(signal: AbortSignal, agent: object = {}) {
  const custody = createPinnedManagerCustody(inject('openCodeCustody'), signal);
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oc-helpers-')));
  cleanups.push(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const workspace = join(root, 'project');
  const env: Record<string, string> = {
    HOME: join(root, 'home'),
    DORK_HOME: join(root, 'dork'),
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'data'),
    XDG_CACHE_HOME: join(root, 'cache'),
    XDG_STATE_HOME: join(root, 'state'),
  };
  for (const folder of [
    ...Object.values(env),
    join(workspace, '.git'),
    join(root, 'config/opencode'),
  ])
    await mkdir(folder, { recursive: true, mode: 0o700 });
  // Where most Linux computers keep temporary files: OpenCode's helpers are on there.
  Object.assign(env, { TMPDIR: '/tmp', TMP: '/tmp', TEMP: '/tmp' }, OFFLINE_PROXY_ENV);
  Object.assign(env, { OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1' });
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  for (const name of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY'])
    vi.stubEnv(name, undefined);
  const { port } = model.address() as AddressInfo;
  const options = { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'fixture-only' };
  const models = { x: { name: 'x', tool_call: true } };
  await writeFile(
    join(root, 'config/opencode/opencode.json'),
    JSON.stringify({
      agent,
      enabled_providers: ['fixture'],
      model: 'fixture/x',
      small_model: 'fixture/x',
      provider: { fixture: { npm: '@ai-sdk/openai-compatible', options, models } },
    })
  );
  const opencode = { enabled: true, binaryPath: binary, port: 0 };
  await writeFile(
    join(root, 'dork/config.json'),
    JSON.stringify({ runtimes: { default: 'opencode', opencode } })
  );

  registerClaudeCodeFacts();
  await initBoundary(root);
  initConfigManager(join(root, 'dork'));
  const db = installPrograms(Object.values(KEYS));
  initAuth(db, join(root, 'dork'));
  setMessageQueueStore(new MessageQueueStore(db));
  const { OpenCodeServerManager } = await import('../server-manager.js');
  const { OpenCodeRuntime } = await import('../opencode-runtime.js');
  const { OpenCodeSessionMap } = await import('../sessions/session-map.js');
  const manager: OpenCodeServerManager = new OpenCodeServerManager({
    runsOnCredits: () => false,
    custody: {
      start: (spawn, owner) => {
        const {
          OPENCODE_CONFIG_CONTENT,
          OPENCODE_DISABLE_PROJECT_CONFIG,
          OPENCODE_SERVER_PASSWORD,
        } = spawn.env;
        const own = {
          OPENCODE_CONFIG_CONTENT,
          OPENCODE_DISABLE_PROJECT_CONFIG,
          OPENCODE_SERVER_PASSWORD,
        };
        // Package setup must not wait on the proxy nobody answers.
        const offline = { PATH: '/usr/bin:/bin', npm_config_offline: 'true' };
        return custody.port.start(
          { ...spawn, cwd: workspace, env: { ...env, ...offline, ...own } },
          owner
        );
      },
    },
  });
  cleanups.push(async () => {
    await manager.shutdown();
    expect(custody.report()).toMatchObject({ failures: [], retain: false });
  });
  const runtime = new OpenCodeRuntime({
    modelDirectory: workspace,
    sessionMap: new OpenCodeSessionMap(db),
    provider: manager,
  });
  runtimeRegistry.setDb(db);
  registerWithTestRunIds(runtimeRegistry, runtime);
  runtimeRegistry.setDefault('opencode');
  runtime.setSessionSettings(runtimeRegistry);
  const settled = new Map<string, string>();
  cleanups.push(
    onDispatchLifecycle((event) => {
      if (event.phase === 'settled') settled.set(event.sessionId, event.outcome!);
    }),
    () => {
      resetMessageDispatcher();
      setMessageQueueStore(undefined);
      installProgramReach(null);
    }
  );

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
  async function turn(
    sessionId: string,
    from: string | Partial<MessageOpts>,
    content = 'Please start a helper'
  ) {
    bodies = [];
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
    expect(bodies.some((body) => body.includes(content))).toBe(true);
    // The helper's own request, not the call that asks for it.
    return bodies.some((body) => body.includes(CHILD) && !body.includes(content));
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
