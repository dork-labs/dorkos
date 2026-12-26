import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import type { AccountUsage } from '@dorkos/shared/account-usage';
import { wireRuntimeSettingsDoors } from '../runtime-settings-reader.js';
import { runtimeReadsDomain } from '../../services/core/runtime-doors/runtime-read-capabilities.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import type { AccountUsageStore } from '../../services/core/usage/account-usage-store.js';
import { setAccountUsageStore } from '../../services/core/usage/current-usage-store.js';
import type { RuntimeAccount } from '../../services/core/usage/runtime-accounts.js';
import { resetAccountProbeState } from '../../services/runtimes/claude-code/accounts/account-probe.js';
import { AGENT_IDENTITY_HEADER } from '../../lib/http/agent-identity-header.js';

// A capability the mount serves (`runtimes.check_account_usage`, DOR-4978).
wireRuntimeSettingsDoors();
const server = listeningServer(honoGroupListener(capabilityGroup(runtimeReadsDomain)));

const usage = { runtime: 'claude-code', accountId: 'work', state: 'unknown' } as AccountUsage;

/** A registered account whose folder does not exist, so the probe never starts the CLI. */
const work = {
  runtime: 'claude-code',
  id: 'work',
  path: '/nonexistent/claude-work',
  implicit: false,
  isDefault: false,
  routable: true,
} as RuntimeAccount;

function installStore(accounts: RuntimeAccount[]) {
  const store = {
    listAccounts: vi.fn().mockReturnValue(accounts),
    usageOfAccount: vi.fn().mockReturnValue(usage),
    record: vi.fn(),
  };
  setAccountUsageStore(store as unknown as AccountUsageStore);
  return store;
}

describe('POST /api/runtimes/claude-code/accounts/:id/usage-checks (spec claude-account-fleet D3)', () => {
  beforeEach(() => {
    // The route asks the config whether login is on before anything else.
    const dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dork-probe-route-'));
    fs.writeFileSync(path.join(dorkHome, 'config.json'), JSON.stringify({}), 'utf-8');
    initConfigManager(dorkHome);
  });

  afterEach(() => {
    setAccountUsageStore(undefined);
    resetAccountProbeState();
  });

  it('answers 200 with the account and how the probe went, recording nothing on a failure', async () => {
    const store = installStore([work]);
    const res = await request(server).post('/api/runtimes/claude-code/accounts/work/usage-checks');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ account: usage, probe: 'failed', reason: 'not-an-account' });
    expect(store.record).not.toHaveBeenCalled();
  });

  it('answers 404 not_found for an id nobody registered', async () => {
    installStore([work]);
    const res = await request(server).post(
      '/api/runtimes/claude-code/accounts/nobody/usage-checks'
    );
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body.code).toBe('not_found');
  });

  it('refuses a caller that names itself an agent, and starts nothing', async () => {
    const store = installStore([work]);
    const res = await request(server)
      .post('/api/runtimes/claude-code/accounts/work/usage-checks')
      .set(AGENT_IDENTITY_HEADER, 'any-agent-token');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('person_only');
    expect(store.listAccounts).not.toHaveBeenCalled();
    expect(store.record).not.toHaveBeenCalled();
  });

  it('answers 503 before the usage store is running', async () => {
    const res = await request(server).post('/api/runtimes/claude-code/accounts/work/usage-checks');
    expect(res.status).toBe(503);
  });
});
