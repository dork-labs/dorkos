/**
 * @vitest-environment node
 *
 * DOR-3844: when DorkOS ends a Codex background command, the command and what
 * it started end too, on every ending DorkOS chooses. Real vendored Codex, a
 * fake model on 127.0.0.1, no key, throwaway homes; nothing leaves the machine.
 *
 * The command starts a shell (the child) and four grandchildren. Measured on
 * Codex 0.163.0 before the fix (macOS, 2026-11-30):
 *
 * | Ending                          | child | plain | own group | re-parented | daemon   |
 * | ------------------------------- | ----- | ----- | --------- | ----------- | -------- |
 * | Stop, pause/eviction, ceiling   | ended | ended | survived  | ended       | survived |
 * | server shutdown, authority      | ended | ended | survived  | ended       | survived |
 * | reclaim (`reapSession`)         | ended | ended | survived  | ended       | survived |
 * | idle reap (work still running)  | runs  | runs  | runs      | runs        | runs     |
 *
 * The reclaim row was a bug: dropping the thread blinded the pool's liveness
 * check, so the process closed under a command still shown as running. Now
 * every ending ends the own-group grandchild (`transport/command-tree.ts`),
 * reclaim and the idle reap leave running work running, and a process the
 * test started outside the tree is never touched. A true daemon (own group
 * AND re-parented away) is not a descendant and is out of scope; it is only
 * cleaned up here. Every pid this starts is ended by its own pid afterwards.
 * On Linux Codex runs the command in its own PID namespace, so the pids it
 * writes are mapped to host pids through `/proc/<pid>/status` (`NSpid`).
 * Skipped by name where no vendored binary is installed for this platform.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createDb, runMigrations } from '@dorkos/db';
import type { StreamEvent } from '@dorkos/shared/types';
import { resolveCodexVendoredBinary } from '../../check-dependencies.js';
import { CodexAppServerPool } from '../process-pool.js';
import type { AppServerCodexTransport } from '../../transport/app-server-transport.js';
import { createCodexTransport } from '../../transport/index.js';
import { createCodexEventContext } from '../../event-mapper.js';
import { ConnectorThreadKeyRegistry } from '../../../../connectors/principal/thread-keys.js';
import { ConnectorRuntimePrincipalService } from '../../../../connectors/principal/runtime-principal-service.js';
import type { ConnectorRuntimeTools } from '../../../connector-tools.js';
import type { CodexTurnRequest } from '../../transport/codex-transport.js';
import { completeHostFixture } from './fixtures/complete-protected-home.js';

const BINARY = resolveCodexVendoredBinary();
const keys = new ConnectorThreadKeyRegistry();
const db = createDb(':memory:');
runMigrations(db);
const principals = new ConnectorRuntimePrincipalService({
  db,
  threadKeys: keys,
  authority: {
    authorizeTurn: async () => ({
      owner: { kind: 'local_install', installationId: 'i' },
      agentId: 'a',
    }),
    revalidateTurn: async () => true,
  },
});

const usage = {
  input_tokens: 10,
  input_tokens_details: { cached_tokens: 0 },
  output_tokens: 2,
  output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: 12,
};
const stream = (events: object[]) =>
  events
    .map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`)
    .join('');
const text = (t: string) =>
  stream([
    { type: 'response.created', response: { id: 'r1' } },
    {
      type: 'response.output_item.done',
      output_index: 0,
      item: {
        type: 'message',
        id: 'm1',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: t, annotations: [] }],
      },
    },
    { type: 'response.completed', response: { id: 'r1', usage } },
  ]);
const call = (cmd: string) => {
  const item = {
    type: 'function_call',
    id: 'fc_1',
    call_id: `call_${Math.random().toString(36).slice(2, 8)}`,
    name: 'exec_command',
    arguments: JSON.stringify({ cmd, yield_time_ms: 500 }),
  };
  return stream([
    { type: 'response.created', response: { id: 'rc' } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '' } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'rc', usage } },
  ]);
};

let root: string;
let codexHome: string;
let base: string;
let server: http.Server;
const scripted: string[] = [];
const started: number[] = [];

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The shapes: the shell (child), then four grandchildren. */
const SHAPES = ['child', 'g1-plain', 'g2-own-group', 'g3-reparented', 'g4-daemon'] as const;

function shapesCommand(dir: string): string {
  const perl = (secs: number) => `/usr/bin/perl -e 'setpgrp(0,0); exec "/bin/sleep", "${secs}"'`;
  return [
    `echo $$ > ${dir}/child`,
    `/bin/sleep 600 & echo $! > ${dir}/g1-plain`,
    `${perl(602)} & echo $! > ${dir}/g2-own-group`,
    `( /bin/sleep 603 & echo $! > ${dir}/g3-reparented )`,
    `( ${perl(604)} & echo $! > ${dir}/g4-daemon )`,
    'exec /bin/sleep 601',
  ].join('; ');
}

