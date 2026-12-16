/**
 * The secrets a hub lists after a sign-out (`secret-writes.ts`): the write
 * ledger (`lib/secret-store/secret-write-ledger.ts`) joined with what it holds
 * now, failing closed where it cannot tell.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

import { env } from '../../../../env.js';

/** This server's role, read by `currentServerRole`; set per test, put back after. */
const startingRole = env.DORKOS_SERVER_ROLE;
const role = {
  set value(next: typeof env.DORKOS_SERVER_ROLE) {
    env.DORKOS_SERVER_ROLE = next;
  },
};
afterAll(() => {
  env.DORKOS_SERVER_ROLE = startingRole;
});
role.value = 'hub';

const writes = await import('../secret-writes.js');
const ledger = await import('../../../../lib/secret-store/secret-write-ledger.js');
const { ExtensionSecretStore } = await import('../../../../lib/secret-store/extension-secrets.js');

type Pair = import('../../../../lib/secret-store/secret-write-ledger.js').SecretPair;

const SINCE = '2026-12-01T10:00:00.000Z';
const at = (iso: string) => () => new Date(iso);
let home: string;

beforeEach(() => {
  role.value = 'hub';
  (env as { MCP_API_KEY?: string }).MCP_API_KEY = undefined;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-secret-writes-'));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

/** A store holding `pairs`, last changed at `changedAt`. */
const holding = (
  changedAt: string,
  ...pairs: Pair[]
): import('../secret-writes.js').HeldSecretSource => ({
  name: 'test store',
  held: async () => pairs.map((pair) => ({ ...pair, storeChangedAt: changedAt })),
});

const list = (since: string | null, sources: import('../secret-writes.js').HeldSecretSource[]) =>
  writes.secretSettingsWrittenSince(home, since, sources, at('2026-12-07T00:00:00Z'));

describe('the confirmation`s list of saved secrets', () => {
  it('lists a secret written since and then deleted, from the ledger alone', async () => {
    ledger.recordSecretWrite(
      { kind: 'bot-token', provider: 'telegram' },
      home,
      at('2026-12-02T09:00:00Z')
    );
    expect(await list(SINCE, [])).toEqual([
      { kind: 'bot-token', provider: 'telegram', writtenAt: '2026-12-02T09:00:00.000Z' },
    ]);
  });

  it('leaves out a ledger line from before the exposure', async () => {
    ledger.recordSecretWrite(
      { kind: 'bot-token', provider: 'slack' },
      home,
      at('2026-11-20T09:00:00Z')
    );
    expect(await list(SINCE, [])).toEqual([]);
  });

  it('lists a held secret whose store changed since, and leaves one whose store did not', async () => {
    expect(
      await list(SINCE, [
        holding('2026-12-03T00:00:00.000Z', { kind: 'provider-key', provider: 'anthropic' }),
        holding('2026-11-01T00:00:00.000Z', { kind: 'provider-key', provider: 'openai' }),
      ])
    ).toEqual([
      { kind: 'provider-key', provider: 'anthropic', writtenAt: '2026-12-03T00:00:00.000Z' },
    ]);
  });

  it('lists every held secret and every ledger line when the exposure has no start', async () => {
    ledger.recordSecretWrite(
      { kind: 'bot-token', provider: 'slack' },
      home,
      at('2025-01-01T00:00:00Z')
    );
    const listed = await list(null, [
      holding('2024-01-01T00:00:00.000Z', { kind: 'mcp-secret', provider: 'mcp' }),
    ]);
    expect(listed.map((e) => e.kind)).toEqual(['bot-token', 'mcp-secret']);
  });

  it('always lists an MCP key set in the environment, which the hub cannot revoke', async () => {
    (env as { MCP_API_KEY?: string }).MCP_API_KEY = 'dork_mcp_' + 'x'.repeat(20);
    expect(await list(SINCE, [])).toEqual([
      { kind: 'access-token', provider: 'dorkos', writtenAt: '2026-12-07T00:00:00.000Z' },
    ]);
  });

  it('sends the newest 200 when there are more', async () => {
    const held = Array.from({ length: 250 }, (_, i) => ({
      kind: 'extension-secret' as const,
      provider: 'extension' as const,
      storeChangedAt: new Date(Date.parse(SINCE) + i * 60_000).toISOString(),
    }));
    const listed = await list(SINCE, [{ name: 'many', held: async () => held }]);
    expect(listed).toHaveLength(200);
    expect(listed[0]!.writtenAt).toBe(held[249]!.storeChangedAt);
  });

  it('fails, rather than send a short list, when a store cannot be read', async () => {
    const broken = {
      name: 'broken',
      held: async () => {
        throw new Error('unreadable');
      },
    };
    await expect(list(SINCE, [broken])).rejects.toThrow('unreadable');
  });

  it('reads the encrypted stores by name only, and notes each save in the ledger', async () => {
    await new ExtensionSecretStore('runtime-credentials', home).set('composio-api-key', 'value-1');
    await new ExtensionSecretStore('runtime-credentials', home).set('community:c1:pairing', 'x');
    await new ExtensionSecretStore('weather-app', home).set('apiKey', 'value-2');

    const held = await writes.encryptedStoresSource.held(home);
    expect(held.map(({ kind, provider }) => `${kind}/${provider}`).sort()).toEqual([
      'connector-token/composio',
      'extension-secret/extension',
    ]);
    expect(
      ledger
        .readSecretWriteLedger(home)
        .map((l) => l.kind)
        .sort()
    ).toEqual(['connector-token', 'extension-secret']);
    const file = path.join(home, 'hub', 'secret-writes.json');
    expect(fs.readFileSync(file, 'utf8')).not.toContain('value-');
  });

  it('never drops a remote access key, whatever it is named', async () => {
    await new ExtensionSecretStore('runtime-credentials', home).set('remote-anything-new', 'v');
    const held = await writes.encryptedStoresSource.held(home);
    expect(held.map(({ kind, provider }) => `${kind}/${provider}`)).toEqual([
      'access-token/tunnel',
    ]);
  });

  it('passes over a file that names no store, and lists a damaged store whole', async () => {
    const dir = path.join(home, 'extension-secrets');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'notes.bak.json'), '{}');
    fs.writeFileSync(path.join(dir, 'runtime-credentials.json'), 'not json');
    const held = await writes.encryptedStoresSource.held(home);
    expect(held.map(({ kind, provider }) => `${kind}/${provider}`)).toEqual([
      'provider-key/custom-endpoint',
    ]);
  });
});

