/**
 * @vitest-environment node
 *
 * DOR-4440 workspace registration and idle refresh on the pinned OpenCode sidecar.
 * The fixture uses inert package text and native metadata requests only.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { noopLogger } from '@dorkos/shared/logger';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { initBoundary } from '../../../../lib/boundary.js';
import { UninstallFlow } from '../../../marketplace/flows/uninstall/uninstall.js';
import { readProjectInstalls } from '../../../marketplace/lib/project-install-index.js';
import { installedCommandAlias } from '../messaging/installed-command-bindings.js';
import { OpenCodeGlobalEventHub } from '../events/global-event-hub.js';
import {
  readOpenCodePackageCommands,
  type OpenCodePackageCommand,
} from '../messaging/package-command-catalog.js';
import {
  NO_PROJECT_CODE,
  OPENCODE_SIDECAR_CONFIG,
  type OpenCodeServerManager,
} from '../server-manager.js';
import { unwrap } from '../sessions/session-mapper.js';
import { createPinnedManagerCustody } from './pinned-manager-custody.js';
import { OFFLINE_PROXY_ENV, pinnedOpenCode } from './pinned-opencode.js';

import { PACKAGE, installFixture } from './installed-command-package-fixture.js';

const BINARY = pinnedOpenCode();
const AUTHORED = 'dor4440-authored-control';
const GLOBAL_TEMPLATE = 'Inert global command';
const NATIVE_REQUEST_TIMEOUT_MS = 15_000;

/** Emit fixed fixture phases and timing, without including request or response data. */
async function witnessStep<T>(label: string, run: () => PromiseLike<T>): Promise<T> {
  const start = performance.now();
  console.info('[opencode-command-scope] start', label);
  try {
    return await run();
  } finally {
    console.info('[opencode-command-scope] settled', label, Math.round(performance.now() - start));
  }
}

interface Definition {
  description: string | undefined;
  template: string;
}

function definitionOf(entry: OpenCodePackageCommand): Definition {
  return { description: entry.description, template: entry.template };
}

