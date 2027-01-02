/**
 * A typed skill on the real chat routes, dispatcher, Claude Code runtime and bundled Claude Code.
 * Only the model is a stand-in, on this computer. Import this before anything that loads the SDK.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, vi, type MockInstance } from 'vitest';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { sessionMetadata, type Db } from '@dorkos/db';

const launch = vi.hoisted(() => ({
  env: {} as Record<string, string>,
  binary: '',
  plugins: [] as string[],
}));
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
          plugins: [
            ...(options?.plugins ?? []),
            ...launch.plugins.map((path) => ({ type: 'local' as const, path })),
          ],
        } as Options,
      }),
  };
});

import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { honoGroupListener } from '../../../../../../http/__tests__/hono-group-listener.js';
import { initBoundary } from '../../../../../../lib/boundary.js';
import {
  installPrograms,
  keyUser,
  type FixtureKey,
} from '../../../../../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../../../../../lib/program-reach/program-reach.js';
import { throughTestSeam } from '../../../../../../__tests__/setup/turn-rules-wiring.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { initAuth } from '../../../../../core/auth/index.js';
import { initConfigManager } from '../../../../../core/config-manager.js';
import { markIngress } from '../../../../../core/remote/ingress-mark.js';
import { setProtectedAccountRoots } from '../../../../../core/protected-paths/protected-path-roots.js';
import { runtimeRegistry } from '../../../../../core/runtime-registry.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../../../../record/audit/session-visibility.js';
import { installRunRecord, uninstallRunRecord } from '../../../../../runs/index.js';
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
import { resetMessageDispatcher } from '../../../../../session/message-dispatcher.js';
import {
  MessageQueueStore,
  setMessageQueueStore,
} from '../../../../../session/message-queue-store.js';
import { disposeProjector } from '../../../../../session/session-state-projector.js';
import { createComputerTurnPort } from '../../../../../session/turn-port/computer-turn-port.js';
import { setRunAgentResolver } from '../../../../../session/turn-port/index.js';
import { wireRecordPorts } from '../../../../../../startup/records/record-ports.js';
import { createSessionRoutes } from '../../../../../../routes/sessions.js';
import { chatReadRoutes } from '../../../../../../routes/__tests__/chat-read-routes.js';

/** The made-up skill's own words. */
export const TEXT = 'Folder state';
export const COMMAND = `ln -s nowhere ${PROBE}`;
/** One of the owner's keys, at a level. */
const key = (id: string, asks: string, reach: string): FixtureKey => ({
  id,
  row: { reach: 'all', levelJson: JSON.stringify({ asks, reach }), files: true },
});
/** The owner's keys, one at each level. */
const KEYS: Record<string, FixtureKey> = {
  'key-read-only': key('key-read-only', 'always', 'read'),
  'key-ask': key('key-ask', 'always', 'edit'),
  'key-act': key('key-act', 'when-risky', 'edit'),
  'key-full': key('key-full', 'never', 'everything'),
};
export const AGENT = '01JZAGENTAAA0000000000000A';
const target = swappableServer();
export let db: Db;
export let root: string;
export let home: string;
let model: FakeModel;
export let runtime: ClaudeCodeRuntime;
export let sessionId: string;
let seen: number;
let sent: MockInstance<ClaudeCodeRuntime['sendMessage']>;

export function app() {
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
            via !== undefined && via in KEYS
              ? keyUser(via)
              : via === 'nobody'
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
export const mesh = {
  get: (id: string) => mesh.listWithPaths().find((agent) => agent.id === id),
  getProjectPath: (id: string) => mesh.get(id)?.projectPath,
  listWithPaths: () => [{ id: AGENT, name: 'Owl', projectPath: home, runtime: 'claude-code' }],
};

/** A new chat in the folder, which `agentPath` runs when it is given. */
export function openChat(
  permissionMode: 'default' | 'bypassPermissions',
  agentPath: string | null
): void {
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
  launch.plugins = [];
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
  db = installPrograms(Object.values(KEYS));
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
export async function answerWith(call: ToolCall): Promise<void> {
  await model.close();
  model = await fakeModel(call);
  launch.env.ANTHROPIC_BASE_URL = model.url;
}

/** What the account lets run without a card. */
export function accountLets(...rules: string[]): void {
  fs.mkdirSync(path.join(root, 'account'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'account', 'settings.json'),
    JSON.stringify({ permissions: { allow: rules } })
  );
}

/** The account's own skill, whose text runs `command`, under its own `rule` when it has one. */
export function skill(rule: string | undefined, command: string): void {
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
export async function asked(words: string): Promise<string> {
  await vi.waitFor(() => expect(MODEL_BODIES.slice(seen).join('')).toContain(words), {
    timeout: 20_000,
    interval: 100,
  });
  return MODEL_BODIES.slice(seen).join('');
}

/** Send `content` to the chat, from another device or this computer, and wait for `words`. */
export async function send(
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

/** Load a made-up plugin in the chats that start from here on. */
export function usePlugin(folder: string): void {
  launch.plugins.push(folder);
}
