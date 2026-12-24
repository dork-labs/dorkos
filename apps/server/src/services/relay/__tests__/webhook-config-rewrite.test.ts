/**
 * P19 (spec `one-wake-and-watchers` §10.6): a webhook saved before webhooks
 * stopped taking incoming posts. Its `adapters.json` entry still has an
 * `inbound` part with a secret, in the file or (once an older install had
 * started) in the credential store. The loader rewrites it in memory; the
 * manager saves the file once to `{ subject, outbound }`, owner-only, and
 * deletes the stored inbound secret; a later start leaves the file alone; and
 * the webhook still sends to its address. (The old inbound route's 404 is
 * pinned by the route and contract tests.)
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
import { AdapterRegistry } from '@dorkos/relay';
import type { RelayEnvelope } from '@dorkos/shared/relay-schemas';
import { AdapterManager } from '../adapter-manager.js';
import { loadAdapterConfig, reserveWebhookOwnership } from '../adapter-config.js';
import { AdapterError } from '../adapter-error.js';
import { HAND_ROUTE_ALLOWLIST } from '../../../http/hand-routes/allowlist.js';
import { logger } from '../../../lib/logger.js';
import { setInboundRetireAudit } from '../config-rewrites/retire-inbound-secrets.js';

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

/** Where an older install that had started kept the inbound secret. */
const STORED_INBOUND = 'relay-adapter:made-up-hook:inbound.secret';
const LEGACY_STORED_INBOUND = 'relay-adapter-made-up-hook-inbound-secret';

/** The webhook entry as an older DorkOS saved it, its inbound secret in the file or the store. */
function oldShapeEntry(url: string, secret = INBOUND_SECRET) {
  return {
    id: 'made-up-hook',
    type: 'webhook',
    enabled: true,
    config: {
      inbound: { subject: SUBJECT, secret, previousSecret: `${INBOUND_SECRET}-old` },
      outbound: { url, secret: OUTBOUND_SECRET },
    },
  };
}

/** An in-memory credential store and the provider that reads it. */
function memoryCredentials(stored: Map<string, string>) {
  return {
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
  };
}

/** A manager over the real file and registry, with the store at the edge. */
function managerFor(registry: AdapterRegistry, stored: Map<string, string>): AdapterManager {
  return new AdapterManager(registry, file, {
    traceStore: { insertSpan: vi.fn(), updateSpan: vi.fn() } as never,
    ...memoryCredentials(stored),
  });
}

/** A registry whose relay accepts every publish. */
function relayRegistry(): AdapterRegistry {
  const registry = new AdapterRegistry();
  registry.setRelay({
    publish: vi.fn(async () => ({ messageId: 'p19', deliveredTo: 1 })),
    subscribe: () => () => {},
    onSignal: () => () => {},
  });
  return registry;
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
  setInboundRetireAudit(() => undefined);
  vi.restoreAllMocks();
});

