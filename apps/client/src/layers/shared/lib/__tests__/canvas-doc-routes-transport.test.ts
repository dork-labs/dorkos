// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Transport } from '@dorkos/shared/transport';
import { HttpTransport } from '../transport';

const route = {
  id: 'helper',
  on: 'task.*',
  to: 'agent:atlas',
  turn: 'immediate',
  destination: { kind: 'agent', agentId: 'atlas', agentName: 'Atlas' },
  needsPerson: true,
  state: 'no_grant',
  grant: null,
  waiting: null,
};
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const call = (index = 0) => vi.mocked(fetch).mock.calls[index]!;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('document route controls over HTTP', () => {
  it('reads one document’s routes and refuses a list for another document', async () => {
    const transport: Transport = new HttpTransport('/api');
    vi.mocked(fetch).mockResolvedValueOnce(json({ documentId: 'doc 1', routes: [route] }));
    expect((await transport.getCanvasDocRoutes('doc 1')).routes).toHaveLength(1);
    expect(String(call()[0])).toContain('/api/canvas/docs/doc%201/routes');
    vi.mocked(fetch).mockResolvedValueOnce(json({ documentId: 'other', routes: [] }));
    await expect(transport.getCanvasDocRoutes('doc 1')).rejects.toThrow('another document');
  });

  it('posts the review and refuses one for a different expiry', async () => {
    const transport: Transport = new HttpTransport('/api');
    const expiresAt = '2026-10-18T15:00:00.000Z';
    const review = {
      documentId: 'doc',
      routeId: 'helper',
      on: 'task.*',
      destination: route.destination,
      allowedTypes: ['task.*'],
      limits: { envelopeBytes: 16384, eventsPerMinute: 60, turnsPerHour: 10 },
      expiresAt,
      reviewHash: 'c'.repeat(64),
    };
    vi.mocked(fetch).mockResolvedValueOnce(json(review));
    expect((await transport.reviewCanvasDocRoute('doc', 'helper', { expiresAt })).reviewHash).toBe(
      'c'.repeat(64)
    );
    expect(String(call()[0])).toContain('/api/canvas/docs/doc/routes/helper/review');
    expect(call()[1]).toMatchObject({ method: 'POST', body: JSON.stringify({ expiresAt }) });
    vi.mocked(fetch).mockResolvedValueOnce(
      json({ ...review, expiresAt: '2026-10-19T15:00:00.000Z' })
    );
    await expect(transport.reviewCanvasDocRoute('doc', 'helper', { expiresAt })).rejects.toThrow();
  });

  it('sends only the reviewed expiry and hash when approving, and nothing but the route when turning off', async () => {
    const transport: Transport = new HttpTransport('/api');
    vi.mocked(fetch).mockImplementation(async () => json({ route }));
    const body = { expiresAt: '2026-10-18T15:00:00.000Z', reviewHash: 'c'.repeat(64) };
    await transport.approveCanvasDocRoute('doc', 'helper', body);
    expect(String(call(0)[0])).toContain('/routes/helper/grant');
    expect(call(0)[1]).toMatchObject({ method: 'PUT', body: JSON.stringify(body) });
    await transport.revokeCanvasDocRoute('doc', 'helper');
    expect(String(call(1)[0])).toContain('/routes/helper/grant');
    expect(call(1)[1]).toMatchObject({ method: 'DELETE' });
    expect(call(1)[1]).not.toHaveProperty('body');
    await expect(transport.revokeCanvasDocRoute('doc', 'other')).rejects.toThrow('another route');
  });
});

describe('document work review over HTTP', () => {
  const change = {
    batchId: 'batch 1',
    routeId: 'helper',
    action: 'replayed',
    previousStatus: 'in_doubt',
    nextBatchId: 'batch-2',
  };

  it('reads one document’s work and refuses a list for another document', async () => {
    const transport: Transport = new HttpTransport('/api');
    const item = { batchId: 'b1', routeId: 'r', status: 'expired', eventCount: 1, replay: 'ready' };
    const page = (documentId: string, nextCursor: string | null = null) =>
      json({ documentId, items: [{ ...item, since: '2026-10-18T15:00:00Z' }], nextCursor });
    // An item updated while paging comes again on the next page: it is shown once.
    vi.mocked(fetch)
      .mockResolvedValueOnce(page('doc 1', 'c1'))
      .mockResolvedValueOnce(page('doc 1'));
    expect((await transport.getCanvasDocWork('doc 1')).items.map((i) => i.batchId)).toEqual(['b1']);
    expect(String(call(0)[0])).toContain('/api/canvas/docs/doc%201/work?limit=50');
    vi.mocked(fetch).mockResolvedValueOnce(page('other'));
    await expect(transport.getCanvasDocWork('doc 1')).rejects.toThrow('another document');
  });

  it('sends only the confirmation when replaying, the one status when setting aside, and checks the answer', async () => {
    const transport: Transport = new HttpTransport('/api');
    vi.mocked(fetch).mockImplementation(async () => json(change));
    await transport.replayCanvasDocWork('doc', 'batch 1', { confirmRepeat: true });
    expect(String(call(0)[0])).toContain('/api/canvas/docs/doc/work/batch%201/replay');
    expect(call(0)[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ confirmRepeat: true }),
    });
    await transport.clearCanvasDocWork('doc', 'batch 1');
    expect(String(call(1)[0])).toMatch(/\/work\/batch%201$/);
    expect(call(1)[1]).toMatchObject({ method: 'PATCH', body: '{"status":"set-aside"}' });
    await expect(transport.clearCanvasDocWork('doc', 'other')).rejects.toThrow('other work');
  });
});
