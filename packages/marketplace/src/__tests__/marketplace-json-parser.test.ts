import { describe, it, expect } from 'vitest';
import {
  parseMarketplaceJson,
  parseMarketplaceJsonLenient,
  parseDorkosSidecar,
  parseMarketplaceWithSidecar,
} from '../marketplace-json-parser.js';

const validMarketplaceJson = JSON.stringify({
  name: 'test',
  owner: { name: 'Test' },
  plugins: [{ name: 'foo', source: { source: 'github', repo: 'owner/repo' } }],
});

const validSidecarJson = JSON.stringify({
  schemaVersion: 1,
  plugins: {
    foo: { type: 'agent', layers: ['agents'] },
  },
});

describe('parseMarketplaceJson', () => {
  it('parses a valid marketplace.json', () => {
    const result = parseMarketplaceJson(validMarketplaceJson);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.marketplace.name).toBe('test');
      expect(result.marketplace.plugins).toHaveLength(1);
    }
  });

  it('returns an error on invalid JSON', () => {
    const result = parseMarketplaceJson('not json');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/^Invalid JSON:/);
    }
  });

  it('returns an error on schema violation', () => {
    const result = parseMarketplaceJson(JSON.stringify({ name: 'test', plugins: [] }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/^marketplace\.json validation failed:/);
    }
  });
});

describe('parseDorkosSidecar', () => {
  it('parses a valid sidecar', () => {
    const result = parseDorkosSidecar(validSidecarJson);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.sidecar.schemaVersion).toBe(1);
      expect(result.sidecar.plugins.foo?.type).toBe('agent');
    }
  });

  it('returns an error on invalid JSON', () => {
    const result = parseDorkosSidecar('not json');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/^Invalid JSON:/);
    }
  });

  it('returns an error on schema violation', () => {
    const result = parseDorkosSidecar(JSON.stringify({ schemaVersion: 2, plugins: {} }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/^dorkos\.json validation failed:/);
    }
  });

  describe('security releases (DOR-3069)', () => {
    /** A sidecar whose `foo` plugin lists `releases` beside an icon. */
    const sidecarWith = (releases: unknown) =>
      JSON.stringify({
        schemaVersion: 1,
        plugins: { foo: { icon: '🔒', securityReleases: releases } },
      });

    it('parses valid security releases', () => {
      const result = parseDorkosSidecar(
        sidecarWith([{ version: '1.4.2', summary: 'Fixes a hook.' }, { version: '2.0.0' }])
      );

      expect(result).toEqual({
        ok: true,
        sidecar: {
          schemaVersion: 1,
          plugins: {
            foo: {
              icon: '🔒',
              securityReleases: [
                { version: '1.4.2', summary: 'Fixes a hook.' },
                { version: '2.0.0' },
              ],
            },
          },
        },
      });
    });

    it('refuses a version semver cannot order, so a validator names it', () => {
      for (const version of ['01.2.3', '1.0.0-rc_1', '1.0.0-a..b', '1.0.0-01']) {
        expect(parseDorkosSidecar(sidecarWith([{ version }])).ok, version).toBe(false);
      }
    });

    it('refuses a bad entry by default, so a validator names it', () => {
      const result = parseDorkosSidecar(sidecarWith([{ version: 'latest' }]));

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/securityReleases/);
    });

    it('leniently drops only the bad entries and keeps the rest of the sidecar', () => {
      // Purpose: one bad mark must never cost a marketplace its icons, types and prices.
      const result = parseDorkosSidecar(
        sidecarWith([{ version: 'latest' }, { version: '1.4.2' }, { summary: 'no version' }]),
        { lenient: true }
      );

      expect(result).toEqual({
        ok: true,
        sidecar: {
          schemaVersion: 1,
          plugins: { foo: { icon: '🔒', securityReleases: [{ version: '1.4.2' }] } },
        },
        dropped: ['foo: dropped 2 security release entries'],
      });
    });

    it('leniently keeps the mark and drops only a summary that is too long', () => {
      // Purpose: an over-long summary must not hide that a release is a security fix.
      const result = parseDorkosSidecar(
        sidecarWith([{ version: '1.4.2', summary: 'x'.repeat(201) }]),
        { lenient: true }
      );

      expect(result).toEqual({
        ok: true,
        sidecar: {
          schemaVersion: 1,
          plugins: { foo: { icon: '🔒', securityReleases: [{ version: '1.4.2' }] } },
        },
        dropped: ['foo: dropped 0 security release entries and 1 summaries'],
      });
    });

    it('leniently drops a securityReleases that is not a list', () => {
      const result = parseDorkosSidecar(sidecarWith({ version: '1.4.2' }), { lenient: true });

      expect(result).toEqual({
        ok: true,
        sidecar: { schemaVersion: 1, plugins: { foo: { icon: '🔒' } } },
        dropped: ['foo: securityReleases is not a list'],
      });
    });

    it('still fails a lenient parse for problems outside security releases', () => {
      const result = parseDorkosSidecar(JSON.stringify({ schemaVersion: 2, plugins: {} }), {
        lenient: true,
      });

      expect(result.ok).toBe(false);
    });
  });
});

