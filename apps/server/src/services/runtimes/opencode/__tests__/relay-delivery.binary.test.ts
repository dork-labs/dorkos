/** @vitest-environment node */
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import type { RelayAdapter, RelayPublisher } from '@dorkos/relay';
import type { RelayEnvelope } from '@dorkos/shared/relay-schemas';
import type { OpenCodeServerManager } from '../server-manager.js';
import type { OpenCodeSessionMap } from '../sessions/session-map.js';
import type { RelayPort } from '../../../relay/__tests__/relay-port-harness.js';
import type { TraceStore } from '../../../relay/trace-store.js';
import { createPinnedManagerCustody } from './pinned-manager-custody.js';
import { OFFLINE_PROXY_ENV, pinnedOpenCode } from './pinned-opencode.js';
import { registerWithTestRunIds } from '../../../../__tests__/setup/turn-rules-wiring.js';

const BINARY = pinnedOpenCode();
const TARGET = '01JRZ7AGENTDR1627000000000';
const SUBJECT = `relay.agent.alder.${TARGET}`;
const SENDER = '01JRZ7SENDERAGENT000000000';
const FROM = `relay.agent.briar.${SENDER}`;
const INBOX = `relay.inbox.${SENDER}`;
const MESSAGE = 'Record the cedar fixture message.';
const ANSWER = 'Cedar fixture recorded.';

interface RequestMessage {
  role: string;
  content: string | { type: string; text?: string }[];
}

