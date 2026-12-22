import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getDb } from '@/db/client';
import {
  HEARTBEAT_TELEMETRY_RATE_LIMIT,
  resetHeartbeatTelemetryRateLimit,
} from '@/lib/telemetry/heartbeat-rate-limit';

import { POST } from '../route';

vi.mock('@/db/client', () => ({
  getDb: vi.fn(),
}));

const VALID_HEARTBEAT = {
  instanceId: '7c6d2b9a-9f44-4f3a-bf67-3f3aa6bbf7c4',
  dorkosVersion: '0.46.0',
  os: 'darwin-arm64',
  runtimesConfigured: ['claude-code', 'codex'],
  tunnelEnabled: false,
  cloudLinked: false,
  counts: { agents: '2-5', tasks: '2-5', relayAdapters: '1' },
};

/**
 * Fake keyed store that mimics `insert().values(row).onConflictDoUpdate({...})`
 * as a real upsert on `instanceId`. A first ping inserts; later pings from the
 * same id update the same key. `store.size` is therefore the distinct-instance
 * row count — the exact property the schema's UNIQUE(instance_id) guarantees.
 */
function createUpsertStore() {
  const store = new Map<string, Record<string, unknown>>();
  const conflictSpy = vi.fn();
  const insert = vi.fn(() => ({
    values: (row: Record<string, unknown>) => ({
      onConflictDoUpdate: (args: { set: Record<string, unknown> }) => {
        conflictSpy(args);
        const key = String(row.instanceId);
        if (store.has(key)) {
          store.set(key, { ...store.get(key), ...args.set });
        } else {
          store.set(key, { ...row });
        }
        return Promise.resolve(undefined);
      },
    }),
  }));
  return { store, insert, conflictSpy };
}

let db: ReturnType<typeof createUpsertStore>;
let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  db = createUpsertStore();
  vi.mocked(getDb).mockReturnValue({ insert: db.insert } as never);
  consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  resetHeartbeatTelemetryRateLimit();
});

afterEach(() => {
  consoleErrorSpy.mockRestore();
  vi.clearAllMocks();
});

function makeRequest(
  body: unknown,
  init: { rawBody?: string; headers?: Record<string, string> } = {}
): Request {
  const { rawBody, headers } = init;
  return new Request('https://dorkos.ai/api/telemetry/heartbeat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: rawBody ?? JSON.stringify(body),
  });
}

