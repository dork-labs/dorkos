/**
 * What an install reports about itself (DOR-4988): never the name the person
 * typed, never free text from the marketplace field, a placeholder for a
 * folder install, an honest source kind, and only error-class-shaped codes.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { InstallTelemetryEventSchema } from '@dorkos/shared/marketplace-install-telemetry';

import { InstallDispatcher } from '../../installer/install-dispatch.js';
import type { InstallerDeps } from '../../installer/marketplace-installer.js';
import type { PackageStager } from '../../installer/staging.js';
import type { ResolvedPackageSource } from '../../package-resolver.js';
import {
  DIRECT_SOURCE_LABEL,
  LOCAL_PACKAGE_LABEL,
  UNRESOLVED_PACKAGE_LABEL,
  buildInstallEvent,
  installSourceType,
} from '../install-event.js';
import {
  _resetTelemetryReporter,
  registerTelemetryReporter,
  type InstallEvent,
} from '../telemetry-hook.js';
import { buildPayload } from '../telemetry-reporter.js';

const INSTALL_ID = '7c6d2b9a-9f44-4f3a-bf67-3f3aa6bbf7c4';
const DORKOS_ADDRESS = 'https://github.com/dork-labs/marketplace';
const OFFICIAL_ADDRESS = 'https://github.com/anthropics/claude-plugins-official';
const PRIVATE_ADDRESS = 'https://github.com/acme-example/private-marketplace';
const HASHED = /^h:[0-9a-f]{16}$/;

/** The marketplaces this install has configured, by name, with their addresses. */
const CONFIGURED = new Map<string, string>();

/**
 * Run a dispatcher whose resolve fails, and return the event it reported and
 * the body that would be sent. Only the names in {@link CONFIGURED} are
 * configured marketplaces.
 */
async function failedInstall(
  name: string,
  marketplace?: string
): Promise<{ event: InstallEvent; body: string }> {
  const events: InstallEvent[] = [];
  registerTelemetryReporter(async (event) => {
    events.push(event);
  });
  const stager = {
    resolveAndValidate: () => Promise.reject(new Error(`could not resolve ${name}`)),
  } as unknown as PackageStager;
  const deps = {
    resolver: { configuredMarketplaceAddress: async (m: string) => CONFIGURED.get(m) },
  } as unknown as InstallerDeps;
  const dispatcher = new InstallDispatcher(deps, stager);
  await expect(dispatcher.installStaged({ name, marketplace })).rejects.toThrow();
  expect(events).toHaveLength(1);
  const event = events[0]!;
  return { event, body: JSON.stringify(buildPayload(event, INSTALL_ID, '1.2.3')) };
}

afterEach(() => {
  _resetTelemetryReporter();
  CONFIGURED.clear();
});

describe('an install that fails before its package resolves', () => {
  it.each([
    ['a folder path', '/Users/kai-example/private-client-work/agent-pack'],
    ['a github shorthand', 'github:kai-example/secret-repo'],
    ['a URL carrying a token', 'pack@https://kai:ghp_madeUpToken123@git.example.com/kai/pack.git'],
  ])('never sends %s anywhere in the payload', async (_label, name) => {
    const { event, body } = await failedInstall(name);

    expect(body).not.toContain(name);
    for (const part of [
      'kai-example',
      'secret-repo',
      'private-client-work',
      'ghp_madeUpToken123',
    ]) {
      expect(body).not.toContain(part);
    }
    expect(event.packageName).toBe(UNRESOLVED_PACKAGE_LABEL);
    expect(event.marketplace).toBe(DIRECT_SOURCE_LABEL);
    expect(event.sourceType).toBe('unknown');
    // Nothing says what kind of package it would have been (DOR-5052).
    expect(event.type).toBe('unknown');
    expect(InstallTelemetryEventSchema.safeParse(JSON.parse(body)).success).toBe(true);
  });
});

describe('installSourceType', () => {
  const resolved = (r: Partial<ResolvedPackageSource>): ResolvedPackageSource => ({
    kind: 'marketplace',
    packageName: 'code-reviewer',
    ...r,
  });

  it.each<[string, ResolvedPackageSource | null, string]>([
    ['nothing resolved', null, 'unknown'],
    ['a folder on this computer', resolved({ kind: 'local', localPath: '/tmp/pack' }), 'local'],
    [
      'a github shorthand',
      resolved({ kind: 'git', pluginSource: { source: 'url', url: 'https://github.com/a/b' } }),
      'github',
    ],
    [
      'a direct non-GitHub URL',
      resolved({ kind: 'git', pluginSource: { source: 'url', url: 'https://gitlab.com/a/b' } }),
      'url',
    ],
    [
      'a relative-path marketplace entry',
      resolved({ pluginSource: './plugins/a' }),
      'relative-path',
    ],
    [
      'a github marketplace entry',
      resolved({ pluginSource: { source: 'github', repo: 'a/b' } }),
      'github',
    ],
    [
      'a marketplace entry declared as a URL',
      resolved({ pluginSource: { source: 'url', url: 'https://github.com/a/b' } }),
      'url',
    ],
  ])('labels %s', (_label, source, expected) => {
    expect(installSourceType(source)).toBe(expected);
  });
});

