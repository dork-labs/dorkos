import crypto from 'node:crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMockRelay } from '../../../__tests__/fixtures.js';
import { WEBHOOK_SERVER_SUBJECT_REFUSAL } from '@dorkos/shared/relay-schemas';
import { WebhookAdapter } from '../webhook-adapter.js';
import { runAdapterComplianceSuite } from '../../../testing/index.js';
import type { RelayPublisher } from '../../../types.js';
import { AdapterRegistry } from '../../../adapter-registry.js';

import { SECRET, OUTBOUND_URL, makeAdapter } from './webhook-adapter.fixtures.js';

describe('WebhookAdapter', () => {
  let adapter: WebhookAdapter;
  let relay: RelayPublisher;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-02-24T12:00:00.000Z'));
    adapter = makeAdapter();
    relay = createMockRelay();
  });

  afterEach(async () => {
    await adapter.stop();
    vi.useRealTimers();
  });

  // Constructor calls can bypass schema/loading checks; runtime effects must
  // still refuse persisted addresses outside the literal webhook namespace.
  describe.each([
    'relay.system.tasks.task-1',
    'relay.agent.codex.session',
    'relay.human.console',
    'relay.inbox.owner',
    'relay.doc.canvas-hash',
    'relay.webhook.*',
    'relay.webhook.x..y',
  ])('a persisted config aimed at %s', (subject) => {
    const legacy = () => makeAdapter({ subject });

    it('refuses to start, naming the rule', async () => {
      const refused = legacy();
      await expect(refused.start(relay)).rejects.toThrow(WEBHOOK_SERVER_SUBJECT_REFUSAL);
      expect(refused.getStatus().state).not.toBe('connected');
    });

    it('refuses to forward the server traffic it matches to the outbound URL', async () => {
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
      vi.stubGlobal('fetch', fetchMock);
      const result = await legacy().deliver('relay.system.tasks.task-1', {
        id: 'env-01',
        subject: 'relay.system.tasks.task-1',
        from: 'relay.system.tasks.scheduler',
        budget: {
          hopCount: 0,
          maxHops: 5,
          ancestorChain: [],
          ttl: Date.now() + 3600000,
          callBudgetRemaining: 10,
        },
        createdAt: new Date().toISOString(),
        payload: { prompt: 'secret schedule prompt' },
      });
      expect(result.success).toBe(false);
      expect(result.error).toBe(WEBHOOK_SERVER_SUBJECT_REFUSAL);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it('keeps a webhook connected when its active instance is registered twice', async () => {
    const registry = new AdapterRegistry();
    registry.setRelay(relay);
    registry.setLogger({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
    const start = vi.spyOn(adapter, 'start'),
      stop = vi.spyOn(adapter, 'stop');
    await registry.register(adapter);
    await registry.register(adapter);
    expect(registry.get(adapter.id)).toBe(adapter);
    expect(registry.getBySubject('relay.webhook.test.child')).toBe(adapter);
    expect(adapter.getStatus().state).toBe('connected');
    expect(start).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();
  });

  it.each(['relay.webhook.GitHub.alerts_1', 'relay.webhook.x', 'relay.webhook.x2'])(
    'starts and signs outbound HMAC at the valid address %s',
    async (subject) => {
      const valid = makeAdapter({ subject });
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
      vi.stubGlobal('fetch', fetchMock);
      try {
        await valid.start(relay);
        expect(valid.getStatus().state).toBe('connected');
        const payload = { text: 'valid namespace outbound' };
        const result = await valid.deliver(subject, {
          id: 'valid-namespace-envelope',
          subject,
          from: 'relay.agent.sender',
          budget: {
            hopCount: 0,
            maxHops: 5,
            ancestorChain: [],
            ttl: Date.now() + 3600000,
            callBudgetRemaining: 10,
          },
          createdAt: new Date().toISOString(),
          payload,
        });
        expect(result.success).toBe(true);
        expect(fetchMock).toHaveBeenCalledOnce();
        const [url, options] = fetchMock.mock.calls[0] as [
          string,
          RequestInit & { headers: Record<string, string> },
        ];
        expect(url).toBe(OUTBOUND_URL);
        expect(options.method).toBe('POST');
        expect(options.body).toBe(JSON.stringify(payload));
        expect(options.headers['X-Signature']).toBe(
          crypto
            .createHmac('sha256', SECRET)
            .update(`${options.headers['X-Timestamp']}.${options.body}`)
            .digest('hex')
        );
      } finally {
        await valid.stop();
        vi.unstubAllGlobals();
      }
    }
  );

  // --- Outbound delivery ---

  describe('deliver()', () => {
    beforeEach(async () => {
      await adapter.start(relay);
    });

    it('sends HTTP POST with correct HMAC headers', async () => {
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
      vi.stubGlobal('fetch', fetchMock);

      const envelope = {
        id: 'env-01',
        subject: 'relay.webhook.test',
        from: 'relay.agent.backend',
        budget: {
          hopCount: 0,
          maxHops: 5,
          ancestorChain: [],
          ttl: Date.now() + 3600000,
          callBudgetRemaining: 10,
        },
        createdAt: new Date().toISOString(),
        payload: { message: 'hello from relay' },
      };

      await adapter.deliver('relay.webhook.test', envelope);

      expect(fetchMock).toHaveBeenCalledOnce();
      const [url, options] = fetchMock.mock.calls[0] as [
        string,
        RequestInit & { headers: Record<string, string> },
      ];
      expect(url).toBe(OUTBOUND_URL);
      expect(options.method).toBe('POST');
      // Never followed: a redirect would carry the signed body and custom
      // headers to an address nobody approved (DOR-3271).
      expect(options.redirect).toBe('manual');
      expect(options.headers['Content-Type']).toBe('application/json');
      expect(options.headers['X-Signature']).toBeTruthy();
      expect(options.headers['X-Timestamp']).toBeTruthy();
      expect(options.headers['X-Nonce']).toBeTruthy();

      vi.unstubAllGlobals();
    });

    it('signs with the correct HMAC format (timestamp.body)', async () => {
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
      vi.stubGlobal('fetch', fetchMock);

      const payload = { text: 'signed message' };
      const envelope = {
        id: 'env-02',
        subject: 'relay.webhook.test',
        from: 'relay.agent.sender',
        budget: {
          hopCount: 0,
          maxHops: 5,
          ancestorChain: [],
          ttl: Date.now() + 3600000,
          callBudgetRemaining: 10,
        },
        createdAt: new Date().toISOString(),
        payload,
      };

      await adapter.deliver('relay.webhook.test', envelope);

      const [, options] = fetchMock.mock.calls[0] as [
        string,
        RequestInit & { headers: Record<string, string> },
      ];
      const { 'X-Signature': sig, 'X-Timestamp': ts } = options.headers;
      const body = JSON.stringify(payload);
      const message = `${ts}.${body}`;
      const expectedSig = crypto.createHmac('sha256', SECRET).update(message).digest('hex');

      expect(sig).toBe(expectedSig);

      vi.unstubAllGlobals();
    });

    it('returns failure result and sets error status on non-2xx HTTP response', async () => {
      const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 503 });
      vi.stubGlobal('fetch', fetchMock);

      const envelope = {
        id: 'e1',
        subject: 'relay.webhook.test',
        from: 'a',
        budget: {
          hopCount: 0,
          maxHops: 5,
          ancestorChain: [],
          ttl: Date.now() + 3600000,
          callBudgetRemaining: 10,
        },
        createdAt: new Date().toISOString(),
        payload: {},
      };

      const result = await adapter.deliver('relay.webhook.test', envelope);
      expect(result.success).toBe(false);
      expect(result.error).toContain('503');

      const status = adapter.getStatus();
      expect(status.errorCount).toBe(1);
      expect(status.lastError).toContain('503');

      vi.unstubAllGlobals();
    });
  });
});

// --- Adapter Compliance Suite ---
// Stub global fetch so outbound deliver() does not make real HTTP requests.

describe('WebhookAdapter compliance', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200 }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  runAdapterComplianceSuite({
    name: 'WebhookAdapter',
    createAdapter: () =>
      new WebhookAdapter('test-webhook', {
        subject: 'relay.webhook.test',
        outbound: { url: 'https://example.com/hook', secret: SECRET },
      }),
    deliverSubject: 'relay.webhook.test',
  });
});
