import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import type { RelayCore } from '@dorkos/relay';
import type { StreamEvent } from '@dorkos/shared/types';
import { relayRoutesListener } from '../relay-routes-listener.js';
import { AdapterError, type AdapterManager } from '../../../services/relay/adapter-manager.js';
import { withStrangerMarkFlag } from '../../../services/rooms/__tests__/stranger-mark-flag.js';
import { countWhileRunning } from '../../../services/core/turn-power/live-outsider-turns.js';
import {
  createMockAdapterManager,
  createMockRelayCore,
  relayApp,
  server,
  target,
  useLoginOffConfig,
  type MockAdapterManager,
} from './relay.fixtures.js';

useLoginOffConfig();

describe('Adapter routes', () => {
  let relayCore: RelayCore;
  let adapterManager: MockAdapterManager;

  beforeEach(() => {
    relayCore = createMockRelayCore();
    adapterManager = createMockAdapterManager();
    target.mount(relayApp(relayCore, adapterManager));
  });

  it('pages the connections and the catalog each in its own order, each with its own cursor', async () => {
    // Config-file order, which is neither A to Z nor Z to A by id.
    const [tg, wh] = adapterManager.listAdapters();
    const config = [tg, { ...wh, config: { ...wh.config, id: 'aa-hook' } }, wh];
    vi.mocked(adapterManager.listAdapters).mockReturnValue(config);
    const first = await request(server).get('/api/relay/adapters?limit=2');
    const rest = await request(server).get(`/api/relay/adapters?cursor=${first.body.nextCursor}`);
    expect([...first.body.adapters, ...rest.body.adapters]).toEqual(config);
    expect(rest.body.nextCursor).toBeNull();
    const catalog = await request(server).get('/api/relay/adapters/catalog?limit=200');
    expect(catalog.body.entries).toEqual(adapterManager.getCatalog());
    const refused = await request(server).get(
      `/api/relay/adapters/catalog?cursor=${first.body.nextCursor}`
    );
    expect(refused.status).toBe(400);
  });

  it('returns a single adapter status', async () => {
    const res = await request(server).get('/api/relay/adapters/tg-main');

    expect(res.status).toBe(200);
    expect(res.body.config.id).toBe('tg-main');
  });

  it('does not mount the adapter routes without an adapter manager', async () => {
    target.mount(relayApp(relayCore));
    const res = await request(server).get('/api/relay/adapters');

    expect(res.status).toBe(404);
  });

  describe('enable, disable, reload', () => {
    it('enables an adapter', async () => {
      vi.mocked(adapterManager.getAdapter).mockReturnValueOnce({
        config: { id: 'tg-main', type: 'telegram', enabled: false, config: {} },
        status: { state: 'disabled' },
      } as unknown as ReturnType<AdapterManager['getAdapter']>);
      const res = await request(server).put('/api/relay/adapters/tg-main/enabled');

      expect(res.status).toBe(200);
      expect(vi.mocked(adapterManager.enable)).toHaveBeenCalledWith('tg-main');
    });

    it('disables an adapter', async () => {
      const res = await request(server).delete('/api/relay/adapters/tg-main/enabled');

      expect(res.status).toBe(200);
      expect(vi.mocked(adapterManager.disable)).toHaveBeenCalledWith('tg-main');
    });

    it('reloads the config', async () => {
      const res = await request(server).post('/api/relay/adapters/reloads');

      expect(res.status).toBe(200);
      expect(vi.mocked(adapterManager.reload)).toHaveBeenCalledOnce();
    });

    it.each([
      ['getCatalog', 'get', '/api/relay/adapters/catalog', 500],
      ['reload', 'post', '/api/relay/adapters/reloads', 500],
      ['testConnection', 'post', '/api/relay/adapters/config-tests', 500],
    ] as const)(
      'answers %s throwing with %i and a fixed sentence, never its message',
      async (method, verb, path, status) => {
        vi.mocked(adapterManager[method]).mockImplementation(() => {
          throw new Error('Unexpected failure');
        });

        const res = await request(server)
          [verb](path)
          .send({ type: 'telegram', config: { token: 'x' } });

        expect(res.status).toBe(status);
        expect(res.headers['content-type']).toContain('application/problem+json');
        expect(res.body.code).toBe('internal_error');
        expect(res.body.detail).toMatch(/^Couldn’t .*Try again\.$/);
        expect(JSON.stringify(res.body)).not.toContain('Unexpected failure');
      }
    );

    // Security S7 on DOR-4355 M3: an agent never turns a chat connection back on
    // over HTTP, and a marked turn is no exception. The owner's hold is in
    // `relay-adapter-enable-step-up.test.ts`.
    it('refuses a marked agent turn turning a connection back on', async () => {
      const agentPath = '/made-up/agents/porter';
      vi.mocked(adapterManager.getAdapter).mockReturnValue({
        config: { id: 'tg-off', type: 'telegram', enabled: false, config: {} },
        status: { state: 'disabled' },
      } as unknown as ReturnType<AdapterManager['getAdapter']>);
      target.mount(
        relayRoutesListener(
          { relayCore, adapterManager },
          {
            before: async (c, next) => {
              c.set('agentIdentity', {
                agentPath,
                displayName: 'Porter',
                createdAt: '2026-11-01T00:00:00.000Z',
              });
              await next();
            },
          }
        )
      );
      const turn = countWhileRunning(
        { cwd: agentPath },
        { outsider: true },
        (async function* () {
          yield { type: 'done', data: {} } as StreamEvent;
        })()
      );
      await turn.next();
      try {
        const res = await request(server)
          .put('/api/relay/adapters/tg-off/enabled')
          .set('X-DorkOS-Agent', 'agent-1');
        expect(res.status).toBe(403);
        expect(vi.mocked(adapterManager.enable)).not.toHaveBeenCalled();
      } finally {
        await turn.return(undefined);
      }
    });
  });

  // P19 (spec `one-wake-and-watchers` §10.6): a webhook only sends now, so the
  // path that took its incoming posts is gone, for a webhook and anything else.
  it.each(['wh-github', 'tg-main', 'wh-nobody'])(
    'answers a post to the old inbound webhook path for %s as not found',
    async (id) => {
      const res = await request(server)
        .post(`/api/relay/webhooks/${id}`)
        .set('Content-Type', 'application/json')
        .send('{}');

      expect(res.status).toBe(404);
      expect(res.body.code).toBe('not_found');
    }
  );

  describe('POST /api/relay/adapters', () => {
    it('returns 201 on success, written by a person', async () => {
      const res = await request(server)
        .post('/api/relay/adapters')
        .send({
          type: 'webhook',
          id: 'wh-new',
          config: { subject: 'relay.webhook.new' },
        });

      expect(res.status).toBe(201);
      expect(res.body).toEqual({ ok: true, id: 'wh-new' });
      expect(vi.mocked(adapterManager.addAdapter).mock.calls.at(-1)?.[5]).toBe('person');
    });

    it('lets only a person confirm a paused connection (DOR-3271)', async () => {
      const refused = await request(server)
        .post('/api/relay/adapters/wh-1/confirm-references')
        .set('X-DorkOS-Agent', 'agent-1');
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('person_only');
      expect(vi.mocked(adapterManager.confirmReferences)).not.toHaveBeenCalled();

      const missing = await request(server).post('/api/relay/adapters/wh-1/confirm-references');
      expect(missing.status).toBe(400);

      // This install has no owner yet, so the person at this computer confirms
      // with no sheet (Security on DOR-3467). With an owner it waits for
      // "Confirm it's you": `relay-confirm-step-up.test.ts`.
      vi.mocked(adapterManager.getCatalog).mockReturnValueOnce([
        {
          manifest: { displayName: 'Webhook' },
          instances: [{ id: 'wh-1', label: 'Deploy hooks' }],
        },
      ] as unknown as ReturnType<AdapterManager['getCatalog']>);
      const ok = await request(server)
        .post('/api/relay/adapters/wh-1/confirm-references')
        .send({ fingerprint: 'abc' });
      expect(ok.status).toBe(200);
      expect(vi.mocked(adapterManager.confirmReferences)).toHaveBeenCalledWith(
        'wh-1',
        'abc',
        false
      );

      const undoRefused = await request(server)
        .delete('/api/relay/adapters/wh-1/confirm-references')
        .set('X-DorkOS-Agent', 'agent-1');
      expect(undoRefused.status).toBe(403);
      const undo = await request(server).delete('/api/relay/adapters/wh-1/confirm-references');
      expect(undo.status).toBe(200);
      expect(vi.mocked(adapterManager.confirmReferences)).toHaveBeenLastCalledWith(
        'wh-1',
        null,
        true
      );
    });

    it('tells the manager an agent wrote it when the caller names an agent (DOR-3271)', async () => {
      // 'agent-1' resolves to no agent here, and the stranger-mark gate (on by default, DOR-4453)
      // refuses an unresolved agent header any typed secret. That gate is pinned in
      // relay-setting-step-up.test.ts; this case is about the writer label, so it runs with it off.
      await withStrangerMarkFlag(false, async () => {
        await request(server)
          .post('/api/relay/adapters')
          .set('X-DorkOS-Agent', 'agent-1')
          .send({
            type: 'webhook',
            id: 'wh-agent',
            config: { subject: 'relay.webhook.agent' },
          });
        await request(server)
          .patch('/api/relay/adapters/wh-agent/config')
          .set('X-DorkOS-Agent', 'agent-1')
          .send({ config: { outbound: { url: 'https://example.com/x' } } });
      });

      expect(vi.mocked(adapterManager.addAdapter).mock.calls.at(-1)?.[5]).toBe('agent');
      expect(vi.mocked(adapterManager.updateConfig).mock.calls.at(-1)?.[2]).toBe('agent');
    });

    it('names the refused fields by key, never their values', async () => {
      vi.mocked(adapterManager.addAdapter).mockRejectedValue(
        new AdapterError('Field token is bad: tok-secret-1', 'INVALID_CONFIG', 'tg-main', ['token'])
      );

      const res = await request(server)
        .post('/api/relay/adapters')
        .send({ type: 'telegram', id: 'tg-main', config: { token: 'x', mode: 'polling' } });

      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'invalid_request', fields: ['token'] });
      expect(JSON.stringify(res.body)).not.toContain('tok-secret-1');
    });

    // Each AdapterError code maps to its own problem, with a fixed sentence:
    // the error's own message (which can name a field or value) stays in the log.
    it.each([
      ['DUPLICATE_ID', 409, 'connection_id_taken'],
      ['INVALID_CONFIG', 400, 'invalid_request'],
      ['MULTI_INSTANCE_DENIED', 400, 'invalid_request'],
      ['START_FAILED', 502, 'connection_saved_not_started'],
    ] as const)('answers %s with %i %s', async (code, status, problemCode) => {
      vi.mocked(adapterManager.addAdapter).mockRejectedValue(new AdapterError('refused', code));

      const res = await request(server)
        .post('/api/relay/adapters')
        .send({ type: 'telegram', id: 'tg-main', config: { token: 'x', mode: 'polling' } });

      expect(res.status).toBe(status);
      expect(res.body.code).toBe(problemCode);
      expect(res.body).not.toHaveProperty('error');
      expect(JSON.stringify(res.body)).not.toContain('refused');
    });
  });

  describe('DELETE /api/relay/adapters/:id', () => {
    it('removes it and forgets its history (DOR-2604)', async () => {
      const res = await request(server).delete('/api/relay/adapters/wh-github');

      expect(res.status).toBe(200);
      // A person removing a connection is the one removal that forgets its history.
      expect(vi.mocked(adapterManager.removeAdapter)).toHaveBeenCalledWith('wh-github', {
        forgetHistory: true,
      });
    });

    it('returns 400 for built-in claude-code, before anything is held', async () => {
      vi.mocked(adapterManager.getAdapter).mockReturnValue({
        config: { id: 'claude-code', type: 'claude-code', builtin: true },
      } as never);

      const res = await request(server).delete('/api/relay/adapters/claude-code');

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
      expect(vi.mocked(adapterManager.removeAdapter)).not.toHaveBeenCalled();
    });

    it('refuses an agent and a key: only a person removes a connection (A1 ruling R6)', async () => {
      for (const headers of [
        { 'x-dorkos-agent': 'agent-token-abc' },
        { Authorization: 'Bearer made-up-key' },
      ]) {
        const res = await request(server).delete('/api/relay/adapters/wh-github').set(headers);
        expect(res.status).toBeGreaterThanOrEqual(401);
        expect(res.status).toBeLessThanOrEqual(403);
      }
      expect(vi.mocked(adapterManager.removeAdapter)).not.toHaveBeenCalled();
    });

    it('answers 404 for a connection that isn’t there', async () => {
      const res = await request(server).delete('/api/relay/adapters/nope');
      expect(res.status).toBe(404);
      expect(res.body.detail).toBe('That connection doesn’t exist.');
    });
  });

  it('updates a config as a person', async () => {
    const res = await request(server)
      .patch('/api/relay/adapters/tg-main/config')
      .send({ config: { token: 'new-token', mode: 'webhook' } });

    expect(res.status).toBe(200);
    expect(vi.mocked(adapterManager.updateConfig)).toHaveBeenCalledWith(
      'tg-main',
      { token: 'new-token', mode: 'webhook' },
      'person'
    );
  });

  describe('POST /api/relay/adapters/config-tests', () => {
    it.each([{ ok: true }, { ok: false, error: 'Connection refused' }])(
      'answers 200 with the outcome %j',
      async (outcome) => {
        vi.mocked(adapterManager.testConnection).mockResolvedValue(outcome);

        const res = await request(server)
          .post('/api/relay/adapters/config-tests')
          .send({ type: 'telegram', config: { token: 'test-token', mode: 'polling' } });

        expect(res.status).toBe(200);
        expect(res.body).toEqual(outcome);
        expect(vi.mocked(adapterManager.testConnection)).toHaveBeenCalledWith(
          'telegram',
          { token: 'test-token', mode: 'polling' },
          'person'
        );
      }
    );
  });
});