describe.skipIf(BINARY === null)('native OpenCode installed-command scope (DOR-4440)', () => {
  const suite = new AbortController();
  let root: string;
  let dorkHome: string;
  let workspaceA: string;
  let workspaceB: string;
  type Publication = Awaited<ReturnType<OpenCodeServerManager['installedCommands']['publish']>>;
  let firstPublication: Publication;
  let siblingPublication: Publication;
  let firstCatalog: readonly OpenCodePackageCommand[];
  let manager: OpenCodeServerManager | undefined;
  let custody: ReturnType<typeof createPinnedManagerCustody> | undefined;
  let starts = 0;

  beforeAll(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), 'oc-package-command-scope-')));
    dorkHome = path.join(root, 'dork');
    workspaceA = path.join(root, 'workspace-a');
    workspaceB = path.join(root, 'workspace-b');
    for (const directory of [
      dorkHome,
      workspaceA,
      workspaceB,
      ...['home', 'config', 'data', 'cache', 'state'].map((name) => path.join(root, name)),
    ]) {
      await mkdir(directory, { mode: 0o700 });
    }
    vi.stubEnv('DORK_HOME', dorkHome);
    vi.stubEnv('HOME', path.join(root, 'home'));
    vi.stubEnv('XDG_DATA_HOME', path.join(root, 'data'));
    await initBoundary(root);
    await writeFile(
      path.join(dorkHome, 'config.json'),
      JSON.stringify({ runtimes: { opencode: { binaryPath: BINARY, port: 0 } } })
    );
    (await import('../../../core/config-manager.js')).initConfigManager(dorkHome);

    firstCatalog = await installFixture(root, dorkHome, workspaceA, 1);
    expect(await readOpenCodePackageCommands(workspaceB)).toEqual([]);
    const global = path.join(root, 'config', 'opencode');
    await mkdir(global);
    await writeFile(
      path.join(global, 'opencode.json'),
      JSON.stringify({
        command: { [installedCommandAlias(firstCatalog[1]!)]: { template: GLOBAL_TEMPLATE } },
      })
    );
    const authored = path.join(workspaceB, '.opencode', 'commands');
    await mkdir(authored, { recursive: true });
    await writeFile(path.join(authored, AUTHORED + '.md'), 'Inert authored command');

    const { OpenCodeServerManager } = await import('../server-manager.js');
    custody = createPinnedManagerCustody(inject('openCodeCustody'), suite.signal);
    const port = custody.port;
    manager = new OpenCodeServerManager({
      runsOnCredits: () => false,
      custody: {
        start(request, signal) {
          starts++;
          expect(request.env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe(
            NO_PROJECT_CODE.OPENCODE_DISABLE_PROJECT_CONFIG
          );
          const config = JSON.parse(request.env.OPENCODE_CONFIG_CONTENT!);
          expect(config.command).toBeUndefined();
          expect(config.permission).toEqual(OPENCODE_SIDECAR_CONFIG.permission);
          return port.start(
            {
              ...request,
              cwd: workspaceA,
              env: {
                ...OFFLINE_PROXY_ENV,
                PATH: '/usr/bin:/bin',
                HOME: path.join(root, 'home'),
                XDG_CONFIG_HOME: path.join(root, 'config'),
                XDG_DATA_HOME: path.join(root, 'data'),
                XDG_CACHE_HOME: path.join(root, 'cache'),
                XDG_STATE_HOME: path.join(root, 'state'),
                DORK_HOME: dorkHome,
                OPENCODE_DISABLE_MODELS_FETCH: '1',
                // The local file plugin uses Node built-ins. Keep OpenCode's npm setup offline too.
                npm_config_offline: 'true',
                OPENCODE_DISABLE_PROJECT_CONFIG: request.env.OPENCODE_DISABLE_PROJECT_CONFIG,
                OPENCODE_SERVER_PASSWORD: request.env.OPENCODE_SERVER_PASSWORD,
                OPENCODE_CONFIG_CONTENT: request.env.OPENCODE_CONFIG_CONTENT,
              },
            },
            signal
          );
        },
      },
    });
    firstPublication = await manager.installedCommands.publish(workspaceA);
    siblingPublication = await manager.installedCommands.publish(workspaceB);
    expect(firstPublication.entries).toEqual(firstCatalog);
    expect(siblingPublication.entries).toEqual([]);
  }, 30_000);

  afterAll(async () => {
    const [shutdown] = await Promise.allSettled([manager?.shutdown()]);
    const proof = custody?.report();
    suite.abort();
    vi.unstubAllEnvs();
    const failures = [
      ...(shutdown.status === 'rejected' ? [shutdown.reason] : []),
      ...(proof?.failures ?? []),
      ...(proof?.retain ? [new Error('Pinned scope fixture cleanup was not confirmed')] : []),
    ];
    if (root && shutdown.status === 'fulfilled' && !proof?.retain) {
      try {
        await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0)
      throw new AggregateError(failures, 'Pinned scope fixture shutdown failed');
  });

  it(
    'refreshes one verified command catalog without changing its sibling session',
    { timeout: 90_000 },
    async ({ signal }) => {
      function request<T>(label: string, send: (signal: AbortSignal) => Promise<T>) {
        return witnessStep(label, async () => {
          const deadline = AbortSignal.timeout(NATIVE_REQUEST_TIMEOUT_MS);
          try {
            return await send(AbortSignal.any([signal, deadline]));
          } catch (cause) {
            if (deadline.aborted)
              throw new Error(label + ' exceeded ' + NATIVE_REQUEST_TIMEOUT_MS + ' ms', { cause });
            throw cause;
          }
        });
      }
      const client = await witnessStep('start manager for A', () => manager!.getClient(workspaceA));
      expect(await witnessStep('reuse manager for B', () => manager!.getClient(workspaceB))).toBe(
        client
      );
      const a = { directory: workspaceA };
      const b = { directory: workspaceB };
      const sessionA = unwrap(
        await request('create A session', (signal) =>
          client.session.create({ body: {}, query: a, signal })
        ),
        'create A session'
      );
      const sessionB = unwrap(
        await request('create B session', (signal) =>
          client.session.create({ body: {}, query: b, signal })
        ),
        'create B session'
      );
      expect(sessionA.directory).toBe(workspaceA);
      expect(sessionB.directory).toBe(workspaceB);

      const first = installedCommandAlias(firstCatalog[0]!);
      const conflict = installedCommandAlias(firstCatalog[1]!);
      const list = async (query: { directory: string }) => {
        const step = query.directory === workspaceA ? 'list A commands' : 'list B commands';
        return unwrap(
          await request(step, (signal) => client.command.list({ query, signal })),
          step
        );
      };
      const expectDefinition = async (
        query: { directory: string },
        name: string,
        definition: Definition
      ) => {
        const defined = (await list(query)).filter((cmd) => cmd.name === name);
        expect(defined).toHaveLength(1);
        expect(defined[0]).toMatchObject({ name, template: definition.template });
        expect(defined[0]?.description).toBe(definition.description ?? null);
        expect(defined[0]?.agent).toBeNull();
        expect(defined[0]?.model).toBeNull();
        expect(defined[0]?.subtask).toBeNull();
      };
      const expectAbsent = async (query: { directory: string }, ...names: string[]) => {
        const visible = (await list(query)).map(({ name }) => name);
        for (const name of names) expect(visible).not.toContain(name);
      };

      const disposed: string[] = [];
      const siblingTitles: string[] = [];
      const streamDrops: unknown[] = [];
      const hub = new OpenCodeGlobalEventHub(manager!);
      const subscription = hub.subscribe({
        cwd: workspaceB,
        onEvent({ directory, payload }) {
          if (payload.type === 'server.instance.disposed') {
            if (payload.properties.directory === directory) disposed.push(directory);
          } else if (
            directory === workspaceB &&
            payload.type === 'session.updated' &&
            payload.properties.info.id === sessionB.id
          ) {
            siblingTitles.push(payload.properties.info.title);
          }
        },
        onStreamDrop: (error) => streamDrops.push(error),
      });
      async function markSibling(title: string) {
        const updated = unwrap(
          await request('update B session', (signal) =>
            client.session.update({
              path: { id: sessionB.id },
              query: b,
              body: { title },
              signal,
            })
          ),
          'update B session'
        );
        expect(updated).toMatchObject({ id: sessionB.id, directory: workspaceB, title });
        await witnessStep('wait for B update event', () =>
          expect.poll(() => siblingTitles.includes(title), { timeout: 10_000 }).toBe(true)
        );
      }
      async function refreshA(count: number) {
        const status = unwrap(
          await request('check A idle', (signal) => client.session.status({ query: a, signal })),
          'check A idle'
        );
        expect(status[sessionA.id]?.type ?? 'idle').toBe('idle');
        expect(
          unwrap(
            await request('dispose A instance', (signal) =>
              client.instance.dispose({ query: a, signal })
            ),
            'dispose A instance'
          )
        ).toBe(true);
        await witnessStep('wait for A disposal event ' + count, () =>
          expect.poll(() => disposed.length, { timeout: 10_000 }).toBe(count)
        );
        expect(disposed).toEqual(Array(count).fill(workspaceA));
        const previous = unwrap(
          await request('read preserved A session', (signal) =>
            client.session.get({ path: { id: sessionA.id }, query: a, signal })
          ),
          'read preserved A session'
        );
        expect(previous).toMatchObject({ id: sessionA.id, directory: workspaceA });
      }
      try {
        let live = false;
        void subscription.live.then(() => {
          live = true;
        });
        await witnessStep('wait for shared event stream', () =>
          expect.poll(() => live, { timeout: 10_000 }).toBe(true)
        );
        await markSibling('Sibling before A refresh');

        await expectDefinition(a, first, definitionOf(firstCatalog[0]!));
        await expectDefinition(a, conflict, { description: undefined, template: GLOBAL_TEMPLATE });
        await expectDefinition(b, conflict, { description: undefined, template: GLOBAL_TEMPLATE });
        await expectAbsent(b, first, AUTHORED);
        expect(await firstPublication.registration()).toEqual({
          generation: firstPublication.generation,
          registrationId: expect.any(String),
          accepted: [first],
          refused: [conflict],
        });
        const sibling = await siblingPublication.registration();
        expect(sibling).toEqual({
          generation: siblingPublication.generation,
          registrationId: expect.any(String),
          accepted: [],
          refused: [],
        });

        const updated = await witnessStep('install package revision 2', () =>
          installFixture(root, dorkHome, workspaceA, 2)
        );
        const second = installedCommandAlias(updated[0]!);
        expect(second).not.toBe(first);
        expect(updated[0]?.revision).not.toBe(firstCatalog[0]?.revision);
        const replacement = await witnessStep('publish catalog revision 2', () =>
          manager!.installedCommands.publish(workspaceA)
        );
        expect(replacement.entries).toEqual(updated);
        expect(await replacement.registration()).toBeUndefined();
        expect(await firstPublication.registration()).toBeUndefined();
        // The catalog already selects the new revision; the native instance is still on the old one.
        await expectDefinition(a, first, definitionOf(firstCatalog[0]!));
        await expectAbsent(a, second);
        await refreshA(1);
        await expectAbsent(a, first);
        await expectDefinition(a, second, definitionOf(updated[0]!));
        expect(await replacement.registration()).toEqual({
          generation: replacement.generation,
          registrationId: expect.any(String),
          accepted: [second],
          refused: [],
        });
        await expectAbsent(b, first, second, AUTHORED);
        await markSibling('Sibling after A update');

        const uninstall = new UninstallFlow({
          dorkHome,
          extensionManager: {
            get: vi.fn(),
            disable: vi.fn().mockResolvedValue(undefined),
            forgetRunApproval: vi.fn().mockResolvedValue(undefined),
          },
          adapterManager: { removeAdapter: vi.fn() },
          logger: noopLogger,
        });
        await witnessStep('remove package from A', () =>
          uninstall.uninstall({ name: PACKAGE, projectPath: workspaceA })
        );
        expect(await readProjectInstalls(dorkHome)).toEqual([]);
        expect(await readOpenCodePackageCommands(workspaceA)).toEqual([]);
        const removed = await witnessStep('publish empty catalog', () =>
          manager!.installedCommands.publish(workspaceA)
        );
        expect(await removed.registration()).toBeUndefined();
        await expectDefinition(a, second, definitionOf(updated[0]!));
        await refreshA(2);
        await expectAbsent(a, first, second);
        await expectAbsent(b, first, second, AUTHORED);
        await expectDefinition(a, conflict, { description: undefined, template: GLOBAL_TEMPLATE });
        await markSibling('Sibling after A removal');
        expect(starts).toBe(1);
        expect(streamDrops).toEqual([]);

        expect(await removed.registration()).toEqual({
          generation: removed.generation,
          registrationId: expect.any(String),
          accepted: [],
          refused: [],
        });
        expect(await siblingPublication.registration()).toEqual(sibling);
      } finally {
        subscription.unsubscribe();
      }
    }
  );
});
