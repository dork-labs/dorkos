/**
 * An agent whose access was turned off meets the gate's own refusal
 * (`permission_blocked`, not approvable) on the doors network batch 1 moved onto
 * the capability mount (DOR-4978), before any handler runs. On purpose: a
 * revoked token reaches nothing above reading. The hand routes answered it
 * `operator_only`, or ran the crash report, the port check, a window's
 * missed-turn report, the terminal's open and close, and the claim feed's Ignore
 * and claim. One route
 * per area: the Inbox, push devices, crash reports, the port check, the chats
 * train's report, the terminal, the claim feed and the sign-in page (the Claude sign-in list's
 * row is in `account-signin.test.ts`).
 *
 * @vitest-environment node
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noopLogger } from '@dorkos/shared/logger';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { initConfigManager } from '../../services/core/config-manager.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import type { AgentIdentity } from '../../services/core/agent-identity/index.js';
import { pendingApprovalsDomain } from '../../services/core/approvals/doors/approval-pending-capability.js';
import { notificationReadDomain } from '../../services/notifications/reads/notification-read-capabilities.js';
import { pushDoorDomain } from '../../services/notifications/doors/push-door-capabilities.js';
import { clientErrorDomain } from '../../services/telemetry/reporters/client-error-capability.js';
import { workbenchPortCheckDomain } from '../../services/core/runtime-doors/port-check-capability.js';
import {
  chatWindowDomain,
  setChatWindowControl,
} from '../../services/core/runtime-doors/chat-window-capabilities.js';
import { setAppResourceControl } from '../../services/core/runtime-doors/chat-doors/chat-app-resource-capability.js';
import { terminalDomain } from '../../services/core/runtime-doors/terminal/terminal-capabilities.js';
import { harnessStatusDomain } from '../../services/core/runtime-doors/harness-status-capability.js';
import { extensionListDomain } from '../../services/extensions/http-capabilities/extension-list-capabilities.js';
import { shapeListDomain } from '../../services/shapes/shape-list-capability.js';
import { claimChatDomain } from '../../services/relay/claim-feed/claim-chat.js';
import { createSignInLandingDomain } from '../../services/core/sign-in-landing/sign-in-landing-capabilities.js';
import { sessionLocationDomain } from '../../services/core/runtime-doors/session-locations/session-location-capability.js';
import { extensionDecisionListDomain } from '../../services/extensions/http-capabilities/extension-decision-list-capability.js';
import { claimFeedDomain } from '../../services/relay/claim-feed/claim-feed-capabilities.js';

const REVOKED: AgentIdentity = {
  agentPath: '/projects/revoked',
  displayName: 'Revoked',
  createdAt: new Date().toISOString(),
  inactive: 'revoked',
};

const ran = vi.fn();
// Every chat readable, so only the gate stands between the agent and the report.
setChatWindowControl({
  mayReadChat: () => true,
  dailyCounts: ran,
  pendingInteractions: ran,
  reportStreamHealth: ran,
});
setAppResourceControl({ mayReadChat: () => true, read: ran });
const server = listeningServer(
  honoGroupListener(
    [
      capabilityGroup(notificationReadDomain, {
        notificationReadDeps: { service: { list: ran, markRead: ran, markAllRead: ran } as never },
      }),
      capabilityGroup(pushDoorDomain, {
        pushDoorDeps: {
          subscriptions: { upsert: ran, remove: ran } as never,
          channel: {} as never,
        },
      }),
      capabilityGroup(clientErrorDomain, { clientErrorDeps: { capture: ran } }),
      capabilityGroup(workbenchPortCheckDomain, {
        portCheckDeps: { probe: ran, personalComputer: () => true, frameScripts: ran as never },
      }),
      capabilityGroup(chatWindowDomain),
      capabilityGroup(terminalDomain, { terminalDoorDeps: { create: ran, destroy: ran } }),
      capabilityGroup(sessionLocationDomain, {
        sessionLocationDeps: {
          store: {
            findByCwd: ran,
            countFor: ran,
            save: ran,
            owned: ran,
            allocateLocationChat: ran,
            allocateAgentChat: ran,
          },
          agentPath: ran,
        },
      }),
      // Reads the hand routes answered whoever asked (DOR-4978): they still do.
      capabilityGroup(pendingApprovalsDomain, {
        pendingApprovalDeps: {
          approvals: { pendingFolders: () => [], listPending: () => [] },
          resolveProjects: async () => undefined,
        },
      }),
      capabilityGroup(harnessStatusDomain, {
        harnessStatusDeps: { read: async () => ({ ok: false, refusal: 'missing' }) },
      }),
      capabilityGroup(extensionListDomain, {
        extensionPersonDeps: {
          manager: {} as never,
          broadcastReloaded: () => undefined,
          personActor: () => ({ actorType: 'user', actorLabel: 'You' }),
        },
      }),
      capabilityGroup(extensionDecisionListDomain, { extensionDecisionListDeps: {} }),
      // The claim feed (A1 train t6): Ignore ran for a revoked agent on the hand route.
      capabilityGroup(claimFeedDomain, {
        claimFeedDeps: { store: { list: ran, getById: ran, ignore: ran, block: ran } },
      }),
      capabilityGroup(claimChatDomain, {
        claimChatDeps: {
          store: { getById: ran, claim: ran },
          bindingStore: { create: ran, getById: ran },
        },
      }),
      // Try again on the page a sign-in ends on, which ran whoever asked.
      capabilityGroup(createSignInLandingDomain({ get: ran, retry: ran } as never)),
      // Forking a Shape and applying one, whose handlers would read through `ran`.
      capabilityGroup(shapeListDomain, {
        shapeListDeps: {
          dorkHome: '/nowhere',
          activeShape: ran,
          applyDeps: { manifestResolver: { resolve: ran } } as never,
          forkDeps: { dorkHome: '/nowhere', logger: noopLogger, getActiveShape: ran },
        },
      }),
    ],
    {
      before: async (c, next) => {
        c.set('agentIdentity', REVOKED);
        await next();
      },
    }
  )
);

describe('a revoked agent on the moved doors', () => {
  // The real config store in a throwaway home: the `/api` chain's host guard and
  // session gate read the login setting, which is off on a fresh install.
  let home: string;
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'dorkos-revoked-doors-'));
    initConfigManager(home);
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  it.each([
    ['patch', '/api/notifications/n-1', { read: true }],
    ['post', '/api/push/subscriptions', { endpoint: 'https://push.example/1', keys: {} }],
    ['post', '/api/errors', { name: 'TypeError' }],
    ['post', '/api/sign-in-landings/l-1/retries', {}],
    ['post', '/api/workbench/port-checks', { port: 5173 }],
    ['post', '/api/workbench/bridge', { kind: 'proxy', port: 5173, path: '/' }],
    // A window's missed-turn report (the chats train, t3).
    [
      'post',
      '/api/sessions/00000000-0000-4000-8000-000000000001/stream-health',
      { kind: 'silent-turn', silentMs: 1, lastSeq: 0, connectionState: 'connected' },
    ],
    // A tool server's app, which the server opens a client to read.
    [
      'post',
      '/api/sessions/00000000-0000-4000-8000-000000000001/mcp-app/resource',
      { serverName: 'made-up', uri: 'ui://made-up' },
    ],
    ['delete', '/api/terminal/t-1', {}],
    ['post', '/api/terminal', { cwd: '/projects/revoked' }],
    ['post', '/api/relay/unclaimed-chats/c-1/ignore', {}],
    ['post', '/api/relay/unclaimed-chats/c-1/binding', { agentId: 'agent-a' }],
    ['post', '/api/session-locations', { cwd: '/nowhere' }],
    ['post', '/api/session-locations/chats', { kind: 'registered-agent', agentId: 'made-up' }],
    ['post', '/api/session-locations/00000000-0000-4000-8000-000000000001/chats', {}],
    ['post', '/api/shapes/made-up/fork', { name: 'my-copy' }],
    ['post', '/api/shapes/made-up/applications', {}],
  ] as const)('%s %s is refused before its handler runs', async (method, path, body) => {
    const res = await request(server)[method](path).send(body);
    expect(res.status).toBe(403);
    // The gate's `permission_blocked` refusal, in the HTTP door's fixed words (`gateRefusalProblem`).
    expect(res.body).toMatchObject({
      code: 'forbidden',
      detail: 'This caller’s permissions block this action.',
      approvable: false,
    });
    expect(ran).not.toHaveBeenCalled();
  });

  it.each([
    ['/api/harness/status?projectPath=/nowhere', 404],
    ['/api/approvals/pending', 200],
    ['/api/extensions/trusted-sources', 200],
    // No Inbox here, so the read reaches its handler and says so.
    ['/api/extension-decisions', 503],
  ] as const)('reads %s as the hand route let it', async (path, status) => {
    const res = await request(server).get(path);
    expect(res.status).toBe(status);
  });
});
