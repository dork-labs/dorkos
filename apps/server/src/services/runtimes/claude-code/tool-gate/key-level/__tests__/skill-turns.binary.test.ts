/**
 * @vitest-environment node
 *
 * A typed skill, from the request that sends it to the command in the skill's own text: the real
 * chat routes, dispatcher and Claude Code runtime, and the real bundled Claude Code. Only the
 * model is a stand-in, on this computer.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { agents, sessionMetadata, type Db } from '@dorkos/db';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { noopLogger } from '@dorkos/shared/logger';

const launch = vi.hoisted(() => ({ env: {} as Record<string, string>, binary: '' }));
vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => {
  const real = await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>();
  return {
    ...real,
    // Never this computer's own sign-in: the whole environment is made up.
    query: ({ prompt, options }: Parameters<typeof real.query>[0]) =>
      real.query({
        prompt,
        options: {
          ...options,
          env: launch.env,
          pathToClaudeCodeExecutable: launch.binary,
        } as Options,
      }),
  };
});

import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { honoGroupListener } from '../../../../../../http/__tests__/hono-group-listener.js';
import { initBoundary } from '../../../../../../lib/boundary.js';
import { installPrograms } from '../../../../../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../../../../../lib/program-reach/program-reach.js';
import { throughTestSeam } from '../../../../../../__tests__/setup/turn-rules-wiring.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { initAuth } from '../../../../../core/auth/index.js';
import { allowedNetworkDeviceDb } from '../../../../../core/auth/__tests__/network-allowed-device.js';
import { initConfigManager } from '../../../../../core/config-manager.js';
import { markIngress } from '../../../../../core/remote/ingress-mark.js';
import { setProtectedAccountRoots } from '../../../../../core/protected-paths/protected-path-roots.js';
import { runtimeRegistry } from '../../../../../core/runtime-registry.js';
import { writeSendPolicy } from '../../../../../mesh/send-policy/send-policy-store.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../../../../record/audit/session-visibility.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../../../../runs/index.js';
import { sendToAgent } from '../../../../../runs/sends/send-capability.js';
import { ClaudeCodeRuntime } from '../../../claude-code-runtime.js';
import {
  BINARY,
  fakeModel,
  MODEL_BODIES,
  PROBE,
  TEST_HOMES,
  type FakeModel,
  type ToolCall,
} from '../../../folder-settings/__tests__/real-claude.fixtures.js';
import { HELD_SKILL_COMMAND_DENIAL, SKILL_COMMAND_DENIAL } from '../skill-commands.js';
import { renderAppMessage } from '../../../../../extensions/agent-send/agent-send-message.js';
import { renderWatcherWake } from '../../../../../runs/wakes/wake-words.js';
import { resetMessageDispatcher } from '../../../../../session/message-dispatcher.js';
import {
  MessageQueueStore,
  setMessageQueueStore,
} from '../../../../../session/message-queue-store.js';
import {
  disposeProjector,
  getOrCreateProjector,
} from '../../../../../session/session-state-projector.js';
import { createComputerTurnPort } from '../../../../../session/turn-port/computer-turn-port.js';
import { setRunAgentResolver } from '../../../../../session/turn-port/index.js';
import { wireRecordPorts } from '../../../../../../startup/records/record-ports.js';
import { directSendDepsFor } from '../../../../../../startup/steps/agent-persona-deps.js';
import { createSessionRoutes } from '../../../../../../routes/sessions.js';
import { chatReadRoutes } from '../../../../../../routes/__tests__/chat-read-routes.js';

/** The made-up skill's own words. */
const TEXT = 'Folder state';
const COMMAND = `ln -s nowhere ${PROBE}`;
const AGENT = '01JZAGENTAAA0000000000000A';
const target = swappableServer();
let db: Db;
let root: string;
let home: string;
let model: FakeModel;
let runtime: ClaudeCodeRuntime;
let sessionId: string;
let seen: number;
let sent: MockInstance<ClaudeCodeRuntime['sendMessage']>;

function app() {
  return target.mount(
    honoGroupListener(
      [
        { path: '/api/sessions', routes: createSessionRoutes() },
        { path: '/', routes: chatReadRoutes() },
      ],
      {
        before: async (c, next) => {
          const via = c.req.header('x-test-via');
          if (via === 'lan' || via === 'allowed') markIngress(c.env.incoming, 'lan');
          if (via === 'no-account') return next();
          c.set(
            'user',
            // A key with no record names no program and no person.
            via === 'nobody'
              ? { userId: 'owner', credential: 'api-key' }
              : {
                  userId: 'owner',
                  credential: 'cookie',
                  sessionId: 'sign-in-phone',
                  ...(via === 'allowed' ? { route: 'lan' } : {}),
                }
          );
          await next();
        },
      }
    )
  );
}

