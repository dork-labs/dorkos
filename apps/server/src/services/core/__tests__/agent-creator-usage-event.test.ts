/**
 * The anonymous `agent_created` usage event (DOR-5002): one per agent that is
 * new to the team, naming only its template and runtime; an adopted agent that
 * never left the team sends nothing.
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

  it('sends nothing for an adopted agent that is already on the team', async () => {
    const directory = path.join(tmpRoot, 'agents', 'ledger');
    await fs.mkdir(path.join(directory, '.dork'), { recursive: true });
    const input = { directory, name: 'ledger', skipTemplateDownload: true };
    const first = await createAgentWorkspace(input, undefined, { marketplace: true });
    expect(events).toEqual([
      { event: 'agent_created', properties: { template: 'custom', runtime: 'claude-code' } },
    ]);
    events.length = 0;

    const mesh = {
      syncFromDisk: vi.fn().mockResolvedValue({ status: 'synced' }),
      getByPath: () => ({ id: first.manifest.id }),
    };
    const again = await createAgentWorkspace(input, mesh as never, { marketplace: true });

    expect(again.adopted).toBe(true);
    expect(events).toEqual([]);
  });
});
