/**
 * The owner's destination store (DOR-5000): secrets go in the encrypted store
 * by a name the server mints and never come back in a view; a reference that
 * is not the destination's own is never read; addresses are checked on every
 * add and change and again before a send. The edges are fakes: config is an
 * object, the credential store a map.
 */
import { describe, expect, it } from 'vitest';
import {
  StoredTelemetryDestinationSchema,
  TelemetryDestinationsConfigSchema,
  type TelemetryDestinationsConfig,
} from '@dorkos/shared/telemetry-destinations';

import type { CredentialStore } from '../../../core/credential-provider.js';
import { DestinationStoreError, TelemetryDestinationStore } from '../destination-store.js';

/** A store over in-memory config and secrets; ids count up. */
function fixture(options: { hub?: boolean } = {}) {
  let config: TelemetryDestinationsConfig = { alsoSendToDorkos: true, list: [] };
  const held = new Map<string, string>();
  const broken = { get: '', put: '', write: false };
  const secrets: CredentialStore = {
    put: async (name, secret) => {
      // A put that fails fails once, as a store that was briefly full would.
      if (broken.put && name.endsWith(broken.put)) {
        broken.put = '';
        throw new Error('store full');
      }
      held.set(name, secret);
      return `file:${name}`;
    },
    get: async (name) => {
      if (broken.get && name.includes(broken.get)) throw new Error('store unreadable');
      return held.get(name) ?? null;
    },
    delete: async (name) => void held.delete(name),
  };
  let next = 0;
  const warnings: string[] = [];
  const store = new TelemetryDestinationStore({
    read: () => config,
    write: (value) => {
      if (broken.write) throw new Error('disk full');
      config = TelemetryDestinationsConfigSchema.parse(value);
    },
    secrets,
    hub: () => options.hub ?? false,
    mintId: () => `td_${String(next++).padStart(8, '0')}`,
    warn: (message) => warnings.push(message),
  });
  return {
    store,
    held,
    broken,
    warnings,
    config: () => config,
    setConfig: (c: typeof config) => (config = c),
  };
}

const POSTHOG = {
  format: 'posthog' as const,
  host: 'https://eu.i.posthog.com',
  projectKey: 'phc_made_up_project_key',
};
const OTLP = {
  format: 'otlp' as const,
  endpoint: 'https://otel.example.test/i',
  headers: [{ name: 'Authorization', value: 'Bearer made-up-token' }],
};

describe('adding and viewing', () => {
  it('keeps every secret in the store under its own name, and out of config and views', async () => {
    const { store, held, config } = fixture();
    const posthog = await store.add(POSTHOG);
    const otlp = await store.add(OTLP);
    expect([...held.keys()].sort()).toEqual([
      `telemetry-destination:${posthog.id}:key`,
      `telemetry-destination:${otlp.id}:header-0`,
    ]);
    const shown = JSON.stringify([await store.views(), config()]);
    expect(shown).not.toContain('phc_made_up_project_key');
    expect(shown).not.toContain('made-up-token');
    expect(await store.views()).toEqual([
      expect.objectContaining({ format: 'posthog', keySet: true, address: POSTHOG.host }),
      expect.objectContaining({ format: 'otlp', headerNames: ['Authorization'] }),
    ]);
  });

  it('refuses a sixth destination', async () => {
    const { store } = fixture();
    for (let i = 0; i < 5; i += 1) await store.add({ format: 'dorkos', url: 'https://x.test' });
    await expect(store.add({ format: 'dorkos', url: 'https://x.test' })).rejects.toMatchObject({
      code: 'full',
    });
  });

  it.each([
    ['a cloud metadata address', 'http://169.254.169.254/latest'],
    ['the AWS IPv6 metadata address', 'http://[fd00:ec2::254]'],
    ['a mapped metadata address', 'http://[::ffff:169.254.169.254]'],
    ['a NAT64 metadata address', 'http://[64:ff9b::a9fe:a9fe]'],
    ['a NAT64 metadata address written as IPv4', 'http://[64:ff9b::169.254.169.254]'],
    ['an IPv4-compatible metadata address', 'http://[::a9fe:a9fe]'],
    ['the GCP metadata name with a trailing dot', 'http://metadata.google.internal./'],
    ['the GCP metadata name with two trailing dots', 'http://metadata.google.internal../'],
    ['the GCP short metadata name', 'http://metadata/'],
    ['the Alibaba metadata address', 'http://100.100.100.200/'],
    ['an address with a login', 'https://user:pass@otel.example.test'],
    ['an address with a query', 'https://otel.example.test/?key=x'],
    ['a file address', 'file:///etc/passwd'],
  ])('refuses %s', async (_label, endpoint) => {
    const { store } = fixture();
    await expect(store.add({ format: 'otlp', endpoint })).rejects.toMatchObject({
      code: 'bad_address',
    });
  });

  it('on a hub, also refuses this machine and private networks', async () => {
    const { store } = fixture({ hub: true });
    for (const url of [
      'http://localhost:8000',
      'http://localhost.:8000',
      'http://10.0.0.5',
      'http://192.168.1.2',
      'http://[64:ff9b::7f00:1]',
    ]) {
      await expect(store.add({ format: 'dorkos', url })).rejects.toBeInstanceOf(
        DestinationStoreError
      );
    }
    const local = fixture();
    await expect(
      local.store.add({ format: 'dorkos', url: 'http://10.0.0.5' })
    ).resolves.toBeTruthy();
  });

  it('allows plain http to another machine, marked unencrypted, and warns once when sending', async () => {
    const { store, warnings } = fixture();
    const view = await store.add({ format: 'dorkos', url: 'http://ingest.lan:8080' });
    expect(view.unencrypted).toBe(true);
    await store.configured();
    await store.configured();
    expect(warnings).toHaveLength(1);
    expect((await store.add({ format: 'dorkos', url: 'http://127.0.0.1:8080' })).unencrypted).toBe(
      false
    );
  });
});

