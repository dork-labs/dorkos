/** @vitest-environment node */
import { afterEach, beforeEach, describe, expect, it, vi, beforeAll } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { approvals, eq } from '@dorkos/db';
import { INVALID_CURSOR_DETAIL } from '@dorkos/shared/paging';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { ApprovalService } from '../../services/core/approvals/approval-service.js';
import { approvalGroups } from './approval-groups.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { declinedHooksCapability } from '../../services/core/approvals/doors/declined-hooks-capability.js';
import { noopLogger } from '@dorkos/shared/logger';
import { hookProjectionBinding } from '../../services/core/approvals/computer-asks/index.js';
import {
  describeHookProjection,
  HOOK_CARD_PRESENTATION,
  summariseHookProjection,
} from '../../services/harness/hook-card.js';
import { eventFanOut } from '../../services/core/event-fan-out.js';
import { wireTestConsent } from '../../services/core/approvals/computer-asks/__tests__/wire-test-asks.js';

// The space side's consent writes reach a config store, as at startup.
beforeAll(() => wireTestConsent());

const harnessConfig = vi.hoisted(() => ({
  value: { autoSync: true, approvedHooks: [] as string[], refusedHooks: [] as string[] },
}));
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    get: vi.fn((key: string) => (key === 'harness' ? harnessConfig.value : undefined)),
    set: vi.fn((key: string, value: typeof harnessConfig.value) => {
      if (key === 'harness') harnessConfig.value = value;
    }),
  },
}));
vi.mock('../../services/harness/project-with-consent.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  scanHookRequests: vi.fn(() => [full]),
}));
vi.mock('../../services/harness/ask-withheld-hooks.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  followReaskedHookRow: vi.fn(),
}));
const full = {
  projectPath: '/workspaces/cedar',
  packageName: 'lunar-hooks',
  hooks: [{ event: 'Stop', command: 'echo safe' }],
};
const input = () => ({
  ...hookProjectionBinding(full, true),
  summary: summariseHookProjection(full),
  detail: describeHookProjection(full),
  wholeRequest: { arguments: {} },
  passive: true,
  packageRequest: {
    kind: 'hooks' as const,
    presentation: HOOK_CARD_PRESENTATION,
    request: full,
    options: { notInstalledByDorkos: true },
  },
});
const target = swappableServer();
let db: ReturnType<typeof createTestDb>;
let service: ApprovalService;
beforeEach(() => {
  harnessConfig.value = { autoSync: true, approvedHooks: [], refusedHooks: [] };
  db = createTestDb();
  service = new ApprovalService(db);
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
});
afterEach(() => {
  db.$client.close();
  vi.restoreAllMocks();
});
/** The declined list, which the capability mount serves (DOR-4978). */
function declinedList() {
  const capabilities = [declinedHooksCapability];
  const registry = composeRegistry([{ name: 'approvals', capabilities }], {
    logger: noopLogger,
    approvalWithdrawDeps: { db, declinedHooks: (page) => service.declinedHooks(page) },
  });
  return {
    path: '/',
    routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }),
  };
}
function app(login: boolean, credential?: 'cookie' | 'api-key') {
  return target.mount(
    honoGroupListener(
      [
        ...approvalGroups(service, { dorkHome: '/test-home', isLoginEnabled: () => login }),
        declinedList(),
      ],
      {
        before: async (c, next) => {
          if (credential) {
            const keyId = credential === 'api-key' ? { credentialId: 'key-1' } : {};
            c.set('user', { userId: 'test-owner', credential, ...keyId });
          }
          await next();
        },
      }
    )
  );
}
function decline(packageName = full.packageName) {
  const request = { ...full, packageName };
  const base = input();
  const ticket = service.request({
    ...base,
    ...hookProjectionBinding(request, true),
    packageRequest: { ...base.packageRequest, request },
  });
  service.deny(ticket.approvalId);
  return ticket.approvalId;
}