function makeTransport(pool: CodexAppServerPool, ceilingMs?: number): AppServerCodexTransport {
  const tools = {
    principals,
    threadKeys: keys,
    listenerUrl: `${base}/mcp`,
    agentToolsUrl: `${base}/mcp`,
    isConnectorCapabilityId: () => false,
  } satisfies ConnectorRuntimeTools;
  const env = () => ({
    PATH: '/usr/bin:/bin',
    HOME: path.join(root, 'home'),
    CODEX_HOME: codexHome,
  });
  return createCodexTransport('app-server', {
    pool,
    // These rows need a real Full turn on Linux, which requires every folder
    // above a hidden path to be held, as no temporary home's is. They are about
    // how commands end, not what Full hides, so skip the start checks.
    mountTargets: false,
    ...(ceilingMs ? { backgroundWork: { ceilingMs } } : {}),
    connectorTools: () => tools,
    environment: { person: env, credits: env },
  }) as AppServerCodexTransport;
}

function request(sessionId: string): CodexTurnRequest {
  const project = path.join(root, 'project');
  return {
    binary: BINARY!,
    sessionId,
    boundThreadId: undefined,
    cwd: project,
    settings: { permissionMode: 'bypassPermissions', model: 'fake-model' },
    writableDirectories: [],
    prompt: 'start it',
    launch: { home: 'person' },
    tools: {
      agentTokenEnv: { DORKOS_AGENT_TOKEN: 'made-up' },
      managed: { servers: {}, env: {} },
      dorkosTools: { url: `${base}/mcp`, headers: {} },
      connectorTools: null,
      filePolicy: {
        roots: {
          cwd: project,
          data: path.join(root, 'data'),
          home: path.join(root, 'home'),
          accounts: [path.join(root, 'claude-account')],
          agentFolders: [project],
          agentHomes: [],
        },
        writable: [project, root],
      },
    },
    signal: new AbortController().signal,
    events: createCodexEventContext(sessionId),
    onThreadBound: () => {},
  };
}

/**
 * Every process under `rootPid`, with its pid in each PID namespace
 * (`NSpid`, innermost last). On Linux Codex runs a command inside its own PID
 * namespace, so the `$$` and `$!` it writes are namespace pids; elsewhere
 * NSpid is just the pid.
 */
function descendantsWithNsPids(rootPid: number): Array<{ pid: number; ns: number[] }> {
  const found: Array<{ pid: number; ns: number[] }> = [];
  const queue = [rootPid];
  while (queue.length > 0) {
    let children: number[] = [];
    try {
      children = execFileSync('pgrep', ['-P', String(queue.shift()!)], { encoding: 'utf8' })
        .split('\n')
        .filter(Boolean)
        .map(Number);
    } catch {
      // pgrep exits 1 when there are none.
    }
    for (const pid of children) {
      let ns = [pid];
      try {
        const line = fs
          .readFileSync(`/proc/${pid}/status`, 'utf8')
          .split('\n')
          .find((l) => l.startsWith('NSpid:'));
        if (line) ns = line.slice('NSpid:'.length).trim().split(/\s+/).map(Number);
      } catch {
        // No /proc (macOS): the pid is the only one.
      }
      found.push({ pid, ns });
      queue.push(pid);
    }
  }
  return found;
}

/** The host pids of the shapes, from what the command wrote (namespace pids on Linux). */
function hostPidsOf(
  written: Record<(typeof SHAPES)[number], number>,
  appServerPid: number | undefined
): Record<(typeof SHAPES)[number], number> {
  if (process.platform !== 'linux' || appServerPid === undefined) return written;
  const tree = descendantsWithNsPids(appServerPid);
  const nested = tree.filter((proc) => proc.ns.length > 1);
  const mapped = Object.fromEntries(
    SHAPES.map((s) => [s, nested.find((proc) => proc.ns.at(-1) === written[s])?.pid ?? NaN])
  ) as Record<(typeof SHAPES)[number], number>;
  // The daemon may have left the tree already; every other shape must map.
  const unmapped = SHAPES.filter((s) => s !== 'g4-daemon' && Number.isNaN(mapped[s]));
  expect(unmapped, `written ${JSON.stringify(written)}; tree ${JSON.stringify(tree)}`).toEqual([]);
  return mapped;
}

async function startShapes(
  transport: AppServerCodexTransport,
  pool: CodexAppServerPool,
  sessionId: string,
  dir: string
) {
  fs.mkdirSync(dir, { recursive: true });
  scripted.push(call(shapesCommand(dir)), text('started it'));
  const events: StreamEvent[] = [];
  for await (const event of transport.runTurn(request(sessionId))) events.push(event);
  const startedEvent = events.find((e) => e.type === 'background_task_started');
  expect(startedEvent, JSON.stringify(events).slice(0, 2000)).toBeDefined();
  const deadline = Date.now() + 10_000;
  while (SHAPES.some((s) => !fs.existsSync(path.join(dir, s))) && Date.now() < deadline)
    await new Promise((r) => setTimeout(r, 100));
  const written = Object.fromEntries(
    SHAPES.map((s) => [s, Number(fs.readFileSync(path.join(dir, s), 'utf8').trim())])
  ) as Record<(typeof SHAPES)[number], number>;
  const pids = hostPidsOf(written, pool.list()[0]?.pid);
  started.push(...Object.values(pids).filter((pid) => !Number.isNaN(pid)));
  for (const s of SHAPES) {
    if (s !== 'g4-daemon' || !Number.isNaN(pids[s]))
      expect(alive(pids[s]), `${s} alive before`).toBe(true);
  }
  return { pids, taskId: (startedEvent!.data as { taskId: string }).taskId };
}