describe('the write ledger', () => {
  it('holds kind, provider and time only, owner-readable, and only on a hub', () => {
    ledger.recordSecretWrite({ kind: 'provider-key', provider: 'openai' }, home);
    const file = path.join(home, 'hub', 'secret-writes.json');
    expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))[0]).sort()).toEqual([
      'kind',
      'provider',
      'writtenAt',
    ]);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);

    role.value = 'computer';
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-secret-writes-'));
    ledger.recordSecretWrite({ kind: 'provider-key', provider: 'openai' }, other);
    expect(fs.existsSync(path.join(other, 'hub'))).toBe(false);
    fs.rmSync(other, { recursive: true, force: true });
  });

  it('never fails the write it records', () => {
    fs.writeFileSync(path.join(home, 'hub'), 'not a folder');
    expect(() =>
      ledger.recordSecretWrite({ kind: 'provider-key', provider: 'openai' }, home)
    ).not.toThrow();
  });

  it('keeps the newest lines past its cap', () => {
    const line = (i: number) => ({
      kind: 'mcp-secret',
      provider: 'mcp',
      writtenAt: new Date(Date.parse(SINCE) + i * 1000).toISOString(),
    });
    const full = Array.from({ length: ledger.SECRET_WRITE_LEDGER_MAX }, (_, i) => line(i));
    fs.mkdirSync(path.join(home, 'hub'), { recursive: true });
    fs.writeFileSync(path.join(home, 'hub', 'secret-writes.json'), JSON.stringify(full));

    const max = ledger.SECRET_WRITE_LEDGER_MAX;
    for (let i = max; i < max + 5; i++) {
      ledger.recordSecretWrite(
        { kind: 'mcp-secret', provider: 'mcp' },
        home,
        at(line(i).writtenAt)
      );
    }

    const kept = ledger.readSecretWriteLedger(home);
    expect(kept).toHaveLength(max);
    expect(kept[0]!.writtenAt).toBe(line(5).writtenAt);
    expect(kept.at(-1)!.writtenAt).toBe(line(max + 4).writtenAt);
  });

  it.each([
    ['runtime-credentials', 'anthropic', 'provider-key/anthropic'],
    ['runtime-credentials', 'mistral', 'provider-key/custom-endpoint'],
    ['runtime-credentials', 'doe-abc-123', 'provider-key/custom-endpoint'],
    ['runtime-credentials', 'nango-secret-key', 'connector-token/nango'],
    ['runtime-credentials', 'connector-events-x-webhook', 'webhook-secret/composio'],
    ['runtime-credentials', 'relay-adapter:tg1:token', 'bot-token/telegram'],
    ['runtime-credentials', 'relay-adapter:sl1:signingSecret', 'webhook-secret/slack'],
    ['runtime-credentials', 'relay-adapter:wh1:outbound.secret', 'webhook-secret/webhook'],
    ['runtime-credentials', 'global-mcp-github-6869', 'mcp-secret/mcp'],
    ['runtime-credentials', 'telemetry-destination:d1:key', 'telemetry-key/posthog'],
    ['runtime-credentials', 'telemetry-destination:d1:header-0', 'telemetry-key/otlp'],
    ['runtime-credentials', 'remote-tunnel-c1', 'access-token/tunnel'],
    ['mcp-oauth', 'agent:server:tokens', 'mcp-secret/mcp'],
    ['weather-app', 'apiKey', 'extension-secret/extension'],
    ['runtime-credentials', 'community:c1:personal', null],
    ['runtime-credentials', 'connector-events-x-payload', null],
  ])('names %s %s as %s', (store, key, expected) => {
    const pair = ledger.secretPairFor(store, key);
    expect(pair ? `${pair.kind}/${pair.provider}` : null).toBe(expected);
  });
});
