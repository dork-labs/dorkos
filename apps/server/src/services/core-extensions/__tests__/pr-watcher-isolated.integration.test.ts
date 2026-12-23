/**
 * P29 (spec `one-wake-and-watchers` §11.1): PR Watcher, the first core mini app
 * that runs on its own. Staged from the real `core-extensions/pr-watcher/`
 * folder and compiled with the real compiler, it runs with no approval, in the
 * isolated host, off until a person turns it on; across that boundary its
 * `ctx.connections` reads GitHub and its `ctx.wakes` registers a watch for the
 * chat that called its tool. GitHub is a made-up pull request behind the
 * connection; the wake store is real (SQLite).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { ExtensionManifestSchema, type ExtensionRecord } from '@dorkos/extension-api';
import { checkDeclaredTools } from '@dorkos/extension-api/tool-check';
import { noopLogger } from '@dorkos/shared/logger';
import { EffectStore } from '../../runs/effects/effect-store.js';
import { WakeStore } from '../../runs/wakes/wake-store.js';
import { composeRegistry } from '../../core/capabilities/registry.js';
import { wireExtensionWakes } from '../../../startup/steps/capability-wiring/extension-wakes.js';
import { createDataProviderContext } from '../../extensions/extension-server-api-factory.js';
import { sealAgentTools } from '../../extensions/agent-tools/seal-agent-tools.js';
import { ExtensionCompiler } from '../../extensions/extension-compiler.js';
import { mayRunExtensionCode } from '../../extensions/extension-load-policy.js';
import { isolationOf } from '../../extensions/isolation/isolation-view.js';
import { extensionWakes } from '../../extensions/wakes/wake-port.js';
import { createExtensionWakes } from '../../extensions/wakes/extension-wakes.js';
import {
  cleanup,
  createHarness,
  makeHost,
  startOk,
  type Harness,
} from '../../extensions/isolation/__tests__/isolation-harness.js';
import { ensureCoreExtensions } from '../ensure-core-extensions.js';

const CHAT = 'chat-demo-7';
const ID = 'pr-watcher';

let h: Harness;
let wakes: WakeStore;
let record: ExtensionRecord;
let bundle: string;
let granted = true;
const reads: string[] = [];

beforeAll(async () => {
  h = await createHarness();
  const staged = await ensureCoreExtensions(h.dorkHome);
  expect(staged).toContainEqual({ id: ID, defaultEnabled: false, canDisable: true });
  const dir = path.join(h.dorkHome, 'extensions', ID);
  const manifest = ExtensionManifestSchema.parse(
    JSON.parse(await fs.readFile(path.join(dir, 'extension.json'), 'utf-8'))
  );
  record = {
    id: ID,
    manifest,
    status: 'enabled',
    scope: 'global',
    origin: 'core',
    path: dir,
    bundleReady: false,
    hasServerEntry: true,
    hasDataProxy: false,
    serverEntryPath: path.join(dir, 'server.ts'),
  };
  const compiled = await new ExtensionCompiler(path.join(h.tmp, 'cache')).compileServer(record);
  if (!('code' in compiled))
    throw new Error(`pr-watcher did not compile: ${JSON.stringify(compiled)}`);
  bundle = path.join(h.tmp, 'bundles', 'pr-watcher.js');
  await fs.writeFile(bundle, compiled.code);

  const db = createTestDb();
  wakes = new WakeStore(db, { effects: new EffectStore(db) });
  wireExtensionWakes(
    { wakes, store: { liveRunOf: () => ({ id: 'run-1' }) as never } },
    extensionWakes,
    () => undefined
  );
});

afterAll(async () => {
  await cleanup(h);
});

/** The person's GitHub connection, answering for one made-up open pull request. */
const connections = {
  status: async () => [{ service: 'github', granted }],
  read: async (operation: string) => {
    reads.push(operation);
    const data =
      operation === 'GITHUB_GET_A_PULL_REQUEST'
        ? { state: 'open', merged: false, head: { sha: 'ccccccc3' } }
        : operation === 'GITHUB_LIST_CHECK_RUNS_FOR_A_REF'
          ? { check_runs: [] }
          : [];
    return { status: 'success' as const, data };
  },
};

describe('PR Watcher runs on its own as a core mini app', () => {
  // Purpose: P29. A core copy runs with no approval, separately, with only the grants it declares.
  it('needs no approval and runs separately with only the wakes grant', async () => {
    expect(mayRunExtensionCode(record, {} as never)).toBe(true);
    const isolation = await isolationOf(record.manifest, {
      dorkHome: h.dorkHome,
      extensionDir: record.path,
    });
    expect(isolation).toMatchObject({ runtime: 'subprocess', net: [], run: [], agents: false });
    expect(record.manifest.serverCapabilities?.allow).toMatchObject({
      wakes: true,
      net: [],
      run: [],
      agents: false,
    });
  });

  // Purpose: P29 and P21. Across the boundary, the tool reads through ctx.connections and
  // registers through ctx.wakes for the calling chat; with no grant it says how to connect.
  it('reads GitHub through the connection and registers a watch for the calling chat', async () => {
    const toolChecks = checkDeclaredTools(record.manifest);
    const wakesApi = createExtensionWakes({
      extensionId: ID,
      appName: 'PR Watcher',
      manifest: record.manifest,
      reach: async () => null,
    });
    expect(wakesApi).toBeDefined();
    const built = createDataProviderContext({
      extensionId: ID,
      extensionDir: record.path,
      dorkHome: h.dorkHome,
      extensionName: 'PR Watcher',
      toolChecks,
      connections,
      wakes: wakesApi!,
    });
    const host = makeHost(h, {
      id: ID,
      bundle,
      extensionDir: record.path,
      overrides: { ctx: built.ctx, tools: toolChecks },
    });
    await startOk(host);
    const registry = composeRegistry([], { logger: noopLogger });
    sealAgentTools(ID, 'PR Watcher', toolChecks, built.tools).contribute(registry);

    granted = false;
    expect(
      await registry.invoke(
        'ext_pr_watcher.watch_pull_request',
        { pr: 'acme/site#123' },
        { sessionId: CHAT }
      )
    ).toBe('Connect GitHub and allow PR Watcher to read it in Settings, then ask again.');
    expect(reads).toEqual([]);

    granted = true;
    const answer = (await registry.invoke(
      'ext_pr_watcher.watch_pull_request',
      { pr: 'acme/site#123', hours: 24 },
      { sessionId: CHAT }
    )) as string;
    expect(answer).toMatch(
      /^Watching PR #123 in acme\/site until .+ UTC\. This chat wakes when it changes\.$/
    );
    expect(reads).toEqual([
      'GITHUB_GET_A_PULL_REQUEST',
      'GITHUB_LIST_CHECK_RUNS_FOR_A_REF',
      'GITHUB_LIST_REVIEWS_FOR_A_PULL_REQUEST',
    ]);
    const [watch] = wakes.list({ sessionId: CHAT });
    expect(watch).toMatchObject({
      extensionId: ID,
      label: 'PR #123 in acme/site',
      watchesRef: 'acme/site#123',
      state: 'active',
    });
    await host.stop();
  });
});
