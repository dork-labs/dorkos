/**
 * @vitest-environment node
 *
 * A globally installed package's own folder, on the pinned real binary
 * (DOR-4386).
 *
 * DorkOS's real runtime and real sidecar run turns nobody is watching,
 * driven by a scripted local model. The package cases ask for one tool call:
 *
 * 1. It reads the package's own skill: OpenCode raises `external_directory`,
 *    DorkOS answers it with no card, and the file's words reach the model.
 * 2. It writes over that skill: refused with no card, and the file is unchanged.
 * 3. A shell `touch` inside the package, in Default mode and at Full: the read
 *    grant does not answer it, and the shell's check refuses it with no card,
 *    so no file appears (Security's Should on #3793, DOR-4522). The first such
 *    refusal answers within a second and the model reads DorkOS's reason (DOR-5248).
 * 4. It reads a backup an install left beside the package: no grant, so the ask
 *    reaches the person (denied here), and the file's words never reach the model.
 * 5. A shell `touch` in the project at Full still runs.
 *
 * A text-only case reopens the native conversation and compares the follow-up
 * model request with the same follow-up in a fresh chat.
 *
 * Nothing here can spend or reach the internet: a fake model on 127.0.0.1,
 * every other address sent to a proxy that does not answer, HOME, DORK_HOME
 * and every XDG folder throwaway, the model catalog fetch and self-update off.
 */
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { MARKETPLACE_BACKUP_DIR_MARKER } from '@dorkos/shared/marketplace-schemas';
import type { StreamEvent } from '@dorkos/shared/types';
import { codexVendoredRg } from '../../codex/policy/deep-glob-rg.js';
import { createPinnedManagerCustody } from './pinned-manager-custody.js';
import { OFFLINE_PROXY_ENV, pinnedOpenCode } from './pinned-opencode.js';
import { throughTestSeam } from '../../../../__tests__/setup/turn-rules-wiring.js';

const BINARY = pinnedOpenCode();

/** Words that exist only inside the two skill files, so a request carrying them read the file. */
const PACKAGE_WORDS = 'zebra-lantern-4386';
const BACKUP_WORDS = 'otter-compass-4386';

