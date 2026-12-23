/**
 * P19 (spec `one-wake-and-watchers` §10.6): a webhook saved before webhooks
 * stopped taking incoming posts. Its `adapters.json` entry still has an
 * `inbound` part with a secret. The loader rewrites the file once to
 * `{ subject, outbound }`, owner-only, with no inbound secret left; a later
 * load leaves it alone; and the webhook still sends to its address. (The old
 * inbound route's 404 is pinned by the route and contract tests.)
 *
 * Real file, real registry, real adapter; the outbound address is a loopback
 * listener, and the credential store is an in-memory one at the edge.
 */
import { createHmac } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdapterRegistry, type RelayEnvelope } from '@dorkos/relay';
import { AdapterManager } from '../adapter-manager.js';
import { loadAdapterConfig } from '../adapter-config.js';
import { logger } from '../../../lib/logger.js';

const INBOUND_SECRET = 'made-up-inbound-secret-for-p19';
const OUTBOUND_SECRET = 'made-up-outbound-secret-for-p19';
const SUBJECT = 'relay.webhook.made-up-service';

/** A loopback listener that keeps every request it takes. */
async function outboundSink() {
  const taken: { body: string; headers: http.IncomingHttpHeaders }[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (body += chunk));
    req.on('end', () => {
      taken.push({ body, headers: req.headers });
      res.writeHead(204).end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}/hook`,
    taken,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** The webhook entry as an older DorkOS saved it. */
function oldShapeEntry(url: string) {
  return {
    id: 'made-up-hook',
    type: 'webhook',
    enabled: true,
    config: {
      inbound: {
        subject: SUBJECT,
        secret: INBOUND_SECRET,
        previousSecret: `${INBOUND_SECRET}-old`,
      },
      outbound: { url, secret: OUTBOUND_SECRET },
    },
  };
}

/** The lines the loader logged saying a webhook was rewritten. */
function rewriteLines(): string[] {
  return vi
    .mocked(logger.info)
    .mock.calls.map(([line]) => String(line))
    .filter((line) => line.includes('no longer takes incoming posts'));
}

let directory: string;
let file: string;
let sink: Awaited<ReturnType<typeof outboundSink>>;
let manager: AdapterManager | undefined;

beforeEach(async () => {
  for (const level of ['info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
  directory = await mkdtemp(join(tmpdir(), 'webhook-rewrite-'));
  file = join(directory, 'adapters.json');
  sink = await outboundSink();
  // Left readable by others on purpose: the rewrite must still end owner-only.
  await writeFile(file, JSON.stringify({ adapters: [oldShapeEntry(sink.url)] }), { mode: 0o644 });
});

afterEach(async () => {
  await manager?.shutdown();
  manager = undefined;
  await sink.close();
  await rm(directory, { recursive: true, force: true });
});

describe('a webhook saved with an inbound part (P19)', () => {
  it('is rewritten once to { subject, outbound }, owner-only, with no inbound secret left', async () => {
    const loaded = await loadAdapterConfig(file);

    expect(loaded.unparsed).toEqual([]);
    expect(loaded.adapters).toHaveLength(1);
    expect(loaded.adapters[0]!.config).toEqual({
      subject: SUBJECT,
      outbound: { url: sink.url, secret: OUTBOUND_SECRET },
    });
    const text = await readFile(file, 'utf8');
    expect(JSON.parse(text).adapters[0].config).toEqual({
      subject: SUBJECT,
      outbound: { url: sink.url, secret: OUTBOUND_SECRET },
    });
    expect(text).not.toContain(INBOUND_SECRET);
    expect(text).not.toContain('inbound');
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
    // One line, naming the webhook and never a secret.
    expect(rewriteLines()).toHaveLength(1);
    expect(rewriteLines()[0]).toContain("'made-up-hook'");
    expect(rewriteLines()[0]).not.toContain(INBOUND_SECRET);

    // A later load finds nothing to rewrite: the file is the same file, untouched.
    const before = await stat(file);
    const again = await loadAdapterConfig(file);
    const after = await stat(file);
    expect(again.adapters[0]!.config).toEqual(loaded.adapters[0]!.config);
    expect(await readFile(file, 'utf8')).toBe(text);
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(rewriteLines()).toHaveLength(1);
  });

  it('still sends to its address once the manager has loaded it', async () => {
    const registry = new AdapterRegistry();
    registry.setRelay({
      publish: vi.fn(async () => ({ messageId: 'p19', deliveredTo: 1 })),
      subscribe: () => () => {},
      onSignal: () => () => {},
    });
    const stored = new Map<string, string>();
    manager = new AdapterManager(registry, file, {
      traceStore: { insertSpan: vi.fn(), updateSpan: vi.fn() } as never,
      credentialStore: {
        put: async (name: string, value: string) => {
          stored.set(name, value);
          return `file:${name}`;
        },
        get: async (name: string) => stored.get(name) ?? null,
        delete: async (name: string) => void stored.delete(name),
      } as never,
      credentialProvider: {
        resolve: async (ref: string) => {
          const secret = stored.get(ref.replace(/^file:/, ''));
          return secret === undefined ? { ok: false, message: 'missing' } : { ok: true, secret };
        },
      } as never,
    });
    await manager.initialize();
    await manager.adaptersStarted();

    expect(registry.get('made-up-hook')?.getStatus().state).toBe('connected');
    expect(await readFile(file, 'utf8')).not.toContain(INBOUND_SECRET);
    expect([...stored.values()]).not.toContain(INBOUND_SECRET);

    const envelope = {
      id: 'p19-envelope',
      subject: SUBJECT,
      from: 'relay.agent.made-up-sender',
      budget: {
        hopCount: 0,
        maxHops: 5,
        ancestorChain: [],
        ttl: Date.now() + 60_000,
        callBudgetRemaining: 10,
      },
      createdAt: new Date().toISOString(),
      payload: { text: 'out to the made-up service' },
    } as RelayEnvelope;
    const result = await registry.deliver(SUBJECT, envelope);

    expect(result).toMatchObject({ success: true });
    expect(sink.taken).toHaveLength(1);
    const [request] = sink.taken;
    expect(JSON.parse(request!.body)).toEqual({ text: 'out to the made-up service' });
    expect(request!.headers['x-signature']).toBe(
      createHmac('sha256', OUTBOUND_SECRET)
        .update(`${String(request!.headers['x-timestamp'])}.${request!.body}`)
        .digest('hex')
    );
  });
});