describe('parseMarketplaceWithSidecar', () => {
  it('merges both documents when both are valid', () => {
    const result = parseMarketplaceWithSidecar(validMarketplaceJson, validSidecarJson);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.merged).toHaveLength(1);
      expect(result.merged[0]?.dorkos).toEqual({ type: 'agent', layers: ['agents'] });
      expect(result.sidecar).not.toBeNull();
      expect(result.orphans).toEqual([]);
    }
  });

  it('succeeds with null sidecar (no sidecar case)', () => {
    const result = parseMarketplaceWithSidecar(validMarketplaceJson, null);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.sidecar).toBeNull();
      expect(result.merged).toHaveLength(1);
      expect(result.merged[0]?.dorkos).toBeUndefined();
    }
  });

  it('returns error when marketplace is invalid', () => {
    const result = parseMarketplaceWithSidecar('not json', null);
    expect(result.ok).toBe(false);
  });

  it('returns error when sidecar is invalid JSON', () => {
    const result = parseMarketplaceWithSidecar(validMarketplaceJson, 'not json');
    expect(result.ok).toBe(false);
  });

  it('reports orphans from the sidecar', () => {
    const sidecarWithOrphan = JSON.stringify({
      schemaVersion: 1,
      plugins: {
        foo: { type: 'agent' },
        ghost: { type: 'plugin' },
      },
    });
    const result = parseMarketplaceWithSidecar(validMarketplaceJson, sidecarWithOrphan);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.orphans).toEqual(['ghost']);
      expect(result.merged).toHaveLength(1);
    }
  });
});

describe('parseMarketplaceJsonLenient', () => {
  it('parses a valid marketplace.json', () => {
    const result = parseMarketplaceJsonLenient(validMarketplaceJson);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.marketplace.name).toBe('test');
      expect(result.marketplace.plugins).toHaveLength(1);
      expect(result.skippedPlugins).toEqual([]);
    }
  });

  it('accepts reserved marketplace names (e.g., claude-plugins-official)', () => {
    // The reserved-name list is a publishing policy, not a consumption
    // policy. The real Anthropic marketplace is literally named
    // `claude-plugins-official` — consumers must be able to parse it.
    const raw = JSON.stringify({
      name: 'claude-plugins-official',
      owner: { name: 'Anthropic' },
      plugins: [
        {
          name: 'foo',
          source: { source: 'github', repo: 'anthropics/foo' },
        },
      ],
    });
    const strict = parseMarketplaceJson(raw);
    expect(strict.ok).toBe(false);
    if (!strict.ok) {
      expect(strict.error).toMatch(/Reserved marketplace name/);
    }

    const lenient = parseMarketplaceJsonLenient(raw);
    expect(lenient.ok).toBe(true);
    if (lenient.ok) {
      expect(lenient.marketplace.name).toBe('claude-plugins-official');
    }
  });

  it('accepts plugin names with dots (e.g., wordpress.com)', () => {
    // Real upstream marketplaces ship entries like `wordpress.com` —
    // the strict kebab-case regex is too narrow for consumption.
    const raw = JSON.stringify({
      name: 'upstream',
      owner: { name: 'Upstream' },
      plugins: [
        {
          name: 'wordpress.com',
          source: { source: 'url', url: 'https://github.com/Automattic/foo.git' },
          description: 'WordPress integration',
        },
      ],
    });
    const result = parseMarketplaceJsonLenient(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.marketplace.plugins).toHaveLength(1);
      expect(result.marketplace.plugins[0]?.name).toBe('wordpress.com');
      expect(result.skippedPlugins).toEqual([]);
    }
  });

  it('skips individual invalid plugin entries instead of failing the whole document', () => {
    const raw = JSON.stringify({
      name: 'mixed',
      owner: { name: 'Mixed' },
      plugins: [
        { name: 'valid-one', source: { source: 'github', repo: 'owner/one' } },
        { name: 'Bad_Name', source: { source: 'github', repo: 'owner/two' } }, // caps + underscore
        { notEvenAnEntry: true },
        { name: 'valid-three', source: { source: 'github', repo: 'owner/three' } },
      ],
    });
    const result = parseMarketplaceJsonLenient(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.marketplace.plugins).toHaveLength(2);
      const names = result.marketplace.plugins.map((p) => p.name);
      expect(names).toEqual(['valid-one', 'valid-three']);

      expect(result.skippedPlugins).toHaveLength(2);
      expect(result.skippedPlugins[0]).toMatchObject({ index: 1, name: 'Bad_Name' });
      expect(result.skippedPlugins[0]?.error).toMatch(/kebab-case/i);
      expect(result.skippedPlugins[1]).toMatchObject({ index: 2 });
    }
  });

  it('fails fatally when the top-level envelope is missing required fields', () => {
    const result = parseMarketplaceJsonLenient(JSON.stringify({ name: 'no-owner', plugins: [] }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/^marketplace\.json validation failed:/);
    }
  });

  it('returns an error on invalid JSON', () => {
    const result = parseMarketplaceJsonLenient('not json');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/^Invalid JSON:/);
    }
  });
});
