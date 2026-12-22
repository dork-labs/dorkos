/**
 * The anonymous `agent_created` usage event (DOR-5002): one per agent made new,
 * naming only its template and runtime. A marketplace install, adopted or not,
 * sends nothing (DOR-5723). A built-in template is covered in
 * `agent-templates/__tests__/template-gate.test.ts`, which fakes the download.
 *
 * Real config, real filesystem, sealed in one temp tree (`DORK_HOME` and
 * `HOME` both point inside it), like `agent-creator-marketplace.test.ts`.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';
import { createAgentWorkspace } from '../agent-creator.js';
import { initConfigManager } from '../config-manager.js';
import { initBoundary } from '../../../lib/boundary.js';
import { setProductEventSink } from '../../../lib/telemetry-events/product-events.js';

let tmpRoot: string;
let events: TelemetryEventInput[];

beforeEach(async () => {
  tmpRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-usage-')));
  const dorkHome = path.join(tmpRoot, 'dork-home');
  await fs.mkdir(dorkHome);
  await fs.mkdir(path.join(tmpRoot, 'fake-home'));
  vi.stubEnv('DORK_HOME', dorkHome);
  vi.stubEnv('HOME', path.join(tmpRoot, 'fake-home'));
  initConfigManager(dorkHome);
  await initBoundary(tmpRoot);
  events = [];
  setProductEventSink((e) => events.push(e));
});

afterEach(async () => {
  setProductEventSink(null);
  vi.unstubAllEnvs();
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

describe('agent_created usage event', () => {
  it('reports a new blank agent with its template and runtime only', async () => {
    const directory = path.join(tmpRoot, 'agents', 'scout');
    await createAgentWorkspace({ directory, name: 'scout' });

    expect(events).toEqual([
      { event: 'agent_created', properties: { template: 'blank', runtime: 'claude-code' } },
    ]);
  });

  // DOR-5723: a marketplace install is counted by the package install event,
  // never as an agent made new, whether or not the folder was an agent already.
  it('sends nothing for a marketplace agent install', async () => {
    const directory = path.join(tmpRoot, 'agents', 'ledger');
    await fs.mkdir(path.join(directory, '.dork'), { recursive: true });
    await createAgentWorkspace(
      { directory, name: 'ledger', skipTemplateDownload: true },
      undefined,
      {
        marketplace: true,
      }
    );

    expect(events).toEqual([]);
  });

  it('sends nothing when a marketplace install adopts the agent a folder already is', async () => {
    const directory = path.join(tmpRoot, 'agents', 'keeper');
    await fs.mkdir(path.join(directory, '.dork'), { recursive: true });
    const input = { directory, name: 'keeper', skipTemplateDownload: true };
    await createAgentWorkspace(input, undefined, { marketplace: true });
    events.length = 0;

    // Not on the team yet: the folder's own agent.json is adopted, not made new.
    const again = await createAgentWorkspace(input, undefined, { marketplace: true });

    expect(again.adopted).toBe(true);
    expect(events).toEqual([]);
  });
});