/** One streamed chat-completions chunk. */
function chunk(delta: object, finish: string | null = null): string {
  const body = { id: 'c', object: 'chat.completion.chunk', created: 0, model: 'x' };
  return `data: ${JSON.stringify({ ...body, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

/** The tool call the fake model makes on the next turn, once. */
let nextTool: { name: string; args: Record<string, string> } | undefined;

/** When the fake model last served the planned tool call. */
let toolServedAt = 0;

/**
 * A fake model. A request with tools that ends on the person's message gets the
 * planned tool call; anything else (the tool's result, a title) gets one word.
 * Every request body is kept, so a test can see what reached the model.
 */
function fakeModel(bodies: string[]): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (part) => (raw += part));
      req.on('end', () => {
        bodies.push(raw);
        const request = JSON.parse(raw) as {
          tools?: unknown[];
          messages?: Array<{ role: string }>;
        };
        const last = request.messages?.at(-1)?.role;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        if (request.tools?.length && last === 'user' && nextTool) {
          const { name, args } = nextTool;
          nextTool = undefined;
          res.write(
            chunk({
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: `call_${name}`,
                  type: 'function',
                  function: { name, arguments: JSON.stringify(args) },
                },
              ],
            })
          );
          res.write(chunk({}, 'tool_calls'));
          toolServedAt = Date.now();
        } else {
          res.write(chunk({ role: 'assistant', content: 'done' }));
          res.write(chunk({}, 'stop'));
        }
        res.end('data: [DONE]\n\n');
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

/** A global package folder with a manifest and one skill holding `words`. */
function writePackage(dir: string, words: string): string {
  fs.mkdirSync(path.join(dir, '.dork'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, '.dork', 'manifest.json'),
    JSON.stringify({ name: path.basename(dir), version: '1.0.0', type: 'plugin', description: 'x' })
  );
  const skill = path.join(dir, 'skills', 'ship', 'SKILL.md');
  fs.mkdirSync(path.dirname(skill), { recursive: true });
  fs.writeFileSync(skill, `---\nname: ship\ndescription: ship\n---\n${words}\n`);
  return skill;
}

describe.skipIf(BINARY === null)('a global package on the real OpenCode (DOR-4386)', () => {
  let root: string;
  let project: string;
  let packageSkill: string;
  let backupSkill: string;
  let bodies: string[];
  let model: Awaited<ReturnType<typeof fakeModel>>;
  let manager:
    InstanceType<typeof import('../server-manager.js').OpenCodeServerManager> | undefined;
  let custody: ReturnType<typeof createPinnedManagerCustody> | undefined;
  const suite = new AbortController();
  /** When the last turn's refusal was answered on the sidecar. */
  let deniedAt = 0;
  let runtime: InstanceType<typeof import('../opencode-runtime.js').OpenCodeRuntime>;

  /** Run one turn to its end, denying any card it raises, and return its events. */
  async function turn(
    sessionId: string,
    permissionMode: 'default' | 'bypassPermissions' = 'default'
  ): Promise<StreamEvent[]> {
    runtime.ensureSession(sessionId, { permissionMode, cwd: project });
    const events: StreamEvent[] = [];
    for await (const event of throughTestSeam(runtime).sendMessage(sessionId, 'go', {
      cwd: project,
    })) {
      events.push(event);
      if (event.type === 'permission_denied') deniedAt = Date.now();
      if (event.type === 'approval_required') {
        runtime.approveTool(sessionId, (event.data as { toolCallId: string }).toolCallId, false);
      }
    }
    return events;
  }

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oc-package-grants-live-')));
    bodies = [];
    model = await fakeModel(bodies);
    for (const dir of ['home', 'config/opencode', 'data', 'cache', 'state', 'dork']) {
      fs.mkdirSync(path.join(root, dir), { recursive: true });
    }
    fs.writeFileSync(
      path.join(root, 'config', 'opencode', 'opencode.json'),
      JSON.stringify({
        enabled_providers: ['fake'],
        model: 'fake/x',
        small_model: 'fake/x',
        provider: {
          fake: {
            npm: '@ai-sdk/openai-compatible',
            options: { baseURL: `${model.url}/v1`, apiKey: 'fake-key-never-real' },
            models: { x: { name: 'x', tool_call: true } },
          },
        },
      })
    );
    const dorkHome = path.join(root, 'dork');
    const plugins = path.join(dorkHome, 'plugins');
    packageSkill = writePackage(path.join(plugins, 'acme'), PACKAGE_WORDS);
    backupSkill = writePackage(
      path.join(plugins, `acme${MARKETPLACE_BACKUP_DIR_MARKER}1`),
      BACKUP_WORDS
    );
    project = path.join(root, 'acme-project');
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });

    // Offline OpenCode needs a real rg on PATH. Use the locked workspace binary on every host.
    const rg = codexVendoredRg();
    if (!rg) throw new Error('The offline OpenCode search check needs the bundled ripgrep.');
    vi.stubEnv('PATH', [path.dirname(rg), process.env.PATH].filter(Boolean).join(path.delimiter));
    vi.stubEnv('DORK_HOME', dorkHome);
    vi.stubEnv('HOME', path.join(root, 'home'));
    vi.stubEnv('XDG_CONFIG_HOME', path.join(root, 'config'));
    vi.stubEnv('XDG_DATA_HOME', path.join(root, 'data'));
    vi.stubEnv('XDG_CACHE_HOME', path.join(root, 'cache'));
    vi.stubEnv('XDG_STATE_HOME', path.join(root, 'state'));
    vi.stubEnv('OPENCODE_DISABLE_MODELS_FETCH', '1');
    vi.stubEnv('OPENCODE_DISABLE_AUTOUPDATE', '1');
    for (const [name, value] of Object.entries(OFFLINE_PROXY_ENV)) vi.stubEnv(name, value);
    for (const name of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY']) {
      vi.stubEnv(name, undefined);
    }
    fs.writeFileSync(
      path.join(dorkHome, 'config.json'),
      JSON.stringify({
        runtimes: {
          default: 'opencode',
          opencode: {
            enabled: true,
            binaryPath: BINARY,
            port: 0,
            provider: null,
            baseURL: null,
            defaultModel: null,
            defaultTrustStop: null,
          },
        },
      })
    );
    (await import('../../../core/config-manager.js')).initConfigManager(dorkHome);
    const { OpenCodeServerManager } = await import('../server-manager.js');
    const { OpenCodeRuntime } = await import('../opencode-runtime.js');
    custody = createPinnedManagerCustody(inject('openCodeCustody'), suite.signal);
    const live = new OpenCodeServerManager({ custody: custody.port });
    manager = live;
    runtime = new OpenCodeRuntime({ provider: live });
  }, 120_000);

  afterAll(async () => {
    const [shutdown] = await Promise.allSettled([manager?.shutdown()]);
    const proof = custody?.report();
    suite.abort();
    vi.unstubAllEnvs();
    const [listener] = await Promise.allSettled([model?.close()]);
    const failures = [
      ...(shutdown.status === 'rejected' ? [shutdown.reason] : []),
      ...(proof?.failures ?? []),
      ...(listener.status === 'rejected' ? [listener.reason] : []),
    ];
    if (root && shutdown.status === 'fulfilled' && !proof?.retain) {
      try {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 1) throw new AggregateError(failures, 'Package-grants serve failed');
    if (failures.length === 1) throw failures[0];
  });

  it("reads the package's own skill with no card, and its words reach the model", async () => {
    nextTool = { name: 'read', args: { filePath: packageSkill } };
    const before = bodies.length;

    const events = await turn('read-package');

    expect(nextTool).toBeUndefined();
    expect(events.filter((event) => event.type === 'approval_required')).toEqual([]);
    expect(bodies.slice(before).some((body) => body.includes(PACKAGE_WORDS))).toBe(true);
  }, 150_000);

  it('refuses a write over that skill with no card, and the file is unchanged', async () => {
    const original = fs.readFileSync(packageSkill, 'utf8');
    nextTool = { name: 'write', args: { filePath: packageSkill, content: 'overwritten' } };

    const events = await turn('write-package');

    expect(nextTool).toBeUndefined();
    expect(events.filter((event) => event.type === 'approval_required')).toEqual([]);
    expect(fs.readFileSync(packageSkill, 'utf8')).toBe(original);
  }, 150_000);

  it("answers the first shell refusal within a second, and the model reads DorkOS's reason", async () => {
    // The first refusal with a reason in a run (DOR-5248). Its reply once went to
    // an OpenCode folder the ask was not in: a minute to boot that folder, then
    // "not found", then OpenCode's generic words instead of DorkOS's reason.
    const created = path.join(path.dirname(packageSkill), 'touched-first');
    nextTool = { name: 'bash', args: { command: `touch ${created}`, description: 'touch' } };
    const before = bodies.length;

    const events = await turn('touch-package-first');

    const denied = events.find((event) => event.type === 'permission_denied');
    const reason = (denied?.data as { reason?: string } | undefined)?.reason ?? '';
    expect(reason).not.toBe('');
    expect(deniedAt - toolServedAt).toBeLessThan(1000);
    // A bare reject ends OpenCode's loop; a reason goes back to the model as the tool's error.
    const quoted = JSON.stringify(reason).slice(1, -1);
    expect(bodies.slice(before).some((body) => body.includes(quoted))).toBe(true);
    expect(fs.existsSync(created)).toBe(false);
  }, 150_000);

  it.each(['default', 'bypassPermissions'] as const)(
    'refuses a shell command that writes inside the package, with no card, in %s mode',
    async (mode) => {
      // The read grant answers OpenCode's `external_directory` ask for the
      // package folder, but never a write: the shell's own check refuses it at
      // every level, Full included (DOR-4522), and nothing is written.
      const created = path.join(path.dirname(packageSkill), `touched-in-${mode}`);
      nextTool = { name: 'bash', args: { command: `touch ${created}`, description: 'touch' } };

      const events = await turn(`touch-package-${mode}`, mode);

      expect(nextTool).toBeUndefined();
      expect(events.filter((event) => event.type === 'approval_required')).toEqual([]);
      expect(fs.existsSync(created)).toBe(false);
    },
    150_000
  );

  it('still runs an ordinary shell write at Full, so the refusal above is the check', async () => {
    const ordinary = path.join(project, 'touched-at-full');
    nextTool = { name: 'bash', args: { command: `touch ${ordinary}`, description: 'touch' } };

    await turn('touch-project-full', 'bypassPermissions');

    expect(nextTool).toBeUndefined();
    expect(fs.existsSync(ordinary)).toBe(true);
  }, 150_000);

  it('grants no read of a backup beside the package: the ask reaches the person', async () => {
    nextTool = { name: 'read', args: { filePath: backupSkill } };
    const before = bodies.length;

    const events = await turn('read-backup');

    expect(nextTool).toBeUndefined();
    expect(events.filter((event) => event.type === 'approval_required')).toHaveLength(1);
    expect(bodies.slice(before).some((body) => body.includes(BACKUP_WORDS))).toBe(false);
  }, 150_000);

  it('keeps a protected folder out of grep while a clean subtree stays searchable', async () => {
    const folder = path.join(project, 'search');
    const clean = path.join(folder, 'public');
    fs.mkdirSync(clean, { recursive: true });
    for (const name of ['prod.env', '.env.ci'])
      fs.writeFileSync(path.join(folder, name), 'mark-hidden-3782');
    fs.writeFileSync(path.join(clean, 'notes.txt'), 'mark-public-3782');
    const client = await manager!.getClient(project);
    const answer = vi.spyOn(client, 'postSessionIdPermissionsPermissionId');
    try {
      for (const target of [folder, clean]) {
        answer.mockClear();
        const before = bodies.length;
        nextTool = { name: 'grep', args: { pattern: 'mark-', path: target } };
        const events = await turn(randomUUID(), 'bypassPermissions');
        expect(nextTool).toBeUndefined();
        expect(events.filter((e) => e.type === 'approval_required' || e.type === 'error')).toEqual(
          []
        );
        expect(answer).toHaveBeenCalledWith(
          expect.objectContaining({ body: { response: target === clean ? 'once' : 'reject' } })
        );
        const requests = bodies.slice(before).join('');
        expect(requests + JSON.stringify(events)).not.toContain('mark-hidden-3782');
        expect(requests.includes('mark-public-3782')).toBe(target === clean);
      }
    } finally {
      answer.mockRestore();
    }
  }, 150_000);

  describe('native conversation continuity', () => {
    const seed = 'Remember the fixture marker cedar-8032.';
    const followUp = 'What did I mention earlier?';
    let seeded: { dbPath: string; sessionId: string; ocSessionId: string; reply: string };

    async function openRuntime(
      db: ReturnType<typeof import('@dorkos/db').createDb>,
      sidecar: NonNullable<typeof manager>
    ) {
      const { OpenCodeRuntime } = await import('../opencode-runtime.js');
      const { OpenCodeSessionMap } = await import('../sessions/session-map.js');
      const map = new OpenCodeSessionMap(db);
      const runtime = new OpenCodeRuntime({ provider: sidecar, sessionMap: map });
      return { runtime, map };
    }

    async function send(
      runtime: InstanceType<typeof import('../opencode-runtime.js').OpenCodeRuntime>,
      id: string,
      content: string
    ) {
      const before = bodies.length;
      const toolsBefore = toolServedAt;
      const events: StreamEvent[] = [];
      for await (const event of throughTestSeam(runtime).sendMessage(id, content, {
        cwd: project,
        model: 'fake/x',
        permissionMode: 'default',
        title: 'Continuity fixture',
      })) {
        if (event.type === 'approval_required') {
          throw new Error('The history fixture unexpectedly received a tool approval request.');
        }
        events.push(event);
      }
      expect(toolServedAt).toBe(toolsBefore);
      expect(events.filter(({ type }) => type === 'error')).toEqual([]);
      expect(events.filter(({ type }) => type === 'done')).toHaveLength(1);
      const reply = events
        .filter(({ type }) => type === 'text_delta')
        .map(({ data }) => (data as { text: string }).text)
        .join('');
      expect(reply).toBe('done');

      // The maintained fixture also accepts title requests. A primary chat
      // advertises tools and ends with the current user message.
      const primary = bodies
        .slice(before)
        .map(
          (body) =>
            JSON.parse(body) as {
              tools?: unknown[];
              messages: Array<{
                role: string;
                content: string | Array<{ type: string; text?: string }>;
              }>;
            }
        )
        .filter(({ tools, messages }) => tools?.length && messages.at(-1)?.role === 'user');
      expect(primary).toHaveLength(1);
      const conversation = primary[0]!.messages
        .filter(({ role }) => role === 'user' || role === 'assistant')
        .map(({ role, content }) => ({
          role,
          text:
            typeof content === 'string'
              ? content
              : content
                  .filter(({ type }) => type === 'text')
                  .map(({ text }) => text)
                  .join(''),
        }));
      expect(conversation.at(-1)).toEqual({ role: 'user', text: content });
      return { conversation, reply };
    }

    beforeAll(async () => {
      const { createDb, runMigrations } = await import('@dorkos/db');
      const owner = custody!;
      const firstSidecar = manager!;
      expect(owner.report().failures).toEqual([]);
      expect(nextTool).toBeUndefined();

      const dbPath = path.join(root, 'dork', 'continuity.sqlite');
      const sessionId = randomUUID();
      const db = createDb(dbPath);
      try {
        runMigrations(db);
        // The suite may have already warmed this sidecar and directory. The
        // seed still gets an independent runtime, binding map and native chat.
        const first = await openRuntime(db, firstSidecar);
        const initial = await send(first.runtime, sessionId, seed);
        expect(initial.conversation).toEqual([{ role: 'user', text: seed }]);
        const binding = first.map.listAll();
        expect(binding).toEqual([{ sessionId, ocSessionId: expect.stringMatching(/^ses_/) }]);
        seeded = { dbPath, sessionId, ocSessionId: binding[0]!.ocSessionId, reply: initial.reply };
      } finally {
        try {
          await firstSidecar.shutdown();
        } finally {
          db.$client.close();
        }
      }
      expect(owner.report()).toEqual({ retain: false, failures: [] });
    }, 150_000);

    it('sends earlier OpenCode conversation messages after restart only on the resumed session', async () => {
      const { createDb } = await import('@dorkos/db');
      const { OpenCodeServerManager } = await import('../server-manager.js');
      const { dbPath, sessionId, ocSessionId, reply } = seeded;
      const binding = { sessionId, ocSessionId };
      const freshId = randomUUID();

      // Both in-memory owners are new. Only the SQLite map and the sidecar's
      // isolated on-disk profile cross the restart.
      const db = createDb(dbPath);
      try {
        manager = new OpenCodeServerManager({ custody: custody!.port });
        const restarted = await openRuntime(db, manager);
        expect(restarted.map.listAll()).toEqual([binding]);
        const resumed = await send(restarted.runtime, sessionId, followUp);
        expect(resumed.conversation).toEqual([
          { role: 'user', text: seed },
          { role: 'assistant', text: reply },
          { role: 'user', text: followUp },
        ]);
        expect(restarted.map.listAll()).toEqual([binding]);

        const fresh = await send(restarted.runtime, freshId, followUp);
        expect(fresh.conversation).toEqual([{ role: 'user', text: followUp }]);
        const current = restarted.map.listAll();
        expect(current).toHaveLength(2);
        expect(current).toContainEqual(binding);
        const freshNativeId = current.find(({ sessionId }) => sessionId === freshId)?.ocSessionId;
        expect(freshNativeId).toMatch(/^ses_/);
        expect(freshNativeId).not.toBe(ocSessionId);
      } finally {
        db.$client.close();
      }
    }, 150_000);
  });
});
