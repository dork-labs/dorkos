import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { SecurityRelease } from '@dorkos/marketplace';
import type { InstallationRecord } from '../../installed-scanner.js';
import type { InstallationUpdateCheck } from '../../flows/update-types.js';
import {
  buildPluginManifest,
  stageInstalledPlugin,
  stageProjectPlugin,
} from '../../flows/__tests__/update-flow.fixtures.js';
import {
  readUpdateNotices,
  runUpdateNoticeCheck,
  skipSecurityUpdate,
  type RaiseUpdateNotice,
  type UpdateNoticeDeps,
  type UpdateNoticeMode,
} from '../update-notices.js';
import { readNotices, UPDATE_NOTICES_FILE } from '../notices-file.js';

/**
 * What the fake marketplace offers, by package name; `unknown` when the check
 * can't answer, `sidecarUnread` when its dorkos.json couldn't be read.
 */
type Offers = Record<
  string,
  { latest: string; fixes?: SecurityRelease[]; unknown?: true; sidecarUnread?: true }
>;

describe('update notices (DOR-3069, DOR-3829)', () => {
  let dorkHome: string;
  let offers: Offers;
  let mode: UpdateNoticeMode;
  let raise: ReturnType<typeof vi.fn<RaiseUpdateNotice>>;
  let planInstallations: ReturnType<
    typeof vi.fn<UpdateNoticeDeps['updateFlow']['planInstallations']>
  >;
  let deps: UpdateNoticeDeps;

  beforeEach(async () => {
    dorkHome = await mkdtemp(path.join(tmpdir(), 'update-notices-'));
    offers = {};
    mode = 'all';
    raise = vi.fn<RaiseUpdateNotice>();
    // A stand-in update flow: each installation is offered what `offers` says.
    planInstallations = vi.fn<UpdateNoticeDeps['updateFlow']['planInstallations']>(
      async ({ installations }: { installations: InstallationRecord[] }) => ({
        checks: installations.map((record): InstallationUpdateCheck => {
          const name = record.package.name;
          const offer = offers[name];
          const installed = record.declaredVersion ?? '';
          const update = offer !== undefined && !offer.unknown && offer.latest !== installed;
          return {
            packageName: name,
            installedVersion: installed,
            latestVersion: update ? offer.latest : installed,
            hasUpdate: update,
            marketplace: 'garden-market',
            status: offer?.unknown ? 'unknown' : update ? 'update-available' : 'current',
            installPath: record.package.installPath,
            type: 'plugin',
            scope: 'global',
            ...(update && offer.fixes && !offer.sidecarUnread && { securityFixes: offer.fixes }),
          };
        }),
        securityUnread: new Set(
          installations
            .filter((record) => offers[record.package.name]?.sidecarUnread)
            .map((record) => record.package.installPath)
        ),
      })
    );
    deps = {
      dorkHome,
      updateFlow: { planInstallations },
      mode: () => mode,
      raise,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      now: () => new Date('2026-12-06T12:00:00.000Z'),
    };
  });

  afterEach(async () => {
    await rm(dorkHome, { recursive: true, force: true });
  });

  /** Install `name` at `version` in the global scope. */
  async function install(name: string, version: string): Promise<void> {
    await stageInstalledPlugin({ dorkHome, manifest: buildPluginManifest({ name, version }) });
  }

  /** The kinds raised so far, in order. */
  const raisedKinds = () => raise.mock.calls.map(([kind]) => kind);

  it('tells the person about a security fix once, and stands its card until it is handled', async () => {
    await install('flow', '1.4.1');
    offers.flow = { latest: '1.4.2', fixes: [{ version: '1.4.2', summary: 'Fixes a hook.' }] };

    await runUpdateNoticeCheck(deps);
    await runUpdateNoticeCheck(deps);

    // The card's arrival, and the quiet history row it is also counted in.
    expect(raisedKinds()).toEqual(['marketplace.security_update', 'marketplace.updates_available']);
    expect(raise).toHaveBeenCalledWith('marketplace.security_update', {
      name: 'flow',
      from: '1.4.1',
      to: '1.4.2',
      installPath: expect.stringContaining('flow'),
      fix: '1.4.2',
    });
    const view = await readUpdateNotices(deps);
    expect(view).toMatchObject({
      mode: 'all',
      checkedAt: '2026-12-06T12:00:00.000Z',
      behindCount: 1,
    });
    expect(view.security.map((s) => [s.packageName, s.securityFixes])).toEqual([
      ['flow', [{ version: '1.4.2', summary: 'Fixes a hook.' }]],
    ]);
  });

  it('keeps a security card standing when a later check cannot answer', async () => {
    // Purpose: Security's Should on #5309. A failed check used to drop the
    // installation from the record, so the card and badge vanished until the
    // next good check. What the last good check said stands instead, untold again.
    await install('flow', '1.4.1');
    offers.flow = { latest: '1.4.2', fixes: [{ version: '1.4.2', summary: 'Fixes a hook.' }] };
    await runUpdateNoticeCheck(deps);

    offers.flow = { ...offers.flow, unknown: true };
    await runUpdateNoticeCheck(deps);

    const view = await readUpdateNotices(deps);
    expect(view.security.map((s) => [s.packageName, s.latestVersion])).toEqual([['flow', '1.4.2']]);
    expect(view.behindCount).toBe(1);
    expect(raisedKinds()).toEqual(['marketplace.security_update', 'marketplace.updates_available']);
  });

  it("keeps a security card when the marketplace's dorkos.json can't be read", async () => {
    // Purpose: Security's Should on #5309, second half. An unreadable sidecar
    // used to read as "no fixes", so the card and badge vanished until the next
    // good read. The last check's fixes stand, untold again.
    await install('flow', '1.4.1');
    offers.flow = { latest: '1.4.2', fixes: [{ version: '1.4.2', summary: 'Fixes a hook.' }] };
    await runUpdateNoticeCheck(deps);

    offers.flow = { ...offers.flow, sidecarUnread: true };
    await runUpdateNoticeCheck(deps);

    const view = await readUpdateNotices(deps);
    expect(view.security.map((s) => [s.packageName, s.securityFixes])).toEqual([
      ['flow', [{ version: '1.4.2', summary: 'Fixes a hook.' }]],
    ]);
    expect(raisedKinds()).toEqual(['marketplace.security_update', 'marketplace.updates_available']);
  });

  it('keeps no fixes across an unread sidecar once the offered version changes', async () => {
    // Purpose: kept fixes are only for the same versions; a newer offer, read
    // without its sidecar, is not claimed to fix anything.
    await install('flow', '1.4.1');
    offers.flow = { latest: '1.4.2', fixes: [{ version: '1.4.2' }] };
    await runUpdateNoticeCheck(deps);

    offers.flow = { latest: '1.5.0', sidecarUnread: true };
    await runUpdateNoticeCheck(deps);

    expect((await readUpdateNotices(deps)).security).toEqual([]);
  });

  it('drops kept fixes once the sidecar reads again without the mark', async () => {
    // Purpose: a marketplace that withdraws a mark is believed as soon as its
    // dorkos.json can be read again.
    await install('flow', '1.4.1');
    offers.flow = { latest: '1.4.2', fixes: [{ version: '1.4.2' }] };
    await runUpdateNoticeCheck(deps);
    offers.flow = { ...offers.flow, sidecarUnread: true };
    await runUpdateNoticeCheck(deps);

    offers.flow = { latest: '1.4.2' };
    await runUpdateNoticeCheck(deps);

    expect((await readUpdateNotices(deps)).security).toEqual([]);
  });

  it('drops a kept entry once a check answers again', async () => {
    // Purpose: a kept entry is only what the last good check said; the next
    // good answer replaces it, so a fix that was withdrawn stops showing.
    await install('flow', '1.4.1');
    offers.flow = { latest: '1.4.2', fixes: [{ version: '1.4.2' }] };
    await runUpdateNoticeCheck(deps);
    offers.flow = { ...offers.flow, unknown: true };
    await runUpdateNoticeCheck(deps);

    offers.flow = { latest: '1.4.1' };
    await runUpdateNoticeCheck(deps);

    const view = await readUpdateNotices(deps);
    expect(view.security).toEqual([]);
    expect(view.behindCount).toBe(0);
  });

  it('batches updates that are not security fixes into one quiet row', async () => {
    await install('flow', '1.4.0');
    await install('kit', '2.0.0');
    offers.flow = { latest: '1.5.0' };
    offers.kit = { latest: '2.1.0' };

    await runUpdateNoticeCheck(deps);

    expect(raisedKinds()).toEqual(['marketplace.updates_available']);
    expect((raise.mock.calls[0]![1] as { packages: unknown }).packages).toEqual(
      expect.arrayContaining([
        { name: 'flow', from: '1.4.0', to: '1.5.0' },
        { name: 'kit', from: '2.0.0', to: '2.1.0' },
      ])
    );
    // A newer version is news once more; the same one is not.
    offers.flow = { latest: '1.6.0' };
    await runUpdateNoticeCheck(deps);
    expect(raise.mock.calls[1]).toEqual([
      'marketplace.updates_available',
      { packages: [{ name: 'flow', from: '1.4.0', to: '1.6.0' }] },
    ]);
  });

  it('raises the security notice for a version told as ordinary, then marked as a fix', async () => {
    // Purpose: review Must 3. A fix usually ships before its advisory, so the
    // mark arriving later is still news.
    await install('flow', '1.4.0');
    offers.flow = { latest: '1.5.0' };
    await runUpdateNoticeCheck(deps);
    offers.flow = { latest: '1.5.0', fixes: [{ version: '1.5.0' }] };

    await runUpdateNoticeCheck(deps);
    await runUpdateNoticeCheck(deps);

    expect(raisedKinds()).toEqual(['marketplace.updates_available', 'marketplace.security_update']);
  });

  it('under security-only, raises no row for ordinary updates and counts only security fixes', async () => {
    mode = 'security-only';
    await install('flow', '1.4.1');
    await install('kit', '2.0.0');
    offers.flow = { latest: '1.4.2', fixes: [{ version: '1.4.2' }] };
    offers.kit = { latest: '2.1.0' };

    await runUpdateNoticeCheck(deps);

    expect(raisedKinds()).toEqual(['marketplace.security_update']);
    expect((await readUpdateNotices(deps)).behindCount).toBe(1);
  });

  it('after security-only, tells the ordinary updates once and never re-tells a fix', async () => {
    mode = 'security-only';
    await install('flow', '1.4.1');
    await install('kit', '2.0.0');
    offers.flow = { latest: '1.4.2', fixes: [{ version: '1.4.2' }] };
    offers.kit = { latest: '2.1.0' };
    await runUpdateNoticeCheck(deps);
    mode = 'all';

    await runUpdateNoticeCheck(deps);
    await runUpdateNoticeCheck(deps);

    expect(raisedKinds()).toEqual(['marketplace.security_update', 'marketplace.updates_available']);
    expect(raise.mock.calls[1]).toEqual([
      'marketplace.updates_available',
      { packages: [{ name: 'kit', from: '2.0.0', to: '2.1.0' }] },
    ]);
  });

  it('writes nothing when notices are turned off while the marketplaces answer', async () => {
    await install('flow', '1.4.1');
    offers.flow = { latest: '1.4.2', fixes: [{ version: '1.4.2' }] };
    const plan = planInstallations.getMockImplementation()!;
    planInstallations.mockImplementationOnce(async (req) => {
      mode = 'off';
      return plan(req);
    });

    expect(await runUpdateNoticeCheck(deps)).toBeUndefined();
    expect(raise).not.toHaveBeenCalled();
  });

  it('reaches no marketplace and shows nothing while the setting is off', async () => {
    await install('flow', '1.4.1');
    offers.flow = { latest: '1.4.2', fixes: [{ version: '1.4.2' }] };
    await runUpdateNoticeCheck(deps);
    mode = 'off';
    planInstallations.mockClear();

    expect(await runUpdateNoticeCheck(deps)).toBeUndefined();
    expect(planInstallations).not.toHaveBeenCalled();
    expect(await readUpdateNotices(deps)).toMatchObject({
      mode: 'off',
      security: [],
      behindCount: 0,
    });
  });

  it('skipping a fix hides its card until a newer security release is on offer', async () => {
    await install('flow', '1.4.1');
    offers.flow = { latest: '1.4.2', fixes: [{ version: '1.4.2' }] };
    await runUpdateNoticeCheck(deps);
    const [card] = (await readUpdateNotices(deps)).security;

    // A stale card can't skip a version it never showed.
    expect(await skipSecurityUpdate(deps, card!.installPath, '1.4.9')).toEqual({
      refused: 'not-offered',
    });
    expect(await skipSecurityUpdate(deps, card!.installPath, '1.4.2')).toEqual({ skipped: true });
    const afterSkip = await readUpdateNotices(deps);
    expect(afterSkip.security).toEqual([]);
    // The Installed row can still offer "Update anyway".
    expect(afterSkip.skipped.map((s) => [s.packageName, s.skippedFix])).toEqual([
      ['flow', '1.4.2'],
    ]);

    // An ordinary newer version keeps it skipped (no new fix arrived), and is
    // told as an ordinary update.
    offers.flow = { latest: '1.5.0', fixes: [{ version: '1.4.2' }] };
    await runUpdateNoticeCheck(deps);
    expect((await readUpdateNotices(deps)).security).toEqual([]);
    expect(raisedKinds()).toEqual([
      'marketplace.security_update',
      'marketplace.updates_available',
      'marketplace.updates_available',
    ]);

    // A newer fix brings the card, and the notice, back.
    offers.flow = { latest: '1.6.0', fixes: [{ version: '1.4.2' }, { version: '1.6.0' }] };
    await runUpdateNoticeCheck(deps);
    const afterNewerFix = await readUpdateNotices(deps);
    expect(afterNewerFix.security).toHaveLength(1);
    expect(afterNewerFix.skipped).toEqual([]);
    expect(raisedKinds()).toEqual([
      'marketplace.security_update',
      'marketplace.updates_available',
      'marketplace.updates_available',
      'marketplace.security_update',
      'marketplace.updates_available',
    ]);
  });

  it('counts packages, not installations, for the badge', async () => {
    await install('flow', '1.4.0');
    const project = await mkdtemp(path.join(tmpdir(), 'update-notices-project-'));
    await stageProjectPlugin({
      projectPath: project,
      manifest: buildPluginManifest({ name: 'flow', version: '1.4.0' }),
    });
    deps.listAgentScopes = () => [{ projectPath: project, id: 'agent-1', name: 'Kai' }];
    offers.flow = { latest: '1.5.0' };

    await runUpdateNoticeCheck(deps);

    // Two installations were found and offered the update...
    expect((await readNotices(dorkHome)).updates).toHaveLength(2);
    // ...and they are one package to the person, in the badge and the row.
    expect((await readUpdateNotices(deps)).behindCount).toBe(1);
    expect(raise).toHaveBeenCalledWith('marketplace.updates_available', {
      packages: [{ name: 'flow', from: '1.4.0', to: '1.5.0' }],
    });
    await rm(project, { recursive: true, force: true });
  });

  it('drops a card as soon as the installation is updated, without another check', async () => {
    await install('flow', '1.4.1');
    offers.flow = { latest: '1.4.2', fixes: [{ version: '1.4.2' }] };
    await runUpdateNoticeCheck(deps);

    await install('flow', '1.4.2');

    expect(await readUpdateNotices(deps)).toMatchObject({ security: [], behindCount: 0 });
  });

  it('forgets what it said about an installation that is gone, and writes one record', async () => {
    await install('flow', '1.4.0');
    offers.flow = { latest: '1.5.0' };
    await runUpdateNoticeCheck(deps);
    await rm(path.join(dorkHome, 'plugins', 'flow'), { recursive: true, force: true });

    const record = await runUpdateNoticeCheck(deps);

    expect(record).toMatchObject({ updates: [], notified: {}, skipped: {} });
    const written = JSON.parse(
      await readFile(path.join(dorkHome, 'marketplace', UPDATE_NOTICES_FILE), 'utf-8')
    );
    expect(written).toEqual(record);
  });
});
