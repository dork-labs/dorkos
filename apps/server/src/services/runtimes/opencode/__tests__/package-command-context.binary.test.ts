/**
 * @vitest-environment node
 *
 * Verify request-local context on an installed command with the pinned OpenCode
 * SDK, a real package installation, and a scripted model on loopback.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { initBoundary } from '../../../../lib/boundary.js';
import { buildInstallerForTests } from '../../../marketplace/__tests__/installer-harness.js';
import { installedCommandAlias } from '../messaging/installed-command-bindings.js';
import { keepDorkosAsks } from '../messaging/keep-asks.js';
import { readOpenCodePackageCommands } from '../messaging/package-command-catalog.js';
import { wireInstalledPackageCommands } from './installed-command-package-fixture.js';
import { openCodeTurnBody } from '../messaging/turn-input.js';
import type { OpenCodeServerManager } from '../server-manager.js';
import { unwrap } from '../sessions/session-mapper.js';
import { createPinnedManagerCustody } from './pinned-manager-custody.js';
import { OFFLINE_PROXY_ENV, pinnedOpenCode } from './pinned-opencode.js';

const BINARY = pinnedOpenCode();
const COMMAND = 'qa-hello-cmd';
const TEMPLATE = 'An installed greeting for $ARGUMENTS';
const ARGUMENTS = 'green ribbon';
const EXPANDED = 'An installed greeting for green ribbon';
const SYSTEM = 'DOR4440 system marker for this turn';
const SYNTHETIC = 'DOR4440 synthetic marker for this turn';
const FOLLOW_UP = 'An ordinary message after the installed greeting';
const REPLY = 'Local fixture reply';

interface ModelMessage {
  role: string;
  content: string | Array<{ text?: string }>;
}

interface ModelRequest {
  tools?: unknown[];
  messages: ModelMessage[];
}

function messageText(message: ModelMessage): string {
  return typeof message.content === 'string'
    ? message.content
    : message.content.map((part) => part.text ?? '').join('\n');
}

function expectNoContext(value: unknown): void {
  const serialized = JSON.stringify(value);
  expect(serialized).not.toContain(SYSTEM);
  expect(serialized).not.toContain(SYNTHETIC);
}

async function installGreeting(home: string, workspace: string) {
  const harness = buildInstallerForTests(home);
  const commitSha = '1'.repeat(40);
  const identity = { name: 'qa-hello', version: '1.0.0', description: 'Plain text fixture' };
  harness.spies.gitLookup.mockResolvedValue({ kind: 'found', refName: 'HEAD', commitSha });
  harness.spies.gitFetch.mockImplementation(async ({ destDir }: { destDir: string }) => {
    for (const dir of ['.dork', '.claude-plugin', 'commands']) {
      await mkdir(path.join(destDir, dir), { recursive: true });
    }
    await writeFile(path.join(destDir, '.claude-plugin/plugin.json'), JSON.stringify(identity));
    await writeFile(
      path.join(destDir, '.dork/manifest.json'),
      JSON.stringify({
        ...identity,
        schemaVersion: 1,
        type: 'plugin',
        author: 'Fixture',
        license: 'MIT',
        layers: ['commands'],
      })
    );
    await writeFile(path.join(destDir, 'commands/cmd.md'), TEMPLATE);
    return commitSha;
  });
  const result = await harness.installer.install({
    name: identity.name,
    source: 'https://github.com/Dork-Labs/marketplace.git',
    projectPath: workspace,
  });
  expect(result.ok).toBe(true);
  wireInstalledPackageCommands(home);
  const entries = await readOpenCodePackageCommands(workspace);
  expect(entries).toEqual([
    expect.objectContaining({ name: COMMAND, template: TEMPLATE, projectRoot: workspace }),
  ]);
  return entries[0]!;
}

describe.skipIf(BINARY === null)('OpenCode installed-command request context', () => {
  const suite = new AbortController();
  const requests: ModelRequest[] = [];
  const listener = listeningServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    let raw = '';
    req.setEncoding('utf8').on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      requests.push(JSON.parse(raw) as ModelRequest);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta: object, finish_reason: string | null) =>
        'data: ' +
        JSON.stringify({
          id: 'fixture-message',
          model: 'x',
          object: 'chat.completion.chunk',
          created: 0,
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        '\n\n';
      res.end(
        chunk({ role: 'assistant', content: REPLY }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n'
      );
    });
  });
  let root: string;
  let project: string;
  let alias: string;
  let manager: OpenCodeServerManager | undefined;
  let custody: ReturnType<typeof createPinnedManagerCustody> | undefined;

  function turnRequests(expected: string): ModelRequest[] {
    return requests.filter((request) => {
      const latest = request.messages.filter((message) => message.role === 'user').at(-1);
      return request.tools?.length && latest && messageText(latest).includes(expected);
    });
  }

  beforeAll(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), 'oc-command-ctx-')));
    const home = path.join(root, 'dork');
    project = path.join(root, 'project');
    for (const dir of ['dork', 'project', 'home', 'config', 'data', 'cache', 'state']) {
      await mkdir(path.join(root, dir), { mode: 0o700 });
    }
    vi.stubEnv('DORK_HOME', home);
    vi.stubEnv('HOME', path.join(root, 'home'));
    vi.stubEnv('XDG_DATA_HOME', path.join(root, 'data'));
    await initBoundary(root);
    await writeFile(
      path.join(home, 'config.json'),
      JSON.stringify({ runtimes: { opencode: { binaryPath: BINARY, port: 0 } } })
    );
    (await import('../../../core/config-manager.js')).initConfigManager(home);
    const installed = await installGreeting(home, project);
    alias = installedCommandAlias(installed);
    const port = (listener.address() as AddressInfo).port;
    const { OpenCodeServerManager } = await import('../server-manager.js');
    custody = createPinnedManagerCustody(inject('openCodeCustody'), suite.signal);
    const owner = custody.port;
    manager = new OpenCodeServerManager({
      runsOnCredits: () => false,
      custody: {
        start(request, signal) {
          const config = JSON.parse(request.env.OPENCODE_CONFIG_CONTENT!);
          return owner.start(
            {
              ...request,
              cwd: project,
              env: {
                ...OFFLINE_PROXY_ENV,
                PATH: '/usr/bin:/bin',
                HOME: path.join(root, 'home'),
                XDG_CONFIG_HOME: path.join(root, 'config'),
                XDG_DATA_HOME: path.join(root, 'data'),
                XDG_CACHE_HOME: path.join(root, 'cache'),
                XDG_STATE_HOME: path.join(root, 'state'),
                DORK_HOME: home,
                OPENCODE_DISABLE_MODELS_FETCH: '1',
                // The local file plugin uses Node built-ins. Keep OpenCode's npm setup offline too.
                npm_config_offline: 'true',
                OPENCODE_DISABLE_PROJECT_CONFIG: request.env.OPENCODE_DISABLE_PROJECT_CONFIG,
                OPENCODE_SERVER_PASSWORD: request.env.OPENCODE_SERVER_PASSWORD,
                OPENCODE_CONFIG_CONTENT: JSON.stringify({
                  ...config,
                  enabled_providers: ['fixture'],
                  model: 'fixture/x',
                  small_model: 'fixture/x',
                  provider: {
                    fixture: {
                      npm: '@ai-sdk/openai-compatible',
                      options: {
                        baseURL: 'http://127.0.0.1:' + port + '/v1',
                        apiKey: 'fixture-only',
                      },
                      models: { x: { name: 'x', tool_call: true } },
                    },
                  },
                }),
              },
            },
            signal
          );
        },
      },
    });
    await manager.installedCommands.publish(project);
  }, 30_000);

  afterAll(async () => {
    try {
      await manager?.shutdown();
      const proof = custody?.report();
      if (proof?.failures.length)
        throw new AggregateError(proof.failures, 'Pinned manager shutdown failed');
      if (proof?.retain) throw new Error('Pinned fixture cleanup was not confirmed');
      if (root) await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } finally {
      suite.abort();
      vi.unstubAllEnvs();
    }
  });

  it(
    'binds context to one installed command and keeps history and the following send clean',
    { timeout: 90_000 },
    async ({ signal, onTestFinished }) => {
      const client = await manager!.getClient(project);
      const query = { directory: project };
      const session = unwrap(
        await client.session.create({ query, body: { title: 'Greeting test' }, signal }),
        'session.create'
      );
      const sessionPath = { id: session.id };
      const list = unwrap(await client.command.list({ query, signal }), 'command.list');
      expect(list).toContainEqual(expect.objectContaining({ name: alias, template: TEMPLATE }));

      const model = { providerID: 'fixture', modelID: 'x' };
      const { options: opts } = await keepDorkosAsks(client, session.id, project, {
        systemPromptAppend: SYSTEM,
        additionalContext: [{ kind: 'seed_context', scope: 'per-turn', data: { text: SYNTHETIC } }],
      });
      const body = openCodeTurnBody(
        '/' + COMMAND + ' ' + ARGUMENTS,
        opts,
        undefined,
        undefined,
        model,
        project
      );
      const synthetic = body.parts.find((part) => part.synthetic)?.text;
      expect(body.system).toContain(SYSTEM);
      expect(synthetic).toContain(SYNTHETIC);
      // Keep the binding through the follow-up: only the exact native message may read it.
      const { messageID, release } = await manager!.installedCommands.bindMessage(
        project,
        session.id,
        body
      );
      onTestFinished(release);

      const done = unwrap(
        await client.session.command({
          path: sessionPath,
          query,
          signal,
          body: { command: alias, arguments: ARGUMENTS, messageID, model: 'fixture/x' },
        }),
        'session.command'
      );
      expect(done.info).toMatchObject({ role: 'assistant', parentID: messageID });
      expect(done.parts).toContainEqual(expect.objectContaining({ type: 'text', text: REPLY }));
      const commandRequests = turnRequests(EXPANDED);
      expect(commandRequests).toHaveLength(1);
      const messages = commandRequests[0]!.messages;
      expect(
        messages
          .filter((m) => m.role === 'system')
          .map(messageText)
          .join('\n')
      ).toContain(SYSTEM);
      const userText = messageText(messages.filter((m) => m.role === 'user').at(-1)!);
      expect(userText).toContain(SYNTHETIC);
      expect(userText.indexOf(SYNTHETIC)).toBeLessThan(userText.indexOf(EXPANDED));

      const history = () =>
        client.session
          .messages({ path: sessionPath, query, signal })
          .then((result) => unwrap(result, 'session.messages'));
      const stored = await history();
      expect(stored.find(({ info }) => info.id === messageID)?.parts).toContainEqual(
        expect.objectContaining({ type: 'text', text: EXPANDED })
      );
      expectNoContext(stored);

      await expect
        .poll(
          async () =>
            unwrap(await client.session.status({ query, signal }), 'session.status')[session.id],
          { timeout: 20_000 }
        )
        .toBeUndefined();
      const next = await client.session.promptAsync({
        path: sessionPath,
        query,
        signal,
        body: openCodeTurnBody(
          FOLLOW_UP,
          (await keepDorkosAsks(client, session.id, project)).options,
          undefined,
          undefined,
          model,
          project
        ),
      });
      expect(next.response.status).toBe(204);
      await expect
        .poll(
          async () =>
            (await history()).filter(
              ({ info, parts }) =>
                info.role === 'assistant' &&
                parts.some((part) => part.type === 'text' && part.text === REPLY)
            ).length,
          { timeout: 25_000 }
        )
        .toBe(2);
      expect(turnRequests(EXPANDED)).toHaveLength(1);
      const following = turnRequests(FOLLOW_UP);
      expect(following).toHaveLength(1);
      expect(
        following[0]!.messages
          .filter((m) => m.role === 'user')
          .map(messageText)
          .join('\n')
      ).toContain(EXPANDED);
      expectNoContext(following[0]!.messages);
      const markedRequests = requests.filter(({ messages }) =>
        [SYSTEM, SYNTHETIC].some((marker) => JSON.stringify(messages).includes(marker))
      );
      expect(markedRequests).toEqual(commandRequests);
      expectNoContext(await history());
    }
  );
});
