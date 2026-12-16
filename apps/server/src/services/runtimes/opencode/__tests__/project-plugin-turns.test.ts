/**
 * Every OpenCode turn is checked for a project's own plugins before the
 * sidecar sees the folder (DOR-4394): on each turn, not once per chat, and on
 * every path that can start one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StreamEvent } from '@dorkos/shared/types';
import { OpenCodeRuntime } from '../opencode-runtime.js';
import type { OpenCodeClientProvider } from '../sessions/session-mapper.js';
import { PROJECT_PLUGINS_CODE } from '../messaging/project-plugin-guard.js';
import { sessionInfo } from './opencode-sse-fixtures.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function repo(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'oc-plugin-turns-')));
  roots.push(root);
  mkdirSync(join(root, '.git'));
  return root;
}

/** A provider whose sidecar stops every turn right after setup: only the gate is under test. */
function stubProvider() {
  const prepareTurn = vi.fn(async () => ({
    mode: 'own' as const,
    fingerprint: 'own',
    launch: null,
    models: [],
  }));
  const getClient = vi.fn(async () => {
    throw new Error('stop here: the turn got past the gate');
  });
  const provider: OpenCodeClientProvider = {
    getClient,
    peekClient: () => null,
    prepareTurn,
    setBusyProbe: vi.fn(),
    turnSettled: vi.fn(async () => {}),
  };
  return { provider, prepareTurn, getClient };
}

async function drain(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[] | 'reached'> {
  const events: StreamEvent[] = [];
  try {
    for await (const event of stream) events.push(event);
  } catch (err) {
    if (String(err).includes('got past the gate')) return 'reached';
    throw err;
  }
  return events;
}

describe('a project with its own OpenCode plugins', () => {
  it('lets turn 1 through, then refuses turn 2 once a plugin appears', async () => {
    const dir = repo();
    const { provider, prepareTurn, getClient } = stubProvider();
    const runtime = new OpenCodeRuntime({ provider });
    runtime.ensureSession('s1', { permissionMode: 'default', cwd: dir });

    expect(await drain(runtime.sendMessage('s1', 'hello', { cwd: dir }))).toBe('reached');
    const prepared = prepareTurn.mock.calls.length;
    const clients = getClient.mock.calls.length;

    mkdirSync(join(dir, '.opencode', 'plugin'), { recursive: true });
    writeFileSync(join(dir, '.opencode', 'plugin', 'p.ts'), 'export default {}\n');

    const events = await drain(runtime.sendMessage('s1', 'again', { cwd: dir }));
    expect(events).toEqual([
      expect.objectContaining({
        type: 'error',
        data: expect.objectContaining({ code: PROJECT_PLUGINS_CODE }),
      }),
    ]);
    // Refused before the sidecar was prepared or asked about the folder.
    expect(prepareTurn.mock.calls.length).toBe(prepared);
    expect(getClient.mock.calls.length).toBe(clients);
    expect(runtime.hasRunningTurns()).toBe(false);
  });

  it("refuses when only the session's STORED folder has a plugin (Security M2)", async () => {
    const cwd = repo();
    const stored = repo();
    mkdirSync(join(stored, '.opencode', 'plugin'), { recursive: true });
    writeFileSync(join(stored, '.opencode', 'plugin', 'p.ts'), 'export default {}\n');
    const promptAsync = vi.fn();
    const client = {
      session: {
        create: vi.fn(async () => ({ data: sessionInfo('oc-stored', stored) })),
        get: vi.fn(async () => ({ data: sessionInfo('oc-stored', stored) })),
        promptAsync,
      },
    };
    const { provider } = stubProvider();
    provider.getClient = vi.fn(async () => client as never);
    const runtime = new OpenCodeRuntime({ provider });
    runtime.ensureSession('s3', { permissionMode: 'default', cwd });

    const events = await drain(runtime.sendMessage('s3', 'hello', { cwd }));
    expect(events).toEqual([
      expect.objectContaining({ data: expect.objectContaining({ code: PROJECT_PLUGINS_CODE }) }),
    ]);
    expect(promptAsync).not.toHaveBeenCalled();
    expect(runtime.hasRunningTurns()).toBe(false);
  });

  it('refuses a compaction too', async () => {
    const dir = repo();
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ plugin: ['some-npm-plugin'] }));
    const { provider, prepareTurn } = stubProvider();
    const runtime = new OpenCodeRuntime({ provider });
    runtime.ensureSession('s2', { permissionMode: 'default', cwd: dir });

    const events = await drain(runtime.executeCommandIntent('s2', 'compact', { cwd: dir }));
    expect(events).toEqual([
      expect.objectContaining({ data: expect.objectContaining({ code: PROJECT_PLUGINS_CODE }) }),
    ]);
    expect(prepareTurn).not.toHaveBeenCalled();
  });
});

