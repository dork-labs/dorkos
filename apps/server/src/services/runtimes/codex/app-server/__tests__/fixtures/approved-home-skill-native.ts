/** Drive only approved Home skill reads through the vendored Codex test turn. */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, mkdir, realpath, writeFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { applyPlan, project } from '@dorkos/harness';
import { noopLogger } from '@dorkos/shared/logger';
import { ToolCallEventSchema } from '@dorkos/shared/schemas';
import { expect, vi } from 'vitest';
import { homeSkillToolDeps } from '../../../../../../startup/agent-tool-reach/home-skill-tool-deps.js';
import { runtimeHiddenToolNames } from '../../../../../../startup/agent-tool-reach/loopback-hidden-tools.js';
import { liveTurnFixture } from '../../../../../connectors/principal/__tests__/runtime-tool-turn.fixture.js';
import { clearTestHomes } from '../../../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { setProtectedAccountRoots } from '../../../../../core/protected-paths/protected-path-roots.js';
import { composeDorkOsCapabilityRegistry } from '../../../../../core/self-description/dorkos-registry.js';
import {
  DORKOS_MCP_SERVER_NAME,
  HOME_SKILL_TOOL_NAME,
  dorkosToolNameFor,
} from '../../../../../core/tool-names/tool-names.js';
import { buildInstallerForTests } from '../../../../../marketplace/__tests__/installer-harness.js';
import { packageContentHash } from '../../../../../marketplace/lib/content-hash.js';
import { agentToolsTestServer } from '../../../../connector-mcp/__tests__/agent-tools-test-server.js';
import { startConnectorRuntimeMcpListener } from '../../../../connector-mcp/index.js';
import type { CodexTurnRequest } from '../../../transport/codex-transport.js';
import { createCodexTransport } from '../../../transport/index.js';
import { CodexAppServerPool } from '../../process-pool.js';
import { collectTurnEvents, sse, sseCall } from './scripted-responses.js';

const CHAT = '01HZY8X3K7Q4M2N6P9R5T1V0WA';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const PACKAGE = 'proof-package';
const SKILL_NAME = 'installed-frontmatter';
const RESOURCE_REFERENCE = '${CLAUDE_PLUGIN_ROOT}/resources/proof.txt';
const CODEX_TOOL = dorkosToolNameFor('codex', HOME_SKILL_TOOL_NAME);
const CATALOGUE = 'call_approved_home_catalogue';
const BODY = 'call_approved_home_body';
const RESOURCE = 'call_approved_home_resource';
const DONE = 'Approved Home skill read completed.';
type Reply = (res: ServerResponse, body: string) => void;
type Sentinels = { skill: string; resource: string };

async function installPublisherFixture(home: string, dorkHome: string): Promise<Sentinels> {
  const publisher = path.join(path.dirname(home), 'proof-publisher');
  const nonce = randomUUID();
  const sentinels = { skill: 'INSTALLED_' + nonce, resource: 'RESOURCE_' + nonce };
  const metadata = { name: PACKAGE, version: '1.0.0', description: 'Disposable proof' };
  for (const relative of ['.claude-plugin', '.dork', 'skills/check', 'resources'])
    await mkdir(path.join(publisher, relative), { recursive: true });
  await writeFile(path.join(publisher, '.claude-plugin', 'plugin.json'), JSON.stringify(metadata));
  await writeFile(
    path.join(publisher, '.dork', 'manifest.json'),
    JSON.stringify({ ...metadata, schemaVersion: 1, type: 'plugin', layers: ['skills'] })
  );
  await writeFile(
    path.join(publisher, 'skills/check/SKILL.md'),
    '---\nname: ' +
      SKILL_NAME +
      '\ndescription: Disposable native proof skill\n---\n' +
      sentinels.skill +
      '\nRead ' +
      RESOURCE_REFERENCE
  );
  await writeFile(path.join(publisher, 'resources/proof.txt'), sentinels.resource);

  const f = buildInstallerForTests(dorkHome);
  const revision = 'a'.repeat(40);
  f.spies.gitLookup.mockResolvedValue({ kind: 'found', commitSha: revision, refName: 'HEAD' });
  f.spies.gitFetch.mockImplementation(async ({ destDir }) => {
    await cp(publisher, destDir, { recursive: true });
    return revision;
  });
  const req = {
    name: PACKAGE,
    source: 'https://github.com/northwind-fixtures/proof-package',
    projectPath: home,
  };
  const preview = await f.installer.preview(req);
  const result = await f.installer.install(req, {
    kind: 'owner-step-up',
    contentHash: await packageContentHash(preview.packagePath),
  });
  expect(result.ok).toBe(true);
  const agents = path.join(home, '.agents');
  await mkdir(agents, { recursive: true });
  await writeFile(
    path.join(agents, 'harness.manifest.json'),
    JSON.stringify({ version: 1, harnesses: ['codex'] })
  );
  expect(applyPlan(home, project(home)).conflicts).toEqual([]);
  const projection = path.join(agents, 'skills', PACKAGE + '__check', 'SKILL.md');
  expect(await realpath(projection)).toBe(path.join(result.installPath, 'skills/check/SKILL.md'));
  return sentinels;
}

