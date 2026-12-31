/**
 * @vitest-environment node
 *
 * Exercise the actual session rules on the pinned OpenCode. A personal agent
 * setting conflicts with the session's asks. The model only requests a write
 * in the disposable workspace, and the person declines it.
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, matchesGlob } from 'node:path';
import { z } from 'zod';
import type { AddressInfo } from 'node:net';
import { expect, inject, it, vi } from 'vitest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import type { StreamEvent } from '@dorkos/shared/types';
import { throughTestSeam } from '../../../../__tests__/setup/turn-rules-wiring.js';
import { createPinnedManagerCustody } from './pinned-manager-custody.js';
import { OFFLINE_PROXY_ENV, pinnedOpenCode } from './pinned-opencode.js';
import { unwrap } from '../sessions/session-mapper.js';
import type { OpenCodeServerManager } from '../server-manager.js';

// The v1 SDK types predate the ordered lists returned by the pinned server.
// Require a final blanket rule. Even one later exception for a specific target
// invalidates this fixture's claim, including a rule with a wildcard key.
const nativeRules = z.object({
  permission: z.array(
    z.object({ permission: z.string(), pattern: z.string(), action: z.string() })
  ),
});
function expectLastRule(subject: unknown, key: string, action: string) {
  const { permission } = nativeRules.parse(subject);
  expect([...permission].reverse().find((rule) => matchesGlob(key, rule.permission))).toEqual({
    permission: key,
    pattern: '*',
    action,
  });
}

const binary = pinnedOpenCode();
let sent = false;
const command = 'touch fixture-marker';
const model = listeningServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404).end();
    return;
  }
  let raw = '';
  req.setEncoding('utf8').on('data', (part) => {
    raw += part;
  });
  req.on('end', () => {
    const body = JSON.parse(raw) as { tools?: unknown[]; messages?: Array<{ role: string }> };
    const tool = !sent && body.tools?.length && body.messages?.at(-1)?.role === 'user';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta: object, finish_reason: string | null) => {
      const chunk = {
        id: 'fixture',
        object: 'chat.completion.chunk',
        created: 0,
        model: 'x',
        choices: [{ index: 0, delta, finish_reason }],
      };
      res.write('data: ' + JSON.stringify(chunk) + '\n\n');
    };
    if (tool) {
      sent = true;
      const args = JSON.stringify({ command, description: 'Create the marker' });
      send(
        {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'call_fixture',
              type: 'function',
              function: { name: 'bash', arguments: args },
            },
          ],
        },
        null
      );
    } else {
      send({ role: 'assistant', content: 'done' }, null);
    }
    send({}, tool ? 'tool_calls' : 'stop');
    res.end('data: [DONE]\n\n');
  });
});

it.skipIf(!binary)(
  'retains an approval and explains the helper restriction on the native session',
  async ({ signal }) => {
    const custody = createPinnedManagerCustody(inject('openCodeCustody'), signal);
    const root = await realpath(await mkdtemp(join(tmpdir(), 'oc-session-rules-')));
    const workspace = join(root, 'project');
    let manager: OpenCodeServerManager | undefined;
    try {
      const directories: Record<string, string> = {};
      for (const [key, folder] of Object.entries({
        HOME: 'home',
        DORK_HOME: 'dork',
        XDG_CONFIG_HOME: 'config',
        XDG_DATA_HOME: 'data',
        XDG_CACHE_HOME: 'cache',
        XDG_STATE_HOME: 'state',
        TMPDIR: 'temp',
        TMP: 'temp',
        TEMP: 'temp',
      })) {
        await mkdir(join(root, folder), { recursive: true, mode: 0o700 });
        directories[key] = join(root, folder);
        vi.stubEnv(key, directories[key]);
      }
      for (const [key, value] of Object.entries(OFFLINE_PROXY_ENV)) vi.stubEnv(key, value);
      for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY'])
        vi.stubEnv(key, undefined);
      vi.stubEnv('OPENCODE_DISABLE_MODELS_FETCH', '1');
      vi.stubEnv('OPENCODE_DISABLE_AUTOUPDATE', '1');
      await mkdir(join(workspace, '.git'), { recursive: true });
      await mkdir(join(root, 'config', 'opencode'));
      const { port } = model.address() as AddressInfo;
      // Use an isolated user setting. A project file is intentionally ignored by the managed server.
      await writeFile(
        join(root, 'config', 'opencode', 'opencode.json'),
        JSON.stringify({
          enabled_providers: ['fixture'],
          model: 'fixture/x',
          small_model: 'fixture/x',
          agent: { build: { permission: { bash: 'allow' } } },
          provider: {
            fixture: {
              npm: '@ai-sdk/openai-compatible',
              options: { baseURL: 'http://127.0.0.1:' + port + '/v1', apiKey: 'fixture-only' },
              models: { x: { name: 'x', tool_call: true } },
            },
          },
        })
      );
      await writeFile(
        join(root, 'dork', 'config.json'),
        JSON.stringify({
          runtimes: {
            default: 'opencode',
            opencode: { enabled: true, binaryPath: binary, port: 0 },
          },
        })
      );
      (await import('../../../core/config-manager.js')).initConfigManager(join(root, 'dork'));
      const { OpenCodeServerManager } = await import('../server-manager.js');
      const { OpenCodeRuntime } = await import('../opencode-runtime.js');
      manager = new OpenCodeServerManager({
        runsOnCredits: () => false,
        custody: {
          start(request, owner) {
            const {
              OPENCODE_CONFIG_CONTENT,
              OPENCODE_DISABLE_PROJECT_CONFIG,
              OPENCODE_SERVER_PASSWORD,
            } = request.env;
            return custody.port.start(
              {
                ...request,
                cwd: workspace,
                env: {
                  ...OFFLINE_PROXY_ENV,
                  PATH: '/usr/bin:/bin',
                  ...directories,
                  OPENCODE_DISABLE_AUTOUPDATE: '1',
                  OPENCODE_DISABLE_MODELS_FETCH: '1',
                  // Prevent package setup from waiting on the deliberately unreachable proxy.
                  npm_config_offline: 'true',
                  OPENCODE_CONFIG_CONTENT,
                  OPENCODE_DISABLE_PROJECT_CONFIG,
                  OPENCODE_SERVER_PASSWORD,
                },
              },
              owner
            );
          },
        },
      });
      const runtime = new OpenCodeRuntime({ provider: manager });
      sent = false;
      const id = 'session-rules-fixture';
      runtime.ensureSession(id, { permissionMode: 'default', cwd: workspace });
      const events: StreamEvent[] = [];
      for await (const event of throughTestSeam(runtime).sendMessage(id, 'Create the marker', {
        cwd: workspace,
      })) {
        events.push(event);
        if (event.type === 'approval_required')
          runtime.approveTool(id, (event.data as { toolCallId: string }).toolCallId, false);
      }
      expect(sent).toBe(true);
      expect(events.filter((event) => event.type === 'done')).toHaveLength(1);
      expect(events.filter((e) => e.type === 'approval_required')).toMatchObject([
        { data: { toolName: 'bash' } },
      ]);
      expect(events.filter((e) => e.type === 'opencode_helpers_off')).toEqual([
        { type: 'opencode_helpers_off', data: {} },
      ]);
      expect(existsSync(join(workspace, 'fixture-marker'))).toBe(false);
      const client = await manager.getClient(workspace);
      const query = { directory: workspace };
      const agents = unwrap(await client.app.agents({ query, signal }), 'app.agents');
      expectLastRule(
        agents.find((agent) => agent.name === 'build'),
        'bash',
        'allow'
      );
      const sessions = unwrap(await client.session.list({ query, signal }), 'session.list');
      expect(sessions).toHaveLength(1);
      const session = unwrap(
        await client.session.get({ path: { id: sessions[0]!.id }, query, signal }),
        'session.get'
      );
      expectLastRule(session, 'bash', 'ask');
      expectLastRule(session, 'task', 'deny');
    } finally {
      try {
        await manager?.shutdown();
        const report = custody.report();
        expect(report.failures).toEqual([]);
        expect(report.retain).toBe(false);
        await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } finally {
        vi.unstubAllEnvs();
      }
    }
  },
  90000
);