describe('a webhook saved with an inbound part (P19)', () => {
  it('is rewritten in memory by the loader, which leaves the file to the manager', async () => {
    const text = await readFile(file, 'utf8');
    const loaded = await loadAdapterConfig(file);

    expect(loaded.unparsed).toEqual([]);
    expect(loaded.rewrittenWebhooks).toEqual([
      {
        id: 'made-up-hook',
        fields: [
          { label: 'inbound.secret', value: INBOUND_SECRET },
          { label: 'inbound.previousSecret', value: `${INBOUND_SECRET}-old` },
        ],
      },
    ]);
    expect(loaded.adapters[0]!.config).toEqual({
      subject: SUBJECT,
      outbound: { url: sink.url, secret: OUTBOUND_SECRET },
    });
    expect(await readFile(file, 'utf8')).toBe(text);
  });

  it('is saved once, owner-only, with its stored inbound secret deleted, and still sends', async () => {
    const stored = new Map([
      [STORED_INBOUND, INBOUND_SECRET],
      [LEGACY_STORED_INBOUND, 'made-up-unreferenced'],
    ]);
    await writeFile(
      file,
      JSON.stringify({ adapters: [oldShapeEntry(sink.url, `file:${STORED_INBOUND}`)] })
    );
    const registry = relayRegistry();
    manager = managerFor(registry, stored);
    await manager.initialize();
    await manager.adaptersStarted();

    const text = await readFile(file, 'utf8');
    expect(JSON.parse(text).adapters[0].config.subject).toBe(SUBJECT);
    expect(text).not.toContain('inbound');
    expect(text).not.toContain(INBOUND_SECRET);
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(stored.has(STORED_INBOUND)).toBe(false);
    // Only the entry the file names is this webhook's to delete.
    expect(stored.get(LEGACY_STORED_INBOUND)).toBe('made-up-unreferenced');
    expect([...stored.values()]).not.toContain(INBOUND_SECRET);
    // One line, naming the webhook and never a secret.
    expect(rewriteLines()).toHaveLength(1);
    expect(rewriteLines()[0]).toContain("'made-up-hook'");
    expect(rewriteLines()[0]).not.toContain(INBOUND_SECRET);
    expect(registry.get('made-up-hook')?.getStatus().state).toBe('connected');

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

  it('is left alone by a later start once rewritten', async () => {
    const stored = new Map<string, string>();
    manager = managerFor(relayRegistry(), stored);
    await manager.initialize();
    await manager.shutdown();
    const text = await readFile(file, 'utf8');
    const before = await stat(file);

    manager = managerFor(relayRegistry(), stored);
    await manager.initialize();

    expect(await readFile(file, 'utf8')).toBe(text);
    expect((await stat(file)).mtimeMs).toBe(before.mtimeMs);
    expect(rewriteLines()).toHaveLength(1);
  });
});

/** An audit trail that keeps what it is given. */
function keptAudit() {
  const entries: Record<string, unknown>[] = [];
  setInboundRetireAudit((input) => entries.push(input as Record<string, unknown>));
  return entries;
}

/** An old-shape webhook with its own id and address. */
function oldHook(id: string, secret: unknown, url: string, subject = `relay.webhook.${id}`) {
  return {
    id,
    type: 'webhook',
    enabled: true,
    config: { inbound: { subject, secret }, outbound: { url, secret: OUTBOUND_SECRET } },
  };
}

describe('the inbound secret in each shape it was saved in (C6, Q1, Q2)', () => {
  it('deletes only its own store entry, leaves a reference, drops cleartext, and audits each', async () => {
    const audit = keptAudit();
    const stored = new Map([
      ['relay-adapter:hook-stored:inbound.secret', INBOUND_SECRET],
      ['someone-elses-entry', 'made-up-other-secret'],
      [
        'relay-adapter-approved:hook-stored',
        JSON.stringify({ refs: { 'inbound.secret': 'env:OLD' }, to: [] }),
      ],
    ]);
    await writeFile(
      file,
      JSON.stringify({
        adapters: [
          oldHook('hook-stored', 'file:relay-adapter:hook-stored:inbound.secret', sink.url),
          oldHook('hook-env', 'env:MADE_UP_INBOUND', sink.url),
          oldHook('hook-other', 'file:someone-elses-entry', sink.url),
          oldHook('hook-plain', INBOUND_SECRET, sink.url),
        ],
      })
    );
    manager = managerFor(relayRegistry(), stored);
    await manager.initialize();

    const text = await readFile(file, 'utf8');
    expect(text).not.toContain('inbound');
    expect(text).not.toContain(INBOUND_SECRET);
    expect(stored.has('relay-adapter:hook-stored:inbound.secret')).toBe(false);
    expect(stored.get('someone-elses-entry')).toBe('made-up-other-secret');
    expect(stored.has('relay-adapter-approved:hook-stored')).toBe(false);
    const byId = new Map(audit.map((entry) => [(entry.target as { id: string }).id, entry]));
    expect(byId.get('hook-stored')).toMatchObject({
      action: 'relay.webhook_inbound_removed',
      outcome: 'ok',
      change: [{ field: 'inbound.secret', before: 'stored', after: 'deleted' }],
    });
    expect(byId.get('hook-env')?.change).toEqual([
      { field: 'inbound.secret', before: 'reference' },
    ]);
    expect(byId.get('hook-other')?.change).toEqual([
      { field: 'inbound.secret', before: 'reference' },
    ]);
    expect(byId.get('hook-plain')?.change).toEqual([
      { field: 'inbound.secret', before: 'cleartext' },
    ]);
    const written = JSON.stringify(audit) + JSON.stringify(vi.mocked(logger.info).mock.calls);
    expect(written).not.toContain(INBOUND_SECRET);
    expect(written).not.toContain('MADE_UP_INBOUND');
    expect(written).not.toContain('someone-elses-entry');
  });

  it('keeps an entry that will not read even rewritten, verbatim, with its stored secret', async () => {
    const audit = keptAudit();
    const stored = new Map([['relay-adapter:hook-bad:inbound.secret', INBOUND_SECRET]]);
    const bad = oldHook(
      'hook-bad',
      'file:relay-adapter:hook-bad:inbound.secret',
      sink.url,
      'not-a-webhook-address'
    );
    await writeFile(file, JSON.stringify({ adapters: [bad] }));
    manager = managerFor(relayRegistry(), stored);
    await manager.initialize();

    const loaded = await loadAdapterConfig(file);
    expect(loaded.rewrittenWebhooks).toEqual([]);
    expect(loaded.unparsed).toEqual([bad]);
    expect(stored.get('relay-adapter:hook-bad:inbound.secret')).toBe(INBOUND_SECRET);
    expect(audit).toEqual([]);
  });
});

describe('nothing takes an inbound webhook part any more (C8, C9, C10)', () => {
  it('refuses an inbound part on create and on change, storing nothing', async () => {
    await writeFile(file, JSON.stringify({ adapters: [] }));
    const stored = new Map<string, string>();
    manager = managerFor(relayRegistry(), stored);
    await manager.initialize();
    const inbound = { subject: SUBJECT, secret: INBOUND_SECRET };

    await expect(
      manager.addAdapter('webhook', 'made-up-new', {
        subject: SUBJECT,
        inbound,
        outbound: { url: sink.url, secret: OUTBOUND_SECRET },
      })
    ).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await manager.addAdapter('webhook', 'made-up-new', {
      subject: SUBJECT,
      outbound: { url: sink.url, secret: OUTBOUND_SECRET },
    });
    await expect(manager.updateConfig('made-up-new', { inbound })).rejects.toMatchObject({
      code: 'INVALID_CONFIG',
    });

    expect(await readFile(file, 'utf8')).not.toContain('inbound');
    expect([...stored.values()]).not.toContain(INBOUND_SECRET);
  });

  it('refuses, never crashes, when asked to reserve an address for an old-shape config', () => {
    const old = { id: 'old', type: 'webhook', config: { inbound: { subject: SUBJECT } } };
    expect(() =>
      reserveWebhookOwnership(old as never, [], { reserveOwnership: vi.fn() } as never)
    ).toThrow(AdapterError);
  });

  it('leaves no front-door entry for the old inbound path', () => {
    expect(HAND_ROUTE_ALLOWLIST.some((e) => e.path.startsWith('/api/relay/webhooks'))).toBe(false);
  });
});