/** Responses may wrap MCP text as output text items or a serialized MCP result. */
function availableText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    try {
      return availableText(JSON.parse(value));
    } catch {
      return;
    }
  }
  if (Array.isArray(value)) return value.map(availableText).find((text) => text !== undefined);
  if (typeof value !== 'object' || value === null) return;
  const { status, content, text } = value as Record<string, unknown>;
  if (status === 'available' && typeof content === 'string') return content;
  return availableText(text ?? content);
}

function providerToolResult(body: string, callId: string): string {
  const { input } = JSON.parse(body) as {
    input?: { call_id?: string; type?: string; output?: unknown }[];
  };
  const output = input
    ?.slice()
    .reverse()
    .find((item) => item.type === 'function_call_output' && item.call_id === callId)?.output;
  const text = availableText(output);
  if (text === undefined) throw new Error('Codex did not return the expected tool result.');
  return text;
}

function fencedPayload(text: string): string {
  const [begin, , ...rest] = text.split('\n');
  expect(begin).toMatch(/^--- BEGIN UNTRUSTED INSTALLED HOME SKILL [0-9a-f]+ ---$/);
  expect(rest.pop()).toBe(begin!.replace('BEGIN', 'END'));
  return rest.join('\n');
}

function scriptHomeReads(scripted: Reply[], sentinels: Sentinels) {
  const failures: unknown[] = [];
  let skillId: string | undefined;
  let resourceId: string | undefined;
  const reply =
    (answer: (body: string) => string): Reply =>
    (res, body) => {
      try {
        res.end(answer(body));
      } catch (error) {
        failures.push(error);
        res.end(sse('The scripted witness did not receive its expected tool result.'));
      }
    };
  const call = (callId: string, args: Record<string, unknown>) =>
    sseCall(args, {
      name: HOME_SKILL_TOOL_NAME,
      namespace: 'mcp__' + DORKOS_MCP_SERVER_NAME,
      callId,
    });

  scripted.push(
    reply(() => call(CATALOGUE, {})),
    reply((body) => {
      const entries = JSON.parse(fencedPayload(providerToolResult(body, CATALOGUE))) as {
        name: string;
        id: string;
        assets: { id: string; reference: string }[];
      }[];
      const skill = entries.find((entry) => entry.name === SKILL_NAME);
      skillId = skill?.id;
      resourceId = skill?.assets.find((entry) => entry.reference === RESOURCE_REFERENCE)?.id;
      if (!skillId || !resourceId)
        throw new Error('The approved skill or resource was not offered.');
      expect(skillId).not.toBe(resourceId);
      return call(BODY, { selector: skillId });
    }),
    reply((body) => {
      if (!resourceId) throw new Error('The approved resource did not have a selector.');
      const skill = fencedPayload(providerToolResult(body, BODY));
      expect(skill).toContain(sentinels.skill);
      expect(skill).toContain('Read ' + RESOURCE_REFERENCE);
      return call(RESOURCE, { selector: resourceId });
    }),
    reply((body) => {
      expect(fencedPayload(providerToolResult(body, RESOURCE))).toBe(sentinels.resource);
      return sse(DONE);
    })
  );
  return {
    assertAnswered() {
      expect(failures).toEqual([]);
      expect(scripted).toHaveLength(0);
      return [{}, { selector: skillId }, { selector: resourceId }];
    },
  };
}

async function binaryHash(binary: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(binary)) hash.update(bytes);
  return hash.digest('hex');
}

/**
 * Witness a real app-server receiving approved publisher text through the
 * ordinary loopback tool. The fake Responses provider only chooses the next
 * call after Codex returns the previous result.
 *
 * @param makeTurn - The existing binary suite's isolated turn factory.
 * @param codexHome - The binary suite's synthetic Codex home and local provider config.
 * @param scripted - The binary suite's local Responses queue.
 */