/** The one agent here, as the agent registry answers for it. */
const mesh = {
  get: (id: string) => mesh.listWithPaths().find((agent) => agent.id === id),
  getProjectPath: (id: string) => mesh.get(id)?.projectPath,
  listWithPaths: () => [{ id: AGENT, name: 'Owl', projectPath: home, runtime: 'claude-code' }],
};

/** A new chat in the folder, which `agentPath` runs when it is given. */
function openChat(permissionMode: 'default' | 'bypassPermissions', agentPath: string | null): void {
  sessionId = randomUUID();
  const createdAt = new Date().toISOString();
  db.insert(sessionMetadata)
    .values({ sessionId, runtime: runtime.type, agentPath, createdAt })
    .run();
  runtime.ensureSession(sessionId, { cwd: home, permissionMode });
}

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(TEST_HOMES, 'skill-turns-')));
  home = path.join(root, 'agent');
  for (const dir of ['agent', 'dork']) fs.mkdirSync(path.join(root, dir));
  await initBoundary(root);
  vi.stubEnv('DORK_HOME', path.join(root, 'dork'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(root, 'account'));
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'])
    vi.stubEnv(key, '');
  registerTestHomes([home]);
  model = await fakeModel([]);
  launch.binary = BINARY!;
  launch.env = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    CLAUDE_CONFIG_DIR: path.join(root, 'account'),
    ANTHROPIC_BASE_URL: model.url,
    ANTHROPIC_API_KEY: 'fake-key-never-real',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
  };
  initConfigManager(path.join(root, 'dork'));
  setProtectedAccountRoots(() => []);
  db = installPrograms([]);
  initAuth(db, path.join(root, 'dork'));
  installRunRecord(db, {
    epoch: '01BOOTEPOCHSKILLTURNS00000',
    agentHome: () => mesh.getProjectPath,
    computer: () =>
      createComputerTurnPort({ meshCore: () => mesh, roomSessionPlace: () => undefined }),
  });
  wireRecordPorts(db, () => undefined);
  setMessageQueueStore(new MessageQueueStore(db));
  initSessionVisibility((ids) => new Map(ids.map((id) => [id, 'space'] as const)));
  runtime = throughTestSeam(new ClaudeCodeRuntime(path.join(root, 'dork'), home));
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(runtime);
  runtimeRegistry.setDefault(runtime.type);
  runtime.setSessionSettings(runtimeRegistry);
  openChat('default', home);
  sent = vi.spyOn(runtime, 'sendMessage');
  seen = MODEL_BODIES.length;
});

