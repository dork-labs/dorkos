/**
 * End-to-end approval flow for an externally-initiated marketplace install
 * (spec `agent-trust` §3.3).
 *
 * This is the path that replaced `POST /api/marketplace/confirmations/:token`:
 * the agent asks, the operator sees the request in `GET /api/approvals/pending`
 * and answers it BY APPROVAL ID through `POST /api/approvals/:id/decision`,
 * and only then does the agent's retry succeed. Deciding by id rather than by
 * token is the point — the agent holds the token, so a decide-by-token route
 * would let a requester approve itself.
 *
 * @vitest-environment node
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Server } from 'node:http';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import { ApprovalService } from '../../services/core/approvals/index.js';
import { eventFanOut } from '../../services/core/event-fan-out.js';
import { TokenConfirmationProvider } from '../../services/marketplace-mcp/confirmation-provider.js';
import { createInstallHandler } from '../../services/marketplace-mcp/tool-install.js';
import type { InstallerLike } from '../../services/marketplace/installer/marketplace-installer.js';
import type { MarketplaceMcpDeps } from '../../services/marketplace-mcp/marketplace-mcp-tools.js';
import { createApprovalsRoutes } from '../approvals.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';

// The routes are served through the `/api` chain, whose host guard and session
// gate read the login setting: off, as on a fresh install.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn(() => undefined), set: vi.fn() },
}));

/** An empty permission preview — this test is about the gate, not the effects. */
const EMPTY_PREVIEW = {
  fileChanges: [],
  extensions: [],
  hooks: [],
  unreadableHooks: [],
  mcpServers: [],
  lspServers: [],
  monitors: [],
  executables: [],
  skillTools: [],
  skillCommands: [],
  skippedLinks: [],
  unreadableDeclarations: [],
  npmDependencies: [],
  schedules: [],
  secrets: [],
  externalHosts: [],
  requires: [],
  conflicts: [],
};

/** Parse the JSON payload out of an MCP text-content result. */
function parsePayload<T>(result: { content: { text: string }[] }): T {
  return JSON.parse(result.content[0].text) as T;
}