/** After an ending and a settle, which of the shapes still run. */
async function survivorsAfter(pids: Record<string, number>): Promise<string[]> {
  await new Promise((r) => setTimeout(r, 3_000));
  return SHAPES.filter((s) => s !== 'g4-daemon' && alive(pids[s]!));
}

const suite = describe.skipIf(BINARY === null);

suite('Codex background commands end with every DorkOS ending (DOR-3844)', () => {
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (req.url?.startsWith('/v1/responses')) {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(scripted.shift() ?? text('pong'));
          return;
        }
        if (req.url?.startsWith('/mcp')) {
          const message = JSON.parse(body || '{}') as { id?: number; method?: string };
          if (message.id === undefined) return void res.writeHead(202).end();
          const result =
            message.method === 'initialize'
              ? {
                  protocolVersion: '2025-06-18',
                  capabilities: { tools: {} },
                  serverInfo: { name: 'fake', version: '0' },
                }
              : message.method === 'tools/list'
                ? { tools: [] }
                : {};
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
          return;
        }
        res.writeHead(404).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await principals.initializeBoot();
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-endings-')));
    codexHome = path.join(root, 'codex-home');
    for (const f of [codexHome, 'claude-account', 'project', 'home', 'data'])
      fs.mkdirSync(path.isAbsolute(f) ? f : path.join(root, f), { recursive: true });
    fs.writeFileSync(
      path.join(codexHome, 'config.toml'),
      [
        'model_provider = "fake"',
        'cli_auth_credentials_store = "file"',
        'mcp_oauth_credentials_store = "file"',
        'features.plugins = false',
        '[model_providers.fake]',
        'name = "fake"',
        `base_url = "${base}/v1"`,
        'wire_api = "responses"',
        'requires_openai_auth = false',
        'request_max_retries = 0',
        'stream_max_retries = 0',
      ].join('\n') + '\n'
    );
    const policy = request('fixture').tools.filePolicy!;
    completeHostFixture(policy, [
      policy.roots.home,
      policy.roots.data,
      codexHome,
      path.join(root, 'claude-account'),
    ]);
  });

  afterAll(async () => {
    // Only pids this file started, read moments ago, ended by their own pid.
    for (const pid of started) if (alive(pid)) process.kill(pid, 'SIGKILL');
    server?.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 60_000);

  /** A process outside every tree; no ending may touch it. */
  let stranger: ReturnType<typeof spawn>;
  beforeAll(() => {
    stranger = spawn('/bin/sleep', ['605'], { stdio: 'ignore' });
    started.push(stranger.pid!);
  });
  afterEach(() => {
    expect(alive(stranger.pid!), 'a process outside the tree').toBe(true);
  });

  const ENDINGS: Array<{
    name: string;
    ceilingMs?: number;
    end: (t: AppServerCodexTransport, pool: CodexAppServerPool, taskId: string) => Promise<unknown>;
  }> = [
    { name: 'Stop', end: (t, _pool, taskId) => t.stopTask('row', taskId) },
    { name: 'a pause or eviction', end: (t) => t.endSession('row') },
    {
      name: 'the four-hour ceiling',
      ceilingMs: 4_000,
      end: () => new Promise((r) => setTimeout(r, 6_000)),
    },
    { name: 'server shutdown', end: (_t, pool) => pool.shutdown('shutdown') },
    { name: 'authority removal', end: (_t, pool) => pool.shutdown('authority') },
  ];

  it.each(ENDINGS)(
    'ends the command and every grandchild it can see at $name',
    async ({ name, ceilingMs, end }) => {
      const pool = new CodexAppServerPool();
      const transport = makeTransport(pool, ceilingMs);
      const dir = path.join(root, name.replace(/\W+/g, '-'));
      const { pids, taskId } = await startShapes(transport, pool, 'row', dir);
      await end(transport, pool, taskId);
      expect(await survivorsAfter(pids)).toEqual([]);
      await pool.shutdown();
    },
    90_000
  );

  it('leaves running work running at reclaim (reapSession) and at the idle reap', async () => {
    const pool = new CodexAppServerPool({ timing: { idleMs: 0 } });
    const transport = makeTransport(pool);
    const { pids } = await startShapes(transport, pool, 'row', path.join(root, 'reclaim'));
    await transport.reapSession('row');
    await pool.reapOnce();
    expect(await survivorsAfter(pids)).toEqual(SHAPES.filter((s) => s !== 'g4-daemon'));
    expect(transport.holdsBackgroundWork('row')).toBe(true);
    expect(pool.list()).toHaveLength(1);
    await pool.shutdown();
    expect(await survivorsAfter(pids)).toEqual([]);
  }, 90_000);
});
