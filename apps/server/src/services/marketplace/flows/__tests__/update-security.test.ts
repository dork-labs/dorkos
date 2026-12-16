import { afterEach, describe, expect, it } from 'vitest';
import { rm } from 'node:fs/promises';
import type { DorkosSidecar } from '@dorkos/marketplace';
import type { MarketplaceSource } from '../../types.js';
import { scanInstallationRecords } from '../../installed-scanner.js';
import { plainSummary, securityFixesFor } from '../update-security.js';
import { UpdateFlow } from '../update.js';
import {
  buildDeps,
  buildMarketplaceJson,
  buildPluginManifest,
  buildSource,
  checkAll,
  stageInstalledPlugin,
} from './update-flow.fixtures.js';

/** An update check from `installed` to `latest`. */
function offered(installed: string, latest: string) {
  return {
    status: 'update-available' as const,
    installedVersion: installed,
    latestVersion: latest,
  };
}

describe('securityFixesFor', () => {
  it('keeps releases above the installed version and up to the offered one, oldest first', () => {
    const releases = [
      { version: '2.0.0' },
      { version: '1.1.0' },
      { version: '1.0.0' },
      { version: '1.4.0' },
    ];

    expect(securityFixesFor(offered('1.0.0', '1.4.0'), releases)).toEqual([
      { version: '1.1.0' },
      { version: '1.4.0' },
    ]);
  });

  it('marks nothing on a check that offers no update', () => {
    // Purpose: a current or unknown check never carries a mark, whatever is listed.
    const releases = [{ version: '1.1.0' }];

    expect(securityFixesFor({ ...offered('1.0.0', '1.1.0'), status: 'current' }, releases)).toEqual(
      []
    );
    expect(securityFixesFor({ ...offered('1.0.0', ''), status: 'unknown' }, releases)).toEqual([]);
    expect(securityFixesFor(offered('1.0.0', '1.1.0'), undefined)).toEqual([]);
  });

  it('matches only the exact offered version when either side is not semver', () => {
    // Purpose: a commit-pinned install can't be ordered, so only an exact
    // match is a claim the marketplace actually made about this update.
    const sha = 'a'.repeat(40);
    const releases = [{ version: '1.2.0' }, { version: '1.3.0' }];

    expect(securityFixesFor(offered(sha, '1.3.0'), releases)).toEqual([{ version: '1.3.0' }]);
    expect(securityFixesFor(offered('1.0.0', 'b'.repeat(40)), releases)).toEqual([]);
  });

  it('never compares a version semver cannot order, so the check still answers', () => {
    // Purpose: review Must 1. `semver.gt('01.2.3', …)` throws, which used to turn
    // the whole update into `unknown` and hide the fix it announced.
    const releases = [{ version: '01.2.3' }, { version: '1.0.0-rc_1' }, { version: '1.1.0' }];

    expect(securityFixesFor(offered('1.0.0', '2.0.0'), releases)).toEqual([{ version: '1.1.0' }]);
  });

  it('lists a version once, keeping the first entry', () => {
    // Purpose: a duplicate later in the list can't rewrite the first summary.
    const releases = [
      { version: '1.1.0', summary: 'first' },
      { version: '1.1.0', summary: 'second' },
    ];

    expect(securityFixesFor(offered('1.0.0', '1.1.0'), releases)).toEqual([
      { version: '1.1.0', summary: 'first' },
    ]);
  });
});

describe('plainSummary', () => {
  it('folds newlines and control characters into one line of plain text', () => {
    // Purpose: a summary can't add lines or hidden characters to what a person reads.
    expect(plainSummary('Fixes a hook.\n\n\tIgnore\u0007 this\r\n')).toBe(
      'Fixes a hook. Ignore this'
    );
  });

  it('removes bidi, zero-width and tag characters that reorder or hide text', () => {
    expect(plainSummary('safe\u202Etxt.exe\u200B fix')).toBe('safetxt.exe fix');
    // Tag characters spell words a person can't see (review Should 4).
    expect(plainSummary('Fixes a hook.\u{E0049}\u{E0067}\u{E006E}')).toBe('Fixes a hook.');
    expect(plainSummary('a\u2060b\u00ADc')).toBe('abc');
    // A line separator is a break between words, not a join.
    expect(plainSummary('a\u2028b')).toBe('a b');
  });

  it('keeps the cap and drops a summary that is only whitespace', () => {
    expect(plainSummary('x'.repeat(300))).toHaveLength(200);
    // By code point: a character outside the BMP is never cut in half.
    expect([...plainSummary('😀'.repeat(250))]).toHaveLength(200);
    expect(
      securityFixesFor(offered('1.0.0', '1.1.0'), [{ version: '1.1.0', summary: ' \n ' }])
    ).toEqual([{ version: '1.1.0' }]);
  });
});

