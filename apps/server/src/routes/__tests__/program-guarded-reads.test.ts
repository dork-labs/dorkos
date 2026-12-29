/**
 * A program is never the person, on a read too (DOR-5313, Security t2d). With
 * login off a read asks for no person session, so before this a request
 * carrying a live key passed every person-only read that `clearsTheAgentBar`
 * or `refuseUnlessAccountOwner` guards. The fix is in `clearsTheAgentBar`
 * itself; these rows prove it on the hand routes whose reads it changed, each
 * behind the real `/api` chain and its session gate, with a live key, and
 * each with the person's own answer beside it. The computers' reads and the
 * capability mount's read answers have their rows beside their own tests
 * (`computers.test.ts`, `capability-request-facts.test.ts`).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { initCloudLinkManager } from '../../services/core/auth/cloud-link.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import type { GlobalMcpStore } from '../../services/mesh/global-mcp/global-mcp-store.js';
import { debugReader } from '../debug.js';
import { cloudAccountDoors } from './cloud-account-doors.js';
import { computerReadsDomains } from '../../services/core/runtime-doors/computer-read-capabilities.js';
import { setDebugReader } from '../../services/core/runtime-doors/debug-read-capabilities.js';
import { localBrowserDoorDomain } from '../../services/core/runtime-doors/local-browser/local-browser-doors.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { globalMcpPersonDomain } from '../../services/mesh/global-mcp/global-mcp-person-capabilities.js';

const target = swappableServer();
const KEY = 'live-key-for-guarded-reads';

// The `/api` chain reads the real config: login off.
let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-program-guarded-reads-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());
// Spec right, setup changes (§8.7): this file tests each door's own answer to a key, so its key reaches all chats.
beforeEach(() => everyKeyReachesAll());
afterEach(() => installProgramReach(null));

useProgramKeys([{ bearer: KEY, keyId: 'key-guarded-reads', userId: 'user-program' }]);

/** The same read, once with the key and once as the person at this computer. */
async function both(url: string) {
  const program = await request(target.server).get(url).set('Authorization', `Bearer ${KEY}`);
  const person = await request(target.server).get(url);
  return { program, person };
}

describe('with login off, a key is refused where only the person reads', () => {
  // `debug.doc_channel_metrics` on the capability mount since DOR-4978, behind its
  // account-decision bar: a key is a program, refused before the handler.
  it('GET /api/debug/doc-channels (the account-decision bar)', async () => {
    const snapshot = { channels: [] };
    const deps = { docChannelMetrics: { readCommittedSnapshot: () => snapshot } };
    setDebugReader(debugReader(() => deps as never));
    const debug = computerReadsDomains.find((domain) => domain.name === 'debug')!;
    const owner = { kind: 'local_install', installationId: 'guarded-reads' } as const;
    const accountDecision = { resolveOwner: () => owner, loginEnabled: () => false };
    target.mount(honoGroupListener(capabilityGroup(debug, {}, { accountDecision })));
    const { program, person } = await both('/api/debug/doc-channels');
    expect(program.status).toBe(403);
    expect(program.body.code).toBe('person_only');
    expect(person.status).toBe(200);
    expect(person.body).toEqual(snapshot);
  });

  // `local-browser.get_modes` on the capability mount since DOR-4978, behind the
  // `local-browser` bar, which runs the agent bar a key fails.
  it('GET /api/local-browser/capabilities (the local-browser bar)', async () => {
    const localBrowserDoorDeps = {
      modes: () => ({ browsers: [] }) as never,
      profiles: {
        list: () => [],
        get: () => undefined,
        bind: () => undefined as never,
        unbind: () => undefined,
      },
      controls: {} as never,
      removal: {} as never,
      sharing: {} as never,
      refusalOf: () => undefined,
      audit: () => undefined,
    };
    target.mount(
      honoGroupListener(capabilityGroup(localBrowserDoorDomain, { localBrowserDoorDeps }))
    );
    const { program, person } = await both('/api/local-browser/capabilities');
    expect(program.status).toBe(403);
    expect(program.body.code).toBe('owner_only');
    expect(person.status).toBe(200);
    expect(person.body).toEqual({ browsers: [] });
  });

  // On the capability mount since DOR-4978: the handler asks the agent bar's answer first.
  describe('the global MCP servers (the agent bar)', () => {
    const store = {
      list: () => [{ name: 'files' }],
      has: (name: string) => name === 'files',
    } as never as GlobalMcpStore;
    beforeAll(() =>
      target.mount(
        honoGroupListener(
          capabilityGroup(globalMcpPersonDomain, {
            globalMcpPersonDeps: {
              store,
              ledger: {} as never,
              agents: () => [],
              ownerExists: () => true,
            },
          })
        )
      )
    );

    it.each([
      ['GET /api/mcp-servers', '/api/mcp-servers', { servers: [{ name: 'files' }] }],
      ['GET /api/mcp-servers/:name/allows', '/api/mcp-servers/files/allows', { allows: [] }],
    ])('%s', async (_label, url, answer) => {
      const { program, person } = await both(url);
      expect(program.status).toBe(403);
      expect(program.body.code).toBe('person_only');
      expect(person.status).toBe(200);
      expect(person.body).toEqual(answer);
    });
  });

  it('GET /api/cloud/account-link never shows a key the code waiting for approval', async () => {
    const manager = initCloudLinkManager();
    const pending = { userCode: 'WXYZ7890', verificationUri: 'https://x/activate', expiresAt: 'x' };
    vi.spyOn(manager, 'getStatus').mockReturnValue({ state: 'pending', pending } as never);
    // `cloud.get_account_link` on the capability mount since DOR-4978.
    target.mount(honoGroupListener(cloudAccountDoors()));
    const { program, person } = await both('/api/cloud/account-link');
    // A key that saw the code could link this computer to an account of its own.
    expect(program.status).toBe(200);
    expect(program.body).toEqual({ state: 'pending' });
    expect(person.status).toBe(200);
    expect(person.body.pending).toEqual(pending);
  });
});