describe('marketplace install → cockpit approval → retry', () => {
  const target = swappableServer();
  let approvals: ApprovalService;
  let installer: InstallerLike;
  let handler: ReturnType<typeof createInstallHandler>;
  let server: Server;

  beforeEach(() => {
    const db = createTestDb();
    approvals = new ApprovalService(db);
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});

    installer = {
      // A real (empty) staged directory: the card binds its files (DOR-2306).
      preview: vi.fn().mockResolvedValue({
        preview: EMPTY_PREVIEW,
        manifest: { name: 'sentry-monitor', version: '1.0.0', type: 'plugin' },
        packagePath: mkdtempSync(join(tmpdir(), 'approval-flow-staged-')),
      }),
      install: vi.fn().mockResolvedValue({
        packageName: 'sentry-monitor',
        version: '1.0.0',
        type: 'plugin',
        installPath: '/tmp/sentry-monitor',
        warnings: [],
      }),
    };
    handler = createInstallHandler({
      installer,
      confirmationProvider: new TokenConfirmationProvider(approvals),
      onPluginsChanged: () => {},
      consent: { settle: vi.fn(async () => {}), removed: vi.fn() },
    } as unknown as MarketplaceMcpDeps);

    // Local login off: the DEFAULT posture, and therefore the one this flow has to
    // work in. Who may decide is `resolveDecisionAuthority`; see its module TSDoc.
    server = target.mount(
      honoGroupListener({
        path: '/api/approvals',
        routes: createApprovalsRoutes(approvals, { isLoginEnabled: () => false }),
      })
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('installs only after a person grants the approval by id', async () => {
    // 1. The agent asks. Nothing is installed yet.
    const first = await handler({ name: 'sentry-monitor', marketplace: 'community' });
    const { status, confirmationToken } = parsePayload<{
      status: string;
      confirmationToken: string;
    }>(first);
    expect(status).toBe('requires_confirmation');
    expect(installer.install).not.toHaveBeenCalled();

    // 2. The operator sees it on the card, with a summary they can act on.
    const pending = await request(server).get('/api/approvals/pending');
    expect(pending.status).toBe(200);
    expect(pending.body.approvals).toHaveLength(1);
    expect(pending.body.approvals[0]).toMatchObject({
      capabilityId: 'marketplace.install',
      // Caller-supplied values are quoted on the card so an injected one cannot
      // forge a second field (`approval-summary.ts`).
      summary: 'Install "sentry-monitor" from "community"',
    });
    // The token the agent holds is never echoed to the cockpit.
    expect(pending.text).not.toContain(confirmationToken);

    // 3. They allow it, by approval id.
    const granted = await request(server)
      .post(`/api/approvals/${pending.body.approvals[0].approvalId}/decision`)
      .send({ answer: 'once' });
    expect(granted.status).toBe(200);
    expect(granted.body.outcome).toBe('granted');

    // 4. The agent retries with its token and the install runs.
    const second = await handler({
      name: 'sentry-monitor',
      marketplace: 'community',
      confirmationToken,
    });
    expect(parsePayload<{ status: string }>(second).status).toBe('installed');
    expect(installer.install).toHaveBeenCalledTimes(1);

    // 5. The approval is spent and off the card; a replay installs nothing more.
    const afterwards = await request(server).get('/api/approvals/pending');
    expect(afterwards.body.approvals).toEqual([]);
    const replay = await handler({
      name: 'sentry-monitor',
      marketplace: 'community',
      confirmationToken,
    });
    expect(parsePayload<{ status: string }>(replay).status).toBe('declined');
    expect(installer.install).toHaveBeenCalledTimes(1);
  });

  it('installs nothing when the person refuses', async () => {
    const first = await handler({ name: 'sentry-monitor', marketplace: 'community' });
    const { confirmationToken } = parsePayload<{ confirmationToken: string }>(first);

    const pending = await request(server).get('/api/approvals/pending');
    const denied = await request(server)
      .post(`/api/approvals/${pending.body.approvals[0].approvalId}/decision`)
      .send({ answer: 'deny', reason: 'looks sketchy' });
    expect(denied.status).toBe(200);

    const second = await handler({
      name: 'sentry-monitor',
      marketplace: 'community',
      confirmationToken,
    });
    expect(parsePayload<{ status: string; reason: string }>(second)).toMatchObject({
      status: 'declined',
      reason: 'looks sketchy',
    });
    expect(installer.install).not.toHaveBeenCalled();
  });

  it('refuses to let the requesting agent grant its own approval', async () => {
    // Same app, but every request now carries a resolved agent identity — what
    // the `X-DorkOS-Agent` middleware attaches for an agent-originated call.
    const agentServer = target.mount(
      honoGroupListener(
        {
          path: '/api/approvals',
          routes: createApprovalsRoutes(approvals, { isLoginEnabled: () => false }),
        },
        {
          before: async (c, next) => {
            c.set('agentIdentity', {
              agentPath: '/Users/dev/agents/dorkbot',
              displayName: 'DorkBot',
              createdAt: new Date().toISOString(),
            });
            await next();
          },
        }
      )
    );

    const first = await handler({ name: 'sentry-monitor', marketplace: 'community' });
    const { confirmationToken } = parsePayload<{ confirmationToken: string }>(first);
    const pending = await request(agentServer).get('/api/approvals/pending');
    const approvalId = pending.body.approvals[0].approvalId;

    const selfGrant = await request(agentServer)
      .post(`/api/approvals/${approvalId}/decision`)
      .send({ answer: 'once' });
    expect(selfGrant.status).toBe(403);
    expect(selfGrant.body.code).toBe('person_only');

    const selfDeny = await request(agentServer)
      .post(`/api/approvals/${approvalId}/decision`)
      .send({ answer: 'deny' });
    expect(selfDeny.status).toBe(403);

    // Still pending, and the retry still cannot install.
    const second = await handler({
      name: 'sentry-monitor',
      marketplace: 'community',
      confirmationToken,
    });
    expect(parsePayload<{ status: string }>(second).status).toBe('requires_confirmation');
    expect(installer.install).not.toHaveBeenCalled();
  });
});