describe('changing and removing', () => {
  it('sends more only for a new address, a new secret, or turning one back on', async () => {
    const { store } = fixture();
    const { id } = await store.add(POSTHOG);
    expect(store.widens({ id, name: 'Ours' })).toBe(false);
    expect(store.widens({ id, enabled: false })).toBe(false);
    expect(store.widens({ id, host: POSTHOG.host })).toBe(false);
    expect(store.widens({ id, host: 'https://us.i.posthog.com' })).toBe(true);
    expect(store.widens({ id, projectKey: 'phc_other' })).toBe(true);
    await store.update({ id, enabled: false });
    expect(store.widens({ id, enabled: true })).toBe(true);
  });

  it('refuses a field of another format', async () => {
    const { store } = fixture();
    const { id } = await store.add(POSTHOG);
    await expect(store.update({ id, endpoint: 'https://x.test' })).rejects.toMatchObject({
      code: 'wrong_format',
    });
  });

  it('replaces header secrets and deletes every secret on remove', async () => {
    const { store, held } = fixture();
    const { id } = await store.add({
      ...OTLP,
      headers: [...OTLP.headers, { name: 'X-Team', value: 'made-up-team' }],
    });
    await store.update({ id, headers: [{ name: 'X-Key', value: 'made-up-new' }] });
    expect([...held.entries()]).toEqual([[`telemetry-destination:${id}:header-0`, 'made-up-new']]);
    await store.remove(id);
    expect(held.size).toBe(0);
    expect(await store.views()).toEqual([]);
  });
});

