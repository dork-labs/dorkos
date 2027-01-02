/**
 * The pinned OpenCode in a made-up home, with a stand-in model that asks for one helper. Shared by
 * the tests of who may start a helper.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, expect, inject, vi } from 'vitest';
// A turn reads agent homes through the agent facts port, wired as boot does.
import '../../../core/agent-identity/__tests__/wire-test-facts.js';
import type { Db } from '@dorkos/db';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { registerWithTestRunIds } from '../../../../__tests__/setup/turn-rules-wiring.js';
import { initAuth } from '../../../core/auth/index.js';
import { initConfigManager } from '../../../core/config-manager.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { onDispatchLifecycle } from '../../../session/message-dispatcher.js';
import type { OpenCodeRuntime as PinnedRuntime } from '../opencode-runtime.js';
import type { OpenCodeServerManager } from '../server-manager.js';
import { createPinnedManagerCustody } from './pinned-manager-custody.js';
import { OFFLINE_PROXY_ENV, pinnedOpenCode } from './pinned-opencode.js';

/** The pinned program, or nothing where it isn't installed. */
export const binary = pinnedOpenCode();
/** Words that make the model ask for a helper. */
export const ASK = 'Please start a helper';
/** What the helper is asked. */
const CHILD = 'Made-up helper work';

/** Every request the model got since {@link forgetAsked}. */
const asked: { bodies: string[] } = { bodies: [] };

/** Start counting the model's requests again. */
export function forgetAsked(): void {
  asked.bodies = [];
}

/** Whether the model was sent `content`. */
export function modelRead(content: string): boolean {
  return asked.bodies.some((body) => body.includes(content));
}

/** Whether a helper ran: its own request, not the call that asks for it. */
export function helperRan(content: string = ASK): boolean {
  return asked.bodies.some((body) => body.includes(CHILD) && !body.includes(content));
}

/** A model that starts one helper, then stops. */
const model = listeningServer((req, res) => {
  let raw = '';
  req.setEncoding('utf8').on('data', (part: string) => (raw += part));
  req.on('end', () => {
    asked.bodies.push(raw);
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
      { index: 0, id: `call_${asked.bodies.length}`, type: 'function', function: called },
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

/** What a test adds to undo when it ends, last first. */
export const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
  vi.unstubAllEnvs();
});

/**
 * Start the pinned OpenCode as the default program.
 *
 * @param opts - `under` is the folder its made-up home goes in, `db` makes the database once that
 *   home exists, `agent` is added to OpenCode's own settings and `runtimes` to DorkOS's.
 */
export async function startPinnedOpenCode(opts: {
  signal: AbortSignal;
  under: string;
  db: (root: string) => Db | Promise<Db>;
  agent?: object;
  runtimes?: object;
}): Promise<{
  runtime: PinnedRuntime;
  db: Db;
  workspace: string;
  settled: Map<string, string>;
}> {
  const custody = createPinnedManagerCustody(inject('openCodeCustody'), opts.signal);
  const root = await realpath(await mkdtemp(join(opts.under, 'oc-helpers-')));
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
      agent: opts.agent ?? {},
      enabled_providers: ['fixture'],
      model: 'fixture/x',
      small_model: 'fixture/x',
      provider: { fixture: { npm: '@ai-sdk/openai-compatible', options, models } },
    })
  );
  const opencode = { enabled: true, binaryPath: binary, port: 0 };
  await writeFile(
    join(root, 'dork/config.json'),
    JSON.stringify({ runtimes: { default: 'opencode', opencode, ...opts.runtimes } })
  );

  initConfigManager(join(root, 'dork'));
  const db = await opts.db(root);
  initAuth(db, join(root, 'dork'));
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
  /** How each chat's last turn ended. */
  const settled = new Map<string, string>();
  cleanups.push(
    onDispatchLifecycle((event) => {
      if (event.phase === 'settled') settled.set(event.sessionId, event.outcome!);
    })
  );
  return { runtime, db, workspace, settled };
}