function chunk(delta: object, finish: 'stop' | null = null): string {
  const body = {
    id: 'fixture-relay',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'x',
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
  return `data: ${JSON.stringify(body)}\n\n`;
}

async function startModel() {
  const prompts: string[] = [];
  const failures: string[] = [];
  async function answer(req: http.IncomingMessage, res: http.ServerResponse) {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      throw new Error('Unexpected fixture model route.');
    }
    let body = '';
    for await (const part of req) {
      body += part;
      if (Buffer.byteLength(body) > 512 * 1024) throw new Error('Fixture request is too large.');
    }
    const { messages, tools } = JSON.parse(body) as {
      messages: RequestMessage[];
      tools?: unknown[];
    };
    const message = messages.at(-1);
    if (
      !tools?.length ||
      message?.role !== 'user' ||
      messages.some(({ role }) => role === 'tool')
    ) {
      throw new Error('Expected the ordinary text-only Relay request.');
    }
    prompts.push(
      typeof message.content === 'string'
        ? message.content
        : message.content
            .filter(({ type }) => type === 'text')
            .map(({ text: part }) => part)
            .join('')
    );
    if (prompts.length !== 1) throw new Error('Unexpected additional Relay turn.');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(chunk({ role: 'assistant', content: ANSWER }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  }
  const server = http.createServer((req, res) => {
    void answer(req, res).catch(() => {
      failures.push('The script rejected a model request.');
      res.writeHead(400).end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    prompts,
    failures,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}

describe.skipIf(BINARY === null)('registered Relay delivery on native OpenCode', () => {
  const owner = new AbortController();
  const publish = vi.fn<RelayPublisher['publish']>().mockResolvedValue({
    messageId: 'fixture-reply',
    deliveredTo: 1,
  });
  let root: string | undefined;
  let home: string;
  let model: Awaited<ReturnType<typeof startModel>> | undefined;
  let manager: OpenCodeServerManager | undefined;
  let adapter: RelayAdapter | undefined;
  let custody: ReturnType<typeof createPinnedManagerCustody> | undefined;
  let port: RelayPort | undefined;
  let uninstallPort: (() => void) | undefined;
  let uninstallReads: (() => void) | undefined;
  let sessionMap: OpenCodeSessionMap;
  let traceStore: TraceStore;
  let defaultRuntime: InstanceType<(typeof import('@dorkos/test-utils'))['FakeAgentRuntime']>;
  let registry: (typeof import('../../../core/runtime-registry.js'))['runtimeRegistry'];

  beforeAll(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'opencode-native-relay-')));
    home = path.join(root, 'alder');
    const dorkHome = path.join(root, 'dork');
    const config = path.join(root, 'config');
    for (const dir of [home, dorkHome, path.join(config, 'opencode')]) {
      await fs.mkdir(dir, { recursive: true });
    }
    model = await startModel();
    await fs.writeFile(
      path.join(config, 'opencode', 'opencode.json'),
      JSON.stringify({
        autoupdate: false,
        enabled_providers: ['fake'],
        model: 'fake/x',
        small_model: 'fake/x',
        // This receipt counts exactly one model response, independent of auto-titles.
        agent: { title: { disable: true } },
        provider: {
          fake: {
            npm: '@ai-sdk/openai-compatible',
            options: { baseURL: model.url, apiKey: 'fixture-loopback-only' },
            models: { x: { name: 'x', tool_call: true } },
          },
        },
      })
    );
    for (const [name, value] of Object.entries({
      ...OFFLINE_PROXY_ENV,
      HOME: path.join(root, 'home'),
      CLAUDE_CONFIG_DIR: path.join(root, 'claude'),
      XDG_CONFIG_HOME: config,
      XDG_DATA_HOME: path.join(root, 'data'),
      XDG_CACHE_HOME: path.join(root, 'cache'),
      XDG_STATE_HOME: path.join(root, 'state'),
      DORK_HOME: dorkHome,
      DORKOS_TEST_RUNTIME: 'true',
      DORKOS_CLOUD_CREDITS: '0',
      NODE_USE_ENV_PROXY: '1',
      OPENCODE_DISABLE_MODELS_FETCH: '1',
      OPENCODE_DISABLE_AUTOUPDATE: '1',
      OPENAI_API_KEY: undefined,
      ANTHROPIC_API_KEY: undefined,
      ANTHROPIC_AUTH_TOKEN: undefined,
      CLAUDE_CODE_OAUTH_TOKEN: undefined,
      OPENROUTER_API_KEY: undefined,
      CODEX_API_KEY: undefined,
      OPENCODE_CONFIG: undefined,
      OPENCODE_CONFIG_DIR: undefined,
    })) {
      vi.stubEnv(name, value);
    }
    await fs.writeFile(
      path.join(dorkHome, 'config.json'),
      JSON.stringify({
        runtimes: {
          default: 'claude-code',
          opencode: { enabled: true, binaryPath: BINARY, port: 0, defaultModel: 'fake/x' },
        },
      })
    );
    (await import('../../../core/config-manager.js')).initConfigManager(dorkHome);
    // Boot loads the permission gate before any turn; an agent's defaults are
    // refused until it has (T17c, fail closed).
    await import('../../../core/capabilities/permission-enforcement.js');
    const fixture = await import('../../../relay/__tests__/relay-port-harness.js');
    uninstallPort = fixture.uninstallRelayPort;
    port = await fixture.installRelayPort({ boundary: root });
    port.standAgent(home, TARGET);
    port.standAgent(path.join(root, 'briar'), SENDER);
    const manifest = path.join(home, '.dork', 'agent.json');
    const registered = JSON.parse(await fs.readFile(manifest, 'utf8')) as object;
    await fs.writeFile(manifest, JSON.stringify({ ...registered, runtime: 'opencode' }));
    registry = (await import('../../../core/runtime-registry.js')).runtimeRegistry;
    // The relay asks the computer which runtime an agent runs on (T17c), as boot wires it.
    const reads = await import('../../../runs/__tests__/computer-reads.fixture.js');
    reads.installReads(reads.realComputerReads());
    uninstallReads = () => reads.installReads(undefined);

    const { OpenCodeServerManager } = await import('../server-manager.js');
    const { OpenCodeRuntime } = await import('../opencode-runtime.js');
    const { OpenCodeSessionMap } = await import('../sessions/session-map.js');
    custody = createPinnedManagerCustody(inject('openCodeCustody'), owner.signal);
    manager = new OpenCodeServerManager({ custody: custody.port });
    sessionMap = new OpenCodeSessionMap(port.db);
    const runtime = new OpenCodeRuntime({ provider: manager, sessionMap });
    runtime.setSessionSettings(registry);
    const { FakeAgentRuntime } = await import('@dorkos/test-utils');
    defaultRuntime = new FakeAgentRuntime('claude-code');
    registerWithTestRunIds(registry, defaultRuntime);
    registerWithTestRunIds(registry, runtime);
    registry.setDefault('claude-code');

    const { createAdapter } = await import('../../../relay/adapter-factory.js');
    const { TraceStore } = await import('../../../relay/trace-store.js');
    traceStore = new TraceStore(port.db);
    vi.spyOn(traceStore, 'insertSpan');
    const sessions = new Map<string, string>();
    adapter =
      (await createAdapter(
        { id: 'claude-code', type: 'claude-code', enabled: true, builtin: true, config: {} },
        {
          agentRuntimes: new Map<string, typeof defaultRuntime | typeof runtime>([
            ['claude-code', defaultRuntime],
            ['opencode', runtime],
          ]),
          traceStore,
          agentSessionStore: {
            get: (key) => sessions.get(key),
            set: (key, value) => void sessions.set(key, value),
          },
          approvalAuthorizer: () => false,
        },
        path.join(dorkHome, 'adapters.json')
      )) ?? undefined;
    if (!adapter) throw new Error('The Relay adapter was not created.');
    await adapter.start({ publish, onSignal: () => () => {}, subscribe: () => () => {} });
  }, 120_000);

  afterAll(async () => {
    const cleanup = await Promise.allSettled([
      adapter?.stop(),
      manager?.shutdown(),
      model?.close(),
    ]);
    const proof = custody?.report();
    owner.abort();
    uninstallPort?.();
    uninstallReads?.();
    port?.db.$client.close();
    vi.unstubAllEnvs();
    const failures = [
      ...cleanup.flatMap((entry) => (entry.status === 'rejected' ? [entry.reason] : [])),
      ...(proof?.failures ?? []),
    ];
    if (root && cleanup[1].status === 'fulfilled' && !proof?.retain) {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10 });
    }
    if (failures.length) throw new AggregateError(failures, 'Native Relay cleanup was incomplete.');
  }, 120_000);

  it('delivers one agent message to its registered OpenCode runtime and returns one final reply', async () => {
    const runPort = port;
    if (!adapter || !runPort || !model) throw new Error('The native Relay fixture did not start.');
    const envelope: RelayEnvelope = {
      id: '01JRZ7RELAYER1627000000000',
      subject: SUBJECT,
      from: FROM,
      replyTo: INBOX,
      budget: {
        hopCount: 1,
        maxHops: 5,
        ancestorChain: [],
        ttl: Date.now() + 150_000,
        callBudgetRemaining: 10,
      },
      createdAt: new Date().toISOString(),
      payload: { content: MESSAGE },
    };
    expect(registry.getDefaultType()).toBe('claude-code');
    const delivery = await adapter.deliver(SUBJECT, envelope, {
      agent: { directory: home, runtime: 'claude-code' },
    });
    expect(delivery.success).toBe(true);
    expect(model.failures).toEqual([]);
    expect(model.prompts).toEqual([expect.stringContaining(MESSAGE)]);
    expect(defaultRuntime.sendMessage).not.toHaveBeenCalled();
    expect(await registry.resolveSessionRuntime(TARGET)).toEqual({
      bound: true,
      type: 'opencode',
    });
    expect(sessionMap.readBinding(TARGET)?.ocSessionId).toMatch(/^ses_/);
    expect(traceStore.insertSpan).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        messageId: envelope.id,
        fromEndpoint: FROM,
        toEndpoint: `agent:${TARGET}/${TARGET}`,
      })
    );
    expect(traceStore.getSpanByMessageId(envelope.id)).toMatchObject({
      subject: SUBJECT,
      status: 'delivered',
      processedAt: expect.any(String),
      errorMessage: null,
    });
    await vi.waitFor(() => {
      // A Mesh subject identifies the chat and manifest. No distinct agent was delegated.
      const runs = runPort.runsOf(TARGET);
      expect(runs).toEqual([
        expect.objectContaining({
          sessionId: TARGET,
          agentId: null,
          origin: { kind: 'agent-dm' },
          runtime: 'opencode',
          ending: 'completed',
          waitingOnPerson: false,
        }),
      ]);
      expect(runs[0]?.runtimeTurnRef).toBeGreaterThan(0);
    });
    const replies = publish.mock.calls.filter(
      ([, value]) =>
        typeof value === 'object' &&
        value !== null &&
        'type' in value &&
        value.type === 'agent_result'
    );
    expect(replies).toEqual([
      [
        INBOX,
        { type: 'agent_result', text: ANSWER, done: true },
        expect.objectContaining({ from: `agent:${TARGET}` }),
      ],
    ]);
  }, 150_000);
});