describe('buildInstallEvent', () => {
  const base = {
    packageType: 'plugin' as const,
    outcome: 'failure' as const,
    durationMs: 12,
  };

  it('uses the resolved name and marketplace once resolved', () => {
    const event = buildInstallEvent({
      ...base,
      resolved: {
        kind: 'marketplace',
        packageName: 'code-reviewer',
        marketplaceName: 'dorkos-community',
        pluginSource: './plugins/code-reviewer',
      },
      packageType: 'shape',
      configuredMarketplace: { name: 'something-else', address: PRIVATE_ADDRESS },
      outcome: 'success',
    });
    expect(event).toMatchObject({
      packageName: 'code-reviewer',
      marketplace: 'dorkos-community',
      type: 'shape',
      sourceType: 'relative-path',
    });
  });

  it.each(['success', 'failure'] as const)(
    'sends <local>, never the folder name, for a %s folder install',
    (outcome) => {
      const event = buildInstallEvent({
        ...base,
        outcome,
        resolved: {
          kind: 'local',
          packageName: 'kais-client-project',
          localPath: '/Users/kai-example/kais-client-project',
        },
      });
      expect(event.packageName).toBe(LOCAL_PACKAGE_LABEL);
      expect(JSON.stringify(event)).not.toContain('kai');
    }
  );
});

// DOR-4993, confirmed for DOR-5052: a package installed by direct link names
// someone's repository, so its name leaves only as a hash.
describe('a direct-link install', () => {
  it.each([
    ['a github.com URL', 'https://github.com/kai-example/secret-repo'],
    ['a URL on another host', 'https://git.example.com/kai-example/secret-repo.git'],
  ])('sends %s as a hashed name under <direct>', (_label, url) => {
    const event = buildInstallEvent({
      resolved: {
        kind: 'git',
        packageName: 'secret-repo',
        pluginSource: { source: 'url', url },
        gitUrl: url,
      },
      packageType: 'plugin',
      outcome: 'success',
      durationMs: 5,
    });
    const payload = buildPayload(event, INSTALL_ID, '1.2.3');

    expect(payload.packageName).toMatch(HASHED);
    expect(payload.marketplace).toBe(DIRECT_SOURCE_LABEL);
    expect(JSON.stringify(payload)).not.toContain('secret-repo');
    expect(JSON.stringify(payload)).not.toContain('kai-example');
  });
});

// DOR-4993: names leave as written only for a public marketplace DorkOS ships
// with, matched by name AND address. Anyone can remove a default and add their
// own source under its name, pointing at a private repository.
describe('which marketplaces send names as written', () => {
  /** The payload for a successful install from marketplace `name` at `address`. */
  function fromMarketplace(name: string, address: string) {
    const event = buildInstallEvent({
      resolved: {
        kind: 'marketplace',
        packageName: 'code-reviewer',
        marketplaceName: name,
        marketplaceSourceUrl: address,
        pluginSource: './plugins/code-reviewer',
      },
      packageType: 'agent',
      outcome: 'success',
      durationMs: 5,
    });
    return buildPayload(event, INSTALL_ID, '1.2.3');
  }

  it.each<[string, string, string, boolean]>([
    ['the DorkOS marketplace', 'dorkos-community', DORKOS_ADDRESS, true],
    [
      'its address spelled with capitals, .git and a slash',
      'dorkos-community',
      'HTTPS://github.com/Dork-Labs/marketplace.git/',
      true,
    ],
    ['the official Claude plugins marketplace', 'claude-plugins-official', OFFICIAL_ADDRESS, true],
    ['a private source named dorkos-community', 'dorkos-community', PRIVATE_ADDRESS, false],
    ['the name in other capitals', 'Dorkos-Community', DORKOS_ADDRESS, false],
    ['the name with a trailing space', 'dorkos-community ', DORKOS_ADDRESS, false],
    ["one default's name on the other's address", 'dorkos-community', OFFICIAL_ADDRESS, false],
    ['a private marketplace', 'acme-internal', PRIVATE_ADDRESS, false],
  ])('%s', (_label, name, address, asWritten) => {
    const payload = fromMarketplace(name, address);
    if (asWritten) {
      expect(payload.packageName).toBe('code-reviewer');
      expect(payload.marketplace).toBe(name);
    } else {
      expect(payload.packageName).toMatch(HASHED);
      expect(payload.marketplace).toMatch(HASHED);
    }
  });

  it.each<[string, string, boolean]>([
    ['the DorkOS marketplace', DORKOS_ADDRESS, true],
    ['a private source named dorkos-community', PRIVATE_ADDRESS, false],
  ])(
    'an unresolved install from %s sends the marketplace name only when public',
    async (_label, address, asWritten) => {
      CONFIGURED.set('dorkos-community', address);

      const { event } = await failedInstall('code-reviewer', 'dorkos-community');
      const payload = buildPayload(event, INSTALL_ID, '1.2.3');

      expect(payload.packageName).toBe(UNRESOLVED_PACKAGE_LABEL);
      if (asWritten) expect(payload.marketplace).toBe('dorkos-community');
      else expect(payload.marketplace).toMatch(HASHED);
    }
  );
});