// Census: the gate holds only if every way a turn reaches the sidecar passes
// through it. Read off the source, so a new start path that skips the shared
// turn function fails here.
describe('census: every turn start passes the plugin gate', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(join(here, '..', 'opencode-runtime.ts'), 'utf8');

  it('checks first thing in the shared turn function, before the sidecar or the session', () => {
    const start = source.indexOf('private async *runOpenCodeTurn(');
    const gate = source
      .slice(start)
      .search(
        /const pluginTurn = await this\.pluginRecheck\.admit\(cwd, sessionId\);\s*if \(pluginTurn\.refusal\) return yield pluginTurn\.refusal;/
      );
    expect(start).toBeGreaterThan(-1);
    expect(gate).toBeGreaterThan(-1);
    for (const later of ['this.prepareSidecar(', 'this.resolveOpenCodeSession(', 'getClient(']) {
      expect(source.indexOf(later, start) - start).toBeGreaterThan(gate);
    }
  });

  it("checks the session's stored folder before the turn's callback can send", () => {
    // The runtime hands setup the stored-folder lookup and the gate, then sends only after setup.
    const start = source.indexOf('private async *runOpenCodeTurn(');
    const setup = source.indexOf('yield* setUpOpenCodeTurn(', start);
    const lookup = source.indexOf('directoryOf: (oc, ocId) => sessionDirectoryOf(', setup);
    const gate = source.indexOf('assertNoPlugins: (dir) => pluginTurn.assertNoPlugins(dir)', setup);
    const sent = source.indexOf('await pluginTurn.sent(', start);
    expect(setup).toBeGreaterThan(start);
    expect(lookup).toBeGreaterThan(setup);
    expect(gate).toBeGreaterThan(setup);
    expect(sent).toBeGreaterThan(Math.max(lookup, gate));
    // Setup runs the gate on the folder it just resolved, before it returns ready.
    const steps = readFileSync(join(here, '..', 'tool-turn', 'turn-setup.ts'), 'utf8');
    const resolved = steps.indexOf('const directory = await steps.directoryOf(');
    const checked = steps.indexOf('steps.assertNoPlugins(directory);', resolved);
    const returned = steps.indexOf('return { plan, ocSessionId, client, directory };', checked);
    expect(resolved).toBeGreaterThan(-1);
    expect(checked).toBeGreaterThan(resolved);
    expect(returned).toBeGreaterThan(checked);
  });

  it('sends nothing on a sidecar a plugin restart began to stop (DOR-4412)', () => {
    const start = source.indexOf('private async *runOpenCodeTurn(');
    const sent = source.indexOf('await pluginTurn.sent(', start);
    const current = source.lastIndexOf('pluginTurn.beforeSend(', sent);
    expect(current).toBeGreaterThan(start);
    // Nothing that waits sits between the check and the send.
    expect(source.slice(current, sent)).not.toContain('await ');
  });

  it("looks again first thing in the turn's teardown, before it waits on anything (DOR-4412)", () => {
    const start = source.indexOf('private async *runOpenCodeTurn(');
    const sent = source.indexOf('await pluginTurn.sent(', start);
    const teardown = source.indexOf('} finally {', sent);
    const body = source.slice(teardown + '} finally {'.length).replace(/^\s*(\/\/.*\n\s*)*/, '');
    expect(body.startsWith('pluginTurn.afterTurn(directory);')).toBe(true);
  });

  it('sends a prompt or a summary only from inside a turn the gate checked', () => {
    const turnCalls = [...source.matchAll(/yield\* this\.runOpenCodeTurn\(/g)].map((m) => m.index!);
    // The runtime sends through two helpers: the prompt and the summary.
    const sends = [...source.matchAll(/\b(dispatchOpenCodePrompt|dispatchOpenCodeCompaction)\(/g)];
    expect(sends.map((send) => send[1]).sort()).toEqual([
      'dispatchOpenCodeCompaction',
      'dispatchOpenCodePrompt',
    ]);
    for (const send of sends) {
      // Each send sits in the callback of the nearest runOpenCodeTurn call above it.
      const opener = turnCalls.filter((at) => at < send.index!).at(-1);
      expect(opener, send[0]).toBeDefined();
      const between = source.slice(opener!, send.index!);
      expect(between, send[0]).not.toMatch(/\n {2}(async \*|private |public |get )\w/);
    }
  });

  it('sends from the helpers the runtime calls inside a turn, and nowhere else', () => {
    const root = join(here, '..');
    const senders = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.includes('__tests__'))
      .filter((file) =>
        /client\.session\.(promptAsync|summarize|command|prompt|shell)\(/.test(
          readFileSync(join(root, file), 'utf8')
        )
      );
    // An installed command's POST is built in its dispatch and sent by the prompt helper,
    // after the turn's checks are armed (DOR-4440).
    expect(senders.sort()).toEqual([
      join('messaging', 'compaction-model.ts'),
      join('messaging', 'installed-command-dispatch.ts'),
      join('tool-turn', 'prompt.ts'),
    ]);
  });

  it('starts every public turn through the shared turn function', () => {
    for (const entry of ['async *sendMessage(', 'async *executeCommandIntent(']) {
      const at = source.indexOf(entry);
      const next = source.indexOf('\n  async ', at + entry.length);
      expect(source.slice(at, next === -1 ? undefined : next)).toContain(
        'yield* this.runOpenCodeTurn('
      );
    }
    // No other public generator exists that could start a turn some other way.
    const generators = [...source.matchAll(/\n {2}async \*(\w+)\(/g)].map((m) => m[1]);
    expect(generators.sort()).toEqual(['executeCommandIntent', 'sendMessage']);
  });
});