describe('POST /api/telemetry/heartbeat', () => {
  describe('input validation', () => {
    it('rejects malformed JSON with 400', async () => {
      const res = await POST(makeRequest(undefined, { rawBody: '{not json' }));
      expect(res.status).toBe(400);
      expect(db.insert).not.toHaveBeenCalled();
    });

    it('rejects a payload missing required fields with 400', async () => {
      const noCounts: Record<string, unknown> = { ...VALID_HEARTBEAT };
      delete noCounts.counts;
      const res = await POST(makeRequest(noCounts));
      expect(res.status).toBe(400);
      expect(db.insert).not.toHaveBeenCalled();
    });

    it('rejects a non-uuid instanceId with 400', async () => {
      const res = await POST(makeRequest({ ...VALID_HEARTBEAT, instanceId: 'nope' }));
      expect(res.status).toBe(400);
    });

    it('rejects an unknown key with 400, rather than dropping it and storing the rest', async () => {
      const res = await POST(makeRequest({ ...VALID_HEARTBEAT, plan: 'team' }));
      expect(res.status).toBe(400);
      expect(db.insert).not.toHaveBeenCalled();
    });

    it('rejects a content key, even one nested in counts, with 400', async () => {
      const topLevel = await POST(makeRequest({ ...VALID_HEARTBEAT, cwd: '/Users/sam/acme' }));
      const nested = await POST(
        makeRequest({ ...VALID_HEARTBEAT, counts: { ...VALID_HEARTBEAT.counts, agentName: 'ops' } })
      );
      expect([topLevel.status, nested.status]).toEqual([400, 400]);
      expect(db.insert).not.toHaveBeenCalled();
    });
  });

  describe('counts from older installs (DOR-5655)', () => {
    it('stores an old exact count as its range, field by field, never the number', async () => {
      const old = { ...VALID_HEARTBEAT, counts: { agents: 37, tasks: '0', relayAdapters: 1 } };
      expect((await POST(makeRequest(old))).status).toBe(200);
      expect(db.store.get(VALID_HEARTBEAT.instanceId)).toMatchObject({
        countAgents: '21-50',
        countTasks: '0',
        countRelayAdapters: '1',
      });
    });

    it.each([['37'], [-1], [2.5], [2_000_000], ['a few'], ['x'.repeat(65)]])(
      'refuses a count of %j with 400',
      async (agents) => {
        const bad = { ...VALID_HEARTBEAT, counts: { ...VALID_HEARTBEAT.counts, agents } };
        expect((await POST(makeRequest(bad))).status).toBe(400);
        expect(db.store.size).toBe(0);
      }
    );
  });

  describe('upsert persistence (bounded, last-seen)', () => {
    it('upserts a valid heartbeat and returns 200', async () => {
      const res = await POST(makeRequest(VALID_HEARTBEAT));
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({ ok: true });

      expect(db.store.size).toBe(1);
      expect(db.store.get(VALID_HEARTBEAT.instanceId)).toMatchObject({
        instanceId: VALID_HEARTBEAT.instanceId,
        dorkosVersion: '0.46.0',
        countAgents: '2-5',
        countTasks: '2-5',
        countRelayAdapters: '1',
      });
      // The conflict clause refreshes receivedAt and the mutable payload.
      const conflictArgs = db.conflictSpy.mock.calls[0]?.[0] as { set: Record<string, unknown> };
      expect(conflictArgs.set).toHaveProperty('receivedAt');
      expect(conflictArgs.set).toHaveProperty('dorkosVersion', '0.46.0');
    });

    it('repeated pings from the same instanceId keep exactly one row', async () => {
      await POST(makeRequest(VALID_HEARTBEAT));
      await POST(makeRequest({ ...VALID_HEARTBEAT, dorkosVersion: '0.47.0' }));
      await POST(makeRequest({ ...VALID_HEARTBEAT, dorkosVersion: '0.48.0' }));

      expect(db.store.size).toBe(1);
      // Last write wins on the mutable fields.
      expect(db.store.get(VALID_HEARTBEAT.instanceId)).toMatchObject({
        dorkosVersion: '0.48.0',
      });
    });

    it('a different instanceId adds a distinct row', async () => {
      await POST(makeRequest(VALID_HEARTBEAT));
      await POST(
        makeRequest({ ...VALID_HEARTBEAT, instanceId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d' })
      );

      expect(db.store.size).toBe(2);
    });

    it('still returns 200 when the database upsert fails', async () => {
      vi.mocked(getDb).mockReturnValue({
        insert: () => ({
          values: () => ({
            onConflictDoUpdate: () => Promise.reject(new Error('neon down')),
          }),
        }),
      } as never);

      const res = await POST(makeRequest(VALID_HEARTBEAT));
      expect(res.status).toBe(200);
      expect(consoleErrorSpy).toHaveBeenCalled();
    });
  });

  describe('privacy — request headers are never persisted', () => {
    it('ignores IP / cookie / user-agent headers entirely', async () => {
      await POST(
        makeRequest(VALID_HEARTBEAT, {
          headers: {
            'x-forwarded-for': '1.2.3.4',
            cookie: 'session=abc',
            'user-agent': 'SuperSecretAgent/1.0',
          },
        })
      );

      const serialized = JSON.stringify(Object.fromEntries(db.store));
      expect(serialized).not.toContain('1.2.3.4');
      expect(serialized).not.toContain('abc');
      expect(serialized).not.toContain('SuperSecretAgent');
    });
  });
});

describe('POST /api/telemetry/heartbeat — rate limiting', () => {
  const ip = { 'x-real-ip': '203.0.113.60' };

  it('lets one IP through up to the limit, then answers 429', async () => {
    for (let i = 0; i < HEARTBEAT_TELEMETRY_RATE_LIMIT; i += 1) {
      const body = { ...VALID_HEARTBEAT, dorkosVersion: `0.47.${i}` };
      expect((await POST(makeRequest(body, { headers: ip }))).status).toBe(200);
    }
    const upsertsBefore = db.insert.mock.calls.length;

    const blocked = await POST(makeRequest(VALID_HEARTBEAT, { headers: ip }));
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('600');
    // The throttled heartbeat never reaches the table.
    expect(db.insert.mock.calls.length).toBe(upsertsBefore);
  });

  it('bounds a UUID spray, which is the abuse the upsert cannot stop', async () => {
    // Every fake UUID looks like a fresh install, so the upsert mints a row
    // per spray. The throttle is what makes the spray finite.
    for (let i = 0; i < HEARTBEAT_TELEMETRY_RATE_LIMIT; i += 1) {
      const instanceId = `a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4${i.toString().padStart(3, '0')}`;
      await POST(makeRequest({ ...VALID_HEARTBEAT, instanceId }, { headers: ip }));
    }
    const sprayed = await POST(
      makeRequest(
        { ...VALID_HEARTBEAT, instanceId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4fff' },
        { headers: ip }
      )
    );
    expect(sprayed.status).toBe(429);
  });

  it("does not charge one IP for another IP's heartbeats", async () => {
    for (let i = 0; i <= HEARTBEAT_TELEMETRY_RATE_LIMIT; i += 1) {
      await POST(makeRequest(VALID_HEARTBEAT, { headers: ip }));
    }
    expect((await POST(makeRequest(VALID_HEARTBEAT, { headers: ip }))).status).toBe(429);

    const bystander = await POST(
      makeRequest(VALID_HEARTBEAT, { headers: { 'x-real-ip': '203.0.113.61' } })
    );
    expect(bystander.status).toBe(200);
  });
});