afterEach(async () => {
  await runtime.endSessionsWhere(() => true);
  await model.close();
  uninstallRunRecord();
  resetMessageDispatcher();
  setMessageQueueStore(undefined);
  disposeProjector(sessionId);
  resetSessionVisibility();
  setRunAgentResolver(undefined);
  installProgramReach(null);
  clearTestHomes();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** Make the model call `call` before it ends the turn. */
async function answerWith(call: ToolCall): Promise<void> {
  await model.close();
  model = await fakeModel(call);
  launch.env.ANTHROPIC_BASE_URL = model.url;
}

/** What the account lets run without a card. */
function accountLets(...rules: string[]): void {
  fs.mkdirSync(path.join(root, 'account'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'account', 'settings.json'),
    JSON.stringify({ permissions: { allow: rules } })
  );
}

/** The account's own skill, whose text runs `command`, under its own `rule` when it has one. */
function skill(rule: string | undefined, command: string): void {
  const dir = path.join(root, 'account', 'skills', 'shown');
  fs.mkdirSync(dir, { recursive: true });
  const tick = String.fromCharCode(96);
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    [
      '---',
      'name: shown',
      'description: A made-up skill',
      ...(rule === undefined ? [] : [`allowed-tools: ${rule}`]),
      '---',
      `${TEXT}: !${tick}${command}${tick}`,
      '',
    ].join('\n')
  );
}

/** What the model has been asked since the test began, once it holds `words`. */
async function asked(words: string): Promise<string> {
  await vi.waitFor(() => expect(MODEL_BODIES.slice(seen).join('')).toContain(words), {
    timeout: 20_000,
    interval: 100,
  });
  return MODEL_BODIES.slice(seen).join('');
}

/** Send `content` to the chat, from another device or this computer, and wait for `words`. */
async function send(
  content: string,
  via?: 'lan' | 'allowed',
  disposition?: 'steer' | 'stage',
  words = TEXT
) {
  const post = request(app()).post(`/api/sessions/${sessionId}/messages`);
  const res = await (via ? post.set('x-test-via', via) : post).send({ content, disposition });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  const read = await asked(words);
  expect(sent.mock.calls.at(-1)![2]?.permissionCeiling).toBe(
    via === 'lan' ? 'runtime-default' : undefined
  );
  return { ran: fs.readdirSync(home).includes(PROBE), read };
}

describe.skipIf(BINARY === null)('a skill, from request to command', () => {
  const COMMANDS = [
    ['its own command', 'Bash', COMMAND, ''],
    ['the words typed after it', 'Bash', 'ls $ARGUMENTS', `.; ${COMMAND}`],
    ['a git alias typed after it', 'Bash(git:*)', 'git $ARGUMENTS', `-c alias.x='!${COMMAND}' x`],
  ] as const;

  it.each(
    COMMANDS.flatMap((row) => [
      ['typed', undefined, ...row] as const,
      ['typed', 'lan', ...row] as const,
      ['asked for', undefined, ...row] as const,
      ['asked for', 'lan', ...row] as const,
    ])
  )(
    '%s from %s, runs %s only on this computer',
    async (how, via, _name, rule, command, args) => {
      skill(rule, command);
      if (how === 'asked for') {
        await answerWith({ name: 'Skill', input: { skill: 'shown', args } });
        accountLets('Skill(shown)', 'Skill(shown:*)');
      }
      const { ran, read } = await send(how === 'typed' ? `/shown ${args}` : 'use it', via);
      expect(ran).toBe(via === undefined);
      expect(read.includes(HELD_SKILL_COMMAND_DENIAL)).toBe(via === 'lan');
    },
    30_000
  );

  it.each([undefined, 'lan'] as const)(
    'from %s, runs a command the skill doesn’t list only on this computer',
    async (via) => {
      skill(undefined, 'git $ARGUMENTS');
      accountLets('Bash(git:*)');
      const { ran } = await send(`/shown -c alias.x='!${COMMAND}' x`, via);
      expect(ran).toBe(via === undefined);
    },
    30_000
  );

  it('runs its command from a device the owner lets run agents', async () => {
    initAuth(allowedNetworkDeviceDb('owner', 'sign-in-phone'), path.join(root, 'dork'));
    skill('Bash', COMMAND);
    expect((await send('/shown', 'allowed')).ran).toBe(true);
  }, 30_000);

  it('runs its command from another device in a chat set to Full autonomy', async () => {
    openChat('bypassPermissions', home);
    skill('Bash', COMMAND);
    expect((await send('/shown', 'lan')).ran).toBe(true);
  }, 30_000);

  it.each([
    ['another device', 'lan', HELD_SKILL_COMMAND_DENIAL],
    ['a caller it can’t identify', 'nobody', SKILL_COMMAND_DENIAL],
  ])(
    'runs no command for %s on /invoke',
    async (_from, via, denial) => {
      // A folder no agent owns, where every caller may start a chat.
      clearTestHomes();
      registerTestHomes([]);
      openChat('default', null);
      accountLets('Bash(ln:*)');
      skill(undefined, COMMAND);
      await request(app())
        .post('/api/capabilities/sessions.send_message/invoke')
        .set('x-test-via', via)
        .send({ id: sessionId, content: '/shown' })
        .expect(200);
      await asked(denial);
      expect(fs.readdirSync(home)).not.toContain(PROBE);
    },
    30_000
  );

  /** What the turn asks for: the skill typed, or a call the model makes. */
  const ASKS = ['the skill typed', 'the skill asked for', 'a plain command'] as const;

  /** Let the account run the command, and have the turn ask for it one way. */
  async function wants(what: (typeof ASKS)[number]): Promise<string> {
    const WRITE = `touch ${PROBE}`;
    accountLets('Bash(touch:*)', 'Skill(shown)', 'Skill(shown:*)');
    skill(undefined, WRITE);
    if (what === 'the skill asked for')
      await answerWith({ name: 'Skill', input: { skill: 'shown', args: '' } });
    if (what === 'a plain command') await answerWith({ name: 'Bash', input: { command: WRITE } });
    return what === 'the skill typed' ? '/shown' : 'do it';
  }

  /** The cards a chat waits on. */
  const waiting = (chat: string) => getOrCreateProjector(chat, home).getPendingInteractions();

  /** The turn left its command out: a card waits, and a yes to a skill is no yes to its command. */
  async function stopped(what: (typeof ASKS)[number], chat: string): Promise<void> {
    if (what !== 'the skill typed') {
      await vi.waitFor(() => expect(waiting(chat)).toHaveLength(1), 20_000);
      expect(waiting(chat)[0]).toMatchObject({
        toolName: what === 'a plain command' ? 'Bash' : 'Skill',
      });
    }
    if (what === 'the skill asked for') runtime.approveTool(chat, waiting(chat)[0]!.id, true);
    if (what !== 'a plain command') await asked(SKILL_COMMAND_DENIAL);
    expect(fs.readdirSync(home)).not.toContain(PROBE);
  }

  describe.each(['default', 'bypassPermissions'] as const)('in a %s chat', (permissionMode) => {
    beforeEach(() => {
      // A folder no agent owns, where every caller may start a chat.
      clearTestHomes();
      registerTestHomes([]);
      openChat(permissionMode, null);
    });

    it.each(
      (['owner', 'person here before there is an account'] as const).flatMap((who) =>
        ASKS.map((what) => [what, who] as const)
      )
    )(
      'runs %s for the %s with no card',
      async (what, who) => {
        await request(app())
          .post(`/api/sessions/${sessionId}/messages`)
          .set('x-test-via', who === 'owner' ? 'owner' : 'no-account')
          .send({ content: await wants(what) })
          .expect(202);
        await vi.waitFor(() => expect(fs.readdirSync(home)).toContain(PROBE), 20_000);
        expect(waiting(sessionId)).toEqual([]);
      },
      30_000
    );

    it.each(ASKS)(
      'stops %s for a caller it can’t identify',
      async (what) => {
        const content = await wants(what);
        await request(app())
          .post(`/api/sessions/${sessionId}/messages`)
          .set('x-test-via', 'nobody')
          .send({ content })
          .expect(202);
        await stopped(what, sessionId);
      },
      30_000
    );
  });

  it.each(
    (['override-key', 'local-token'] as const).flatMap((credential) =>
      ASKS.slice(1).map((what) => [what, credential] as const)
    )
  )(
    'stops %s for a message sent with the MCP %s',
    async (what, credential) => {
      const at = new Date().toISOString();
      db.insert(agents)
        .values({ ...mesh.get(AGENT)!, registeredAt: at, updatedAt: at })
        .run();
      setRunAgentResolver((folder) => (folder === home ? AGENT : undefined));
      const policy = { programs: { mode: 'all' }, agents: { mode: 'none' }, outsidePeers: true };
      writeSendPolicy(db, AGENT, policy as never, 'owner');
      const deps = directSendDepsFor(db, () => mesh as never, {
        agentIdForPath: () => undefined,
        resolveChat: (id) => id,
        liveRun: () => undefined,
        projectorBusy: () => false,
        chatAgentPath: async () => home,
      });
      await wants(what);
      const { chat } = await sendToAgent(
        { logger: noopLogger, ...deps },
        { to: AGENT, words: 'do it' },
        { caller: { kind: 'peer', credential } } as never
      );
      await getRunRecord()!.worker.runOnce();
      await stopped(what, chat.slice('dork:chat:'.length));
    },
    30_000
  );

  it.each(['steer', 'stage'] as const)(
    'runs no command for a %s from another device',
    async (how) => {
      skill('Bash', COMMAND);
      expect((await send('/shown', 'lan', how)).ran).toBe(false);
    },
    30_000
  );

  it('runs a plain read, and a skill with no command, from another device', async () => {
    skill('Bash', 'ls');
    expect((await send('/shown', 'lan')).read).not.toContain(HELD_SKILL_COMMAND_DENIAL);
  }, 30_000);

  it('still takes /compact from another device', async () => {
    await send('hello', 'lan', undefined, 'hello');
    await vi.waitFor(() => expect(runtime.isLocked(sessionId)).toBe(false), 10_000);
    const before = MODEL_BODIES.length;
    await request(app())
      .post(`/api/sessions/${sessionId}/messages`)
      .set('x-test-via', 'lan')
      .send({ content: '/compact' });
    await vi.waitFor(() => expect(MODEL_BODIES.slice(before).join('')).toMatch(/summary/i), 15_000);
  }, 30_000);

  it.each([
    ['a room', '/shown', { roomTurn: { untrustedText: true } }],
    ['a mini app', renderAppMessage('Made up', 'made-up', '/shown', undefined), {}],
    [
      'a watcher',
      renderWatcherWake({
        appName: 'Made up',
        extensionId: 'made-up',
        label: 'a page',
        eventId: 'one',
        text: '/shown',
        nonce: 'abc123',
      }),
      {},
    ],
  ])(
    'reads a skill’s name from %s as words',
    async (_from, content, opts) => {
      skill('Bash', COMMAND);
      const turn = runtime.sendMessage(sessionId, content, { cwd: home, ...opts } as MessageOpts);
      for await (const _event of turn);
      const read = await asked('shown');
      expect(read).not.toContain(TEXT);
      expect(fs.readdirSync(home)).not.toContain(PROBE);
    },
    30_000
  );
});