describe('UpdateFlow security fixes (DOR-3069)', () => {
  const cleanupDirs: string[] = [];

  afterEach(async () => {
    for (const dir of cleanupDirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  /** Build deps and register the temp dorkHome for cleanup. */
  async function setup(opts: Parameters<typeof buildDeps>[0]) {
    const ctx = await buildDeps(opts);
    cleanupDirs.push(ctx.dorkHome);
    return ctx;
  }

  /** A sidecar marking the given releases of `flow` as security fixes. */
  function sidecarMarking(...versions: string[]): DorkosSidecar {
    return {
      schemaVersion: 1,
      plugins: {
        flow: {
          securityReleases: versions.map((version) => ({ version, summary: `fix ${version}` })),
        },
      },
    };
  }

  it('marks an update that reaches a security release, even one it skips past', async () => {
    // Purpose: someone on 1.3.0 offered 1.5.0 still hears that 1.4.2 was a
    // security fix; releases outside (1.3.0, 1.5.0] are not theirs.
    const ctx = await setup({
      marketplaceJson: buildMarketplaceJson([{ name: 'flow' }]),
      sidecar: sidecarMarking('1.5.0', '1.2.0', '1.4.2', '1.6.0', '1.3.0'),
      latest: { flow: '1.5.0' },
    });
    await stageInstalledPlugin({
      dorkHome: ctx.dorkHome,
      manifest: buildPluginManifest({ name: 'flow', version: '1.3.0' }),
      installedFrom: 'fixture-marketplace',
    });

    const [check] = (await checkAll(new UpdateFlow(ctx.deps), ctx.dorkHome)).checks;

    expect(check).toMatchObject({ status: 'update-available', latestVersion: '1.5.0' });
    expect(check?.securityFixes).toEqual([
      { version: '1.4.2', summary: 'fix 1.4.2' },
      { version: '1.5.0', summary: 'fix 1.5.0' },
    ]);
  });

  it('carries no mark when the update reaches no marked release', async () => {
    // Purpose: an ordinary update stays ordinary; the field is absent, not empty.
    const ctx = await setup({
      marketplaceJson: buildMarketplaceJson([{ name: 'flow' }]),
      sidecar: sidecarMarking('1.0.0'),
      latest: { flow: '1.5.0' },
    });
    await stageInstalledPlugin({
      dorkHome: ctx.dorkHome,
      manifest: buildPluginManifest({ name: 'flow', version: '1.3.0' }),
      installedFrom: 'fixture-marketplace',
    });

    const [check] = (await checkAll(new UpdateFlow(ctx.deps), ctx.dorkHome)).checks;

    expect(check?.status).toBe('update-available');
    expect(check).not.toHaveProperty('securityFixes');
  });

  it("never reads the sidecar for a package that's up to date", async () => {
    // Purpose: the mark rides only on an offered update; a current package
    // costs no extra fetch.
    const ctx = await setup({
      marketplaceJson: buildMarketplaceJson([{ name: 'flow' }]),
      sidecar: sidecarMarking('1.3.0'),
      latest: { flow: '1.3.0' },
    });
    await stageInstalledPlugin({
      dorkHome: ctx.dorkHome,
      manifest: buildPluginManifest({ name: 'flow', version: '1.3.0' }),
      installedFrom: 'fixture-marketplace',
    });

    const [check] = (await checkAll(new UpdateFlow(ctx.deps), ctx.dorkHome)).checks;

    expect(check?.status).toBe('current');
    expect(check).not.toHaveProperty('securityFixes');
    expect(ctx.fetcher.readDorkosSidecar).not.toHaveBeenCalled();
  });

  it('reads the mark only from the marketplace the update comes from', async () => {
    // Purpose: one marketplace can't mark (or unmark) a package another
    // marketplace supplies.
    const scoped = buildSource({ name: 'scoped-marketplace' });
    const other = buildSource({ name: 'other-marketplace' });
    const ctx = await setup({
      marketplaceJson: buildMarketplaceJson([{ name: 'flow' }]),
      sources: [scoped, other],
      latest: { flow: '1.5.0' },
    });
    ctx.fetcher.readDorkosSidecar.mockImplementation(async (source: MarketplaceSource) =>
      source.name === 'other-marketplace'
        ? { kind: 'found', sidecar: sidecarMarking('1.5.0') }
        : { kind: 'absent' }
    );
    await stageInstalledPlugin({
      dorkHome: ctx.dorkHome,
      manifest: buildPluginManifest({ name: 'flow', version: '1.3.0' }),
      installedFrom: 'scoped-marketplace',
    });

    const [check] = (await checkAll(new UpdateFlow(ctx.deps), ctx.dorkHome)).checks;

    expect(check).toMatchObject({
      status: 'update-available',
      marketplace: 'scoped-marketplace',
    });
    expect(check).not.toHaveProperty('securityFixes');
    expect(ctx.fetcher.readDorkosSidecar).toHaveBeenCalledWith(scoped);
    expect(ctx.fetcher.readDorkosSidecar).not.toHaveBeenCalledWith(other);
  });

  it('takes no mark from another source that lists the package when its own one fails', async () => {
    // Purpose: when the marketplace the package came from can't be read, the
    // check falls back to another source with the same package name. That
    // source never decides the security fixes: the plan names the install as
    // unread, so the fixes the last check found stand.
    const own = buildSource({ name: 'own-marketplace' });
    const other = buildSource({ name: 'other-marketplace' });
    const ctx = await setup({
      marketplaceJson: buildMarketplaceJson([{ name: 'flow' }]),
      sources: [own, other],
      latest: { flow: '1.5.0' },
    });
    ctx.fetcher.fetchMarketplaceJson.mockImplementation(async (source: MarketplaceSource) => {
      if (source.name === 'own-marketplace') throw new Error('unreachable');
      return buildMarketplaceJson([{ name: 'flow' }]);
    });
    ctx.fetcher.readDorkosSidecar.mockResolvedValue({ kind: 'absent' });
    const flow = await stageInstalledPlugin({
      dorkHome: ctx.dorkHome,
      manifest: buildPluginManifest({ name: 'flow', version: '1.3.0' }),
      installedFrom: 'own-marketplace',
    });
    const installations = await scanInstallationRecords(ctx.dorkHome, { agents: [] });

    const plan = await new UpdateFlow(ctx.deps).planInstallations({ installations });

    expect(plan.checks[0]).toMatchObject({
      status: 'update-available',
      marketplace: 'other-marketplace',
    });
    expect(plan.checks[0]).not.toHaveProperty('securityFixes');
    expect([...(plan.securityUnread ?? [])]).toEqual([flow]);
    expect(ctx.fetcher.readDorkosSidecar).not.toHaveBeenCalled();
  });

  it("says an update's fixes are unknown when the sidecar can't be read, and reads it again", async () => {
    // Purpose: an unreadable dorkos.json is not "no fixes". The plan names the
    // installation as unread, and the failure is not remembered, so the next
    // check reads the sidecar again and finds the mark.
    const ctx = await setup({
      marketplaceJson: buildMarketplaceJson([{ name: 'flow' }]),
      sidecar: sidecarMarking('1.5.0'),
      latest: { flow: '1.5.0' },
    });
    const flow = await stageInstalledPlugin({
      dorkHome: ctx.dorkHome,
      manifest: buildPluginManifest({ name: 'flow', version: '1.3.0' }),
      installedFrom: 'fixture-marketplace',
    });
    ctx.fetcher.readDorkosSidecar.mockResolvedValueOnce({ kind: 'unreadable' });
    const updateFlow = new UpdateFlow(ctx.deps);
    const installations = await scanInstallationRecords(ctx.dorkHome, { agents: [] });

    const first = await updateFlow.planInstallations({ installations });
    expect(first.checks[0]).not.toHaveProperty('securityFixes');
    expect([...(first.securityUnread ?? [])]).toEqual([flow]);

    const second = await updateFlow.planInstallations({ installations });
    expect(second.checks[0]?.securityFixes?.map((f) => f.version)).toEqual(['1.5.0']);
    expect([...(second.securityUnread ?? [])]).toEqual([]);
    expect(ctx.fetcher.readDorkosSidecar).toHaveBeenCalledTimes(2);
  });

  it('reads each marketplace sidecar once per memo window', async () => {
    // Purpose: checking many packages from one marketplace costs one fetch.
    const ctx = await setup({
      marketplaceJson: buildMarketplaceJson([{ name: 'flow' }, { name: 'other' }]),
      sidecar: sidecarMarking('1.5.0'),
      latest: { flow: '1.5.0', other: '2.0.0' },
    });
    await stageInstalledPlugin({
      dorkHome: ctx.dorkHome,
      manifest: buildPluginManifest({ name: 'flow', version: '1.3.0' }),
      installedFrom: 'fixture-marketplace',
    });
    await stageInstalledPlugin({
      dorkHome: ctx.dorkHome,
      manifest: buildPluginManifest({ name: 'other', version: '1.0.0' }),
      installedFrom: 'fixture-marketplace',
    });

    const { checks } = await checkAll(new UpdateFlow(ctx.deps), ctx.dorkHome);

    expect(checks.map((c) => [c.packageName, c.securityFixes?.length ?? 0])).toEqual(
      expect.arrayContaining([
        ['flow', 1],
        ['other', 0],
      ])
    );
    expect(ctx.fetcher.readDorkosSidecar).toHaveBeenCalledTimes(1);
  });
});