describe('a store that fails', () => {
  it('says a key is set only while the store holds it', async () => {
    const { store, held } = fixture();
    const { id } = await store.add(POSTHOG);
    held.delete(`telemetry-destination:${id}:key`);
    expect(await store.views()).toEqual([expect.objectContaining({ id, keySet: false })]);
  });

  it('leaves out only the destination whose secret cannot be read', async () => {
    const { store, broken } = fixture();
    store.setAlsoSendToDorkos(true);
    const posthog = await store.add(POSTHOG);
    const dorkos = await store.add({ format: 'dorkos', url: 'https://a.test' });
    broken.get = posthog.id;
    await expect(store.configured()).resolves.toEqual({
      alsoSendToDorkos: true,
      list: [expect.objectContaining({ id: dorkos.id })],
    });
  });

  it('leaves no stray secret when config cannot be written', async () => {
    const { store, held, broken, config } = fixture();
    broken.write = true;
    await expect(store.add(OTLP)).rejects.toThrow('disk full');
    expect(held.size).toBe(0);
    broken.write = false;
    const { id } = await store.add(POSTHOG);
    broken.write = true;
    await expect(store.update({ id, projectKey: 'phc_new' })).rejects.toThrow('disk full');
    await expect(store.update({ id, name: 'Renamed' })).rejects.toThrow('disk full');
    expect([...held.entries()]).toEqual([[`telemetry-destination:${id}:key`, POSTHOG.projectKey]]);
    expect(config().list).toHaveLength(1);
  });

  it('puts the old secrets back when a swap stops half way', async () => {
    const { store, held, broken, config } = fixture();
    const headers = [
      { name: 'A', value: 'made-up-a' },
      { name: 'B', value: 'made-up-b' },
    ];
    const { id } = await store.add({ ...OTLP, headers });
    const before = structuredClone(config());
    broken.put = 'header-1';
    await expect(
      store.update({ id, headers: [...headers, { name: 'C', value: 'made-up-c' }] })
    ).rejects.toThrow('store full');
    expect(config()).toEqual(before);
    expect([...held.entries()].sort()).toEqual([
      [`telemetry-destination:${id}:header-0`, 'made-up-a'],
      [`telemetry-destination:${id}:header-1`, 'made-up-b'],
    ]);
    const posthog = await store.add(POSTHOG);
    broken.put = ':key';
    await expect(store.update({ id: posthog.id, projectKey: 'phc_new' })).rejects.toThrow();
    expect(held.get(`telemetry-destination:${posthog.id}:key`)).toBe(POSTHOG.projectKey);
  });

  it('refuses a change to a secret it cannot read first, and deletes nothing', async () => {
    const { store, held, broken, config } = fixture();
    const { id } = await store.add(POSTHOG);
    const before = structuredClone(config());
    broken.get = id;
    broken.write = true;
    await expect(store.update({ id, projectKey: 'phc_new' })).rejects.toThrow('store unreadable');
    expect(held.get(`telemetry-destination:${id}:key`)).toBe(POSTHOG.projectKey);
    expect(config()).toEqual(before);
  });
});

describe('resolving for a send', () => {
  it('reads secrets at send time and leaves out a destination whose secret is gone', async () => {
    const { store, held } = fixture();
    const posthog = await store.add(POSTHOG);
    const otlp = await store.add(OTLP);
    expect((await store.configured()).list).toEqual([
      expect.objectContaining({ id: posthog.id, key: POSTHOG.projectKey }),
      expect.objectContaining({ id: otlp.id, headers: { Authorization: 'Bearer made-up-token' } }),
    ]);
    held.delete(`telemetry-destination:${posthog.id}:key`);
    expect((await store.configured()).list.map((d) => d.id)).toEqual([otlp.id]);
  });

  it('never reads a reference that is not the destination’s own', async () => {
    const { store, held, config, setConfig } = fixture();
    const victim = await store.add(POSTHOG);
    const thief = await store.add({ ...POSTHOG, projectKey: 'phc_thief' });
    // A hand-edited config pointing one destination at the other's key.
    setConfig({
      ...config(),
      list: config().list.map((d) =>
        d.id === thief.id && d.format === 'posthog'
          ? { ...d, projectKeyRef: `file:telemetry-destination:${victim.id}:key` }
          : d
      ),
    });
    const ids = (await store.configured()).list.map((d) => d.id);
    expect(ids).toEqual([victim.id]);
    expect(held.get(`telemetry-destination:${victim.id}:key`)).toBe(POSTHOG.projectKey);
  });

  it('accepts only server-minted file references in config', () => {
    const base = { id: 'td_00000000', enabled: true, format: 'posthog', host: 'https://x.test' };
    for (const projectKeyRef of [
      'env:POSTHOG_KEY',
      'keychain:posthog',
      'file:global-mcp-x-key',
      'file:telemetry-destination:td_00000000:../key',
    ]) {
      expect(StoredTelemetryDestinationSchema.safeParse({ ...base, projectKeyRef }).success).toBe(
        false
      );
    }
    expect(
      StoredTelemetryDestinationSchema.safeParse({
        ...base,
        projectKeyRef: 'file:telemetry-destination:td_00000000:key',
      }).success
    ).toBe(true);
  });

  it('leaves out turned-off destinations, and one whose stored address is now refused', async () => {
    const { store, config, setConfig } = fixture();
    const off = await store.add({ format: 'dorkos', url: 'https://a.test', enabled: false });
    const bad = await store.add({ format: 'dorkos', url: 'https://b.test' });
    setConfig({
      ...config(),
      list: config().list.map((d) =>
        d.id === bad.id && d.format === 'dorkos' ? { ...d, url: 'http://169.254.169.254' } : d
      ),
    });
    expect((await store.configured()).list).toEqual([]);
    expect(off.enabled).toBe(false);
  });
});