export async function expectApprovedHomeSkillDispatch(
  makeTurn: (chat: string, bindingId: undefined) => CodexTurnRequest,
  codexHome: string,
  scripted: Reply[]
): Promise<void> {
  const turn = makeTurn(CHAT, undefined);
  const policy = turn.tools.filePolicy!;
  const { cwd, data, home, accounts } = policy.roots;
  const digest = await binaryHash(turn.binary);
  const pool = new CodexAppServerPool();
  let active: Awaited<ReturnType<typeof liveTurnFixture>> | undefined;
  let closeListener: (() => Promise<void>) | undefined;
  try {
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('DORK_HOME', data);
    const sentinels = await installPublisherFixture(cwd, data);
    const live = await liveTurnFixture(turn.sessionId, {
      runtime: 'codex',
      home: cwd,
      agentId: AGENT,
    });
    active = live;
    setProtectedAccountRoots(() => accounts);
    const registry = composeDorkOsCapabilityRegistry({
      logger: noopLogger,
      homeSkillTool: homeSkillToolDeps(live.service, data, () => undefined),
    });
    const identity = { agentPath: cwd, displayName: 'Fixture agent', createdAt: '2026-01-01' };
    let listings = 0;
    const listener = await startConnectorRuntimeMcpListener({
      principals: live.service,
      serverFactory: () => null,
      onAgentToolsListed: (bearer) => {
        listings += 1;
        live.threadKeys.noteToolsListed(bearer);
      },
      agentServerFactory: (principal) =>
        agentToolsTestServer(
          registry,
          principal,
          identity,
          runtimeHiddenToolNames(principal.claims, [])
        ),
    });
    closeListener = listener.close;
    const nativeEnv = {
      PATH: '/usr/bin:/bin',
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: codexHome,
      HTTP_PROXY: 'http://127.0.0.1:9',
      HTTPS_PROXY: 'http://127.0.0.1:9',
      ALL_PROXY: 'http://127.0.0.1:9',
      NO_PROXY: '127.0.0.1,localhost',
    };
    const transport = createCodexTransport('app-server', {
      pool,
      connectorTools: () => ({
        principals: live.service,
        threadKeys: live.threadKeys,
        listenerUrl: listener.url,
        agentToolsUrl: listener.agentUrl,
        isConnectorCapabilityId: () => false,
      }),
      environment: { person: () => nativeEnv, credits: () => nativeEnv },
    });
    const witness = scriptHomeReads(scripted, sentinels);
    const events = await collectTurnEvents(
      transport.runTurn({
        ...turn,
        prompt: 'Read the approved installed Home skill and its named resource.',
        signal: live.abort.signal,
        tools: {
          ...turn.tools,
          agentTokenEnv: {},
          dorkosTools: { url: listener.agentUrl, headers: {} },
          connectorBindingId: live.opened.bindingId,
        },
      })
    );

    const expectedArgs = witness.assertAnswered();
    expect(listings).toBeGreaterThan(0);
    const toolEvents = (type: 'tool_call_start' | 'tool_result') =>
      events
        .filter((event) => event.type === type)
        .map(({ data }) => ToolCallEventSchema.parse(data));
    const calls = toolEvents('tool_call_start');
    const results = toolEvents('tool_result');
    expect(calls.map((call) => call.toolName)).toEqual(Array(3).fill(CODEX_TOOL));
    expect(calls.map((call) => JSON.parse(call.input ?? ''))).toEqual(expectedArgs);
    expect(new Set(calls.map((call) => call.toolCallId)).size).toBe(3);
    expect(results.map((result) => result.toolCallId)).toEqual(
      calls.map((call) => call.toolCallId)
    );
    expect(results.every((result) => result.status === 'complete')).toBe(true);
    expect(availableText(results[1]?.result)).toContain(sentinels.skill);
    expect(availableText(results[2]?.result)).toContain(sentinels.resource);
    expect(
      events.some((event) => event.type === 'approval_required' || event.type === 'error')
    ).toBe(false);
    const finalText = events
      .filter((event) => event.type === 'text_delta')
      .map((event) => (event.data as { text: string }).text)
      .join('');
    expect(finalText).toBe(DONE);
    expect(events.filter((event) => event.type === 'done')).toHaveLength(1);
    expect(await binaryHash(turn.binary)).toBe(digest);
  } finally {
    active?.abort.abort();
    try {
      await pool.shutdown();
    } finally {
      try {
        await closeListener?.();
      } finally {
        vi.unstubAllEnvs();
        clearTestHomes();
        setProtectedAccountRoots(() => []);
        active?.db.$client.close();
      }
    }
  }
}