describe('person-only individual hook reviews', () => {
  it('returns a safe declined row and creates one new pending request, without a token response', async () => {
    const id = decline();
    const server = app(true, 'cookie');
    const history = await request(server).get('/api/approvals/declined-hooks');
    expect(history.status).toBe(200);
    expect(history.body.approvals[0]).toMatchObject({
      approval: { approvalId: id },
      declineKind: 'refused',
      canAskAgain: true,
    });
    expect(history.text).not.toMatch(/tokenHash|packageRequest|inputHash/);
    const result = await request(server)
      .post(`/api/approvals/${id}/ask-again`)
      .send({ ids: ['other'], command: 'untrusted extra' });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true, approvalId: expect.any(String) });
    expect(service.listPending()).toHaveLength(1);
    expect(service.listPending()[0]?.detail).toBe(describeHookProjection(full));
    expect((await request(server).post(`/api/approvals/${id}/ask-again`)).status).toBe(409);
    expect(db.select().from(approvals).all()).toHaveLength(2);
  });

  it.each(['agent', 'approval-token', 'api-key', 'signed-out'] as const)(
    'refuses a %s caller before starting any review',
    async (kind) => {
      const id = decline();
      const server = app(
        kind !== 'agent' && kind !== 'approval-token',
        kind === 'api-key' ? 'api-key' : undefined
      );
      let attempt = request(server).post(`/api/approvals/${id}/ask-again`);
      if (kind === 'agent') attempt = attempt.set('X-DorkOS-Agent', 'test-agent');
      if (kind === 'approval-token') attempt = attempt.set('X-DorkOS-Approval', 'test-token');
      expect([401, 403]).toContain((await attempt).status);
      expect(db.select().from(approvals).all()).toHaveLength(1);
      expect(service.listPending()).toHaveLength(0);
    }
  );

  it('pages the history newest first, never brings back a replaced decline, and refuses a foreign cursor', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const at = (minute: number) => vi.setSystemTime(new Date(Date.UTC(2026, 0, 1, 0, minute)));
    at(1);
    decline();
    at(2);
    const solar = decline('solar-hooks');
    at(3);
    const newest = decline();
    vi.useRealTimers();
    const server = app(true, 'cookie');
    const read = (query: string) => request(server).get(`/api/approvals/declined-hooks${query}`);
    const first = await read('?limit=1');
    expect(
      first.body.approvals.map(
        (row: { approval: { approvalId: string } }) => row.approval.approvalId
      )
    ).toEqual([newest]);
    const second = await read(`?limit=1&cursor=${first.body.nextCursor}`);
    expect(
      second.body.approvals.map(
        (row: { approval: { approvalId: string } }) => row.approval.approvalId
      )
    ).toEqual([solar]);
    expect(second.body.nextCursor).toBeNull();
    const refused = await read('?cursor=not-ours');
    expect(refused.status).toBe(400);
    expect(refused.body.detail).toBe(INVALID_CURSOR_DETAIL);
  });

  it('keys a row whose stored request fails the shape check on its own: it shows, and hides nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.UTC(2026, 0, 1, 0, 1)));
    const valid = decline();
    vi.setSystemTime(new Date(Date.UTC(2026, 0, 1, 0, 2)));
    const shapeless = decline();
    vi.setSystemTime(new Date(Date.UTC(2026, 0, 1, 0, 3)));
    const unreadable = decline();
    vi.useRealTimers();
    // Same folder and package as `valid`, but no hooks list: the shape check refuses it.
    const stored = {
      kind: 'hooks',
      request: { projectPath: full.projectPath, packageName: full.packageName },
    };
    db.update(approvals)
      .set({ packageRequest: JSON.stringify(stored) })
      .where(eq(approvals.id, shapeless))
      .run();
    db.update(approvals)
      .set({ packageRequest: 'not json' })
      .where(eq(approvals.id, unreadable))
      .run();
    const history = await request(app(true, 'cookie')).get('/api/approvals/declined-hooks');
    const ids = history.body.approvals.map(
      (row: { approval: { approvalId: string } }) => row.approval.approvalId
    );
    expect(ids).toEqual([unreadable, shapeless, valid]);
  });

  it('stops a page at the scan cap with a cursor that reaches the rows past it', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const at = (minute: number) => vi.setSystemTime(new Date(Date.UTC(2026, 0, 1, 0, minute)));
    at(0);
    const solar = decline('solar-hooks');
    for (const minute of [1, 2]) {
      at(minute);
      decline();
    }
    at(3);
    const newest = decline();
    vi.useRealTimers();
    const ids = (page: ReturnType<typeof service.declinedHooks>) =>
      page.approvals.map((row) => row.approval.approvalId);
    // Two rows read: the newest lunar decline, then one it replaces. The cap ends the page short.
    const first = service.declinedHooks({ limit: 2, scanCap: 2 });
    expect([ids(first), first.next === null]).toEqual([[newest], false]);
    const second = service.declinedHooks({ after: first.next!, limit: 2 });
    expect([ids(second), second.next]).toEqual([[solar], null]);
  });

  it('pages the pending approvals in the order the app always showed, oldest first', async () => {
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    for (const second of [3, 2, 1]) {
      vi.setSystemTime(now - second * 1000);
      service.request({
        wholeRequest: { arguments: {} },
        capabilityId: 'files.write',
        inputHash: `h${second}`,
        summary: 'Save',
      });
    }
    vi.useRealTimers();
    const server = app(false);
    const ids: string[] = [];
    let cursor = '';
    do {
      const page = await request(server).get(`/api/approvals/pending?limit=1${cursor}`);
      ids.push(...page.body.approvals.map((card: { approvalId: string }) => card.approvalId));
      cursor = page.body.nextCursor ? `&cursor=${page.body.nextCursor}` : '';
    } while (cursor);
    expect(ids).toEqual(service.listPending().map((card) => card.approvalId));
    expect(ids).toHaveLength(3);
    expect((await request(server).get('/api/approvals/pending?cursor=nope')).status).toBe(400);
  });

  it('keeps approvals asked in one millisecond in the order they were asked, across pages', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() - 1000);
    const asked = [1, 2, 3, 4, 5, 6].map(
      (n) =>
        service.request({
          wholeRequest: { arguments: {} },
          capabilityId: 'files.write',
          inputHash: `same-${n}`,
          summary: 'Save',
        }).approvalId
    );
    vi.useRealTimers();
    const server = app(false);
    const ids: string[] = [];
    let cursor = '';
    do {
      const page = await request(server).get(`/api/approvals/pending?limit=2${cursor}`);
      ids.push(...page.body.approvals.map((card: { approvalId: string }) => card.approvalId));
      cursor = page.body.nextCursor ? `&cursor=${page.body.nextCursor}` : '';
    } while (cursor);
    expect(ids).toEqual(asked);
  });

  it('has no bulk re-ask route', async () => {
    decline();
    const result = await request(app(false))
      .post('/api/approvals/ask-again')
      .send({ approvalIds: ['one', 'two'] });
    expect(result.status).toBe(404);
    expect(service.listPending()).toHaveLength(0);
  });

  it('returns the separate incomplete outcome without changing the denied audit state', async () => {
    const ticket = service.request({
      wholeRequest: { arguments: {} },
      capabilityId: 'harness.project_hooks',
      inputHash: 'legacy',
      summary: 'old cut card',
    });
    const result = await request(app(false))
      .post(`/api/approvals/${ticket.approvalId}/decision`)
      .send({ answer: 'deny' });
    expect(result.body).toMatchObject({ outcome: 'incomplete' });
    expect(db.select().from(approvals).all()[0]).toMatchObject({
      state: 'denied',
      declineKind: 'incomplete',
    });
  });
});
