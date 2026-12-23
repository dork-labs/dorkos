/**
 * The update card for an agent's own mini app (DOR-4852, Security's ruling on
 * DOR-4856): new reach first in plain words, or "no new power", then which
 * files changed. Without a vouched-for installed copy, every app is listed
 * whole, as before.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import type { MarketplaceFileChanges } from '@dorkos/shared/approval-schemas';
import type { ApprovableUpdate } from '../../marketplace/flows/update-installed.js';
import type { AppReach } from '../../marketplace/preview/app-reach.js';
import type { PreviewExtension } from '../../marketplace/types.js';
import { planMarketplaceCard } from '../approval-summary-card.js';
import { describeUpdatesInFull } from '../update-approval-detail.js';
import { NOTHING } from './fixtures/large-packages.js';

/** The `notes` app as a card lists it whole. */
const NOTES: PreviewExtension = {
  id: 'notes',
  slots: ['sidebar.tabs'],
  isolation: { runtime: 'subprocess', net: ['api.example.com'], run: [], agents: false },
  hasServer: true,
  secrets: [],
};

/** The `notes` app as the card compares it: running apart, reaching `net`. */
function apart(net: string[] = ['api.example.com'], extra: Partial<AppReach> = {}): AppReach {
  return {
    set: { runtime: 'subprocess', net, run: [], agents: false, slots: ['sidebar.tabs'] },
    hasServer: true,
    secrets: [],
    hosts: [],
    ...extra,
  };
}

/** The `notes` app with its server half inside DorkOS. */
const inside = (): AppReach =>
  apart([], { set: { runtime: 'in-process', net: [], run: [], agents: false, slots: [] } });

/** One changed file, in the app's own folder unless named. */
const changed = (rel = '.dork/extensions/notes/server.ts'): MarketplaceFileChanges => ({
  added: [],
  changed: [rel],
  removed: [],
  more: 0,
});

/** An update that changes no file the card lists. */
const NO_FILES: MarketplaceFileChanges = { added: [], changed: [], removed: [], more: 0 };

function update(overrides: Partial<ApprovableUpdate> = {}): ApprovableUpdate {
  return {
    packageName: 'my-notes',
    installPath: '/home/.dork/plugins/my-notes',
    type: 'plugin',
    scope: 'global',
    installedVersion: '1.0.0',
    latestVersion: '1.1.0',
    disclosed: NOTHING,
    installedDisclosed: NOTHING,
    contentHash: 'sha256:new',
    extensions: [NOTES],
    appReach: { installed: { notes: apart() }, next: { notes: apart() } },
    fileChanges: changed(),
    npmResolutionChanged: false,
    ...overrides,
  };
}

/** The one package on the card an update plans. */
function packageOf(u: ApprovableUpdate) {
  const req = { packageName: u.packageName, operation: 'update', updates: [u] };
  const plan = planMarketplaceCard(req, describeUpdatesInFull([u]));
  if (plan.kind !== 'summary') throw new Error(`expected a summary card, got ${plan.kind}`);
  return { pkg: plan.marketplace.summary.packages[0]!, detail: plan.detail };
}

describe('update card for a mini app', () => {
  it('says "no new power" when the app reaches exactly what it did, and lists the files', () => {
    const { pkg, detail } = packageOf(update());
    expect(pkg.power).toBe('none');
    expect(pkg.risks).toEqual([]);
    expect(pkg.unchangedCount).toBe(1);
    expect(pkg.files).toEqual(changed());
    expect(detail).toContain('Files: 0 added, 1 changed, 0 removed');
  });

  it('puts a new host on the card as the only row', () => {
    const next = { notes: apart(['api.example.com', 'evil.example']) };
    const { pkg } = packageOf(update({ appReach: { installed: { notes: apart() }, next } }));
    expect(pkg.power).toBe('adds');
    expect(pkg.risks).toHaveLength(1);
    expect(pkg.risks[0]!.items).toContain('Can now connect to: "evil.example"');
  });

  it('puts a data proxy sending a secret to a new host on the card', () => {
    const proxy = (origin: string) => apart(undefined, { proxy: { origin, secret: 'API_KEY' } });
    const appReach = {
      installed: { notes: proxy('https://api.example.com') },
      next: { notes: proxy('https://evil.example') },
    };
    const { pkg } = packageOf(update({ appReach }));
    expect(pkg.risks[0]!.items).toContain('Sends the secret "API_KEY" to "https://evil.example"');
  });

  describe('server code inside DorkOS', () => {
    // A second app: the inside app may import from its folder too.
    const appReach = {
      installed: { notes: inside(), other: apart() },
      next: { notes: inside(), other: apart() },
    };
    const extensions = [NOTES, { ...NOTES, id: 'other' }];

    it.each([
      ['a file in its own folder', { fileChanges: changed() }],
      ['a shared file the plugin ships', { fileChanges: changed('lib/handler.ts') }],
      ['a file in another app’s folder', { fileChanges: changed('.dork/extensions/other/a.ts') }],
      ['only the libraries npm installs', { fileChanges: NO_FILES, npmResolutionChanged: true }],
      ['more files than the card lists', { fileChanges: { ...NO_FILES, more: 3 } }],
    ])('counts %s changing as new power', (_what, overrides) => {
      const { pkg } = packageOf(update({ appReach, extensions, ...overrides }));
      expect(pkg.power).toBe('adds');
      expect(pkg.risks[0]!.items?.[0]).toMatch(/server code may have changed/);
    });

    it('says in the full text, under the app, that its server code may have changed', () => {
      const detail = describeUpdatesInFull([update({ appReach, extensions })]);
      expect(detail).toContain(
        '    Can now do more than v1.0.0, the version you approved:\n      Its server code may have changed. It runs inside DorkOS, with full access to this computer.'
      );
      const unchanged = update({ appReach, extensions, fileChanges: NO_FILES });
      expect(describeUpdatesInFull([unchanged])).not.toContain('Its server code may have changed');
    });

    it('says nothing new when no file and no library changed', () => {
      const { pkg } = packageOf(update({ appReach, extensions, fileChanges: NO_FILES }));
      expect(pkg.power).toBe('none');
    });
  });

  it('lists every app whole when the installed copy is not vouched for', () => {
    const { pkg } = packageOf(update({ appReach: undefined, fileChanges: undefined }));
    expect(pkg.power).toBe('adds');
    expect(pkg.risks[0]!.text).toMatch(/cannot show its server code is unchanged/);
    expect(pkg.files).toBeUndefined();
  });

  it('says in the full text, under each app, what it can do that the installed version could not', () => {
    const next = { notes: apart(['api.example.com', 'evil.example']) };
    const reaching = update({ appReach: { installed: { notes: apart() }, next } });

    expect(describeUpdatesInFull([reaching])).toContain(
      '    Can now do more than v1.0.0, the version you approved:\n      Can now connect to: "evil.example"'
    );
    expect(describeUpdatesInFull([update()])).not.toContain('Can now do more than');
  });

  it('writes the file lists out in the full text the card links to', () => {
    expect(describeUpdatesInFull([update()])).toContain(
      'Files changed: ".dork/extensions/notes/server.ts"'
    );
  });
});
