/**
 * DOR-2393: the update confirm names the npm libraries the new version
 * downloads, marked New or Changed against the installed copy, and a new
 * library counts as "adds something". The installed list is trusted only when
 * the install's files still match their record.
 *
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type {
  DisclosedEffects,
  InstallIntegrity,
  InstallationUpdateCheck,
  InstalledPackage,
  PreviewNpmDependency,
} from '@dorkos/shared/marketplace-schemas';
import { ConfirmUpdatesDialog, summarizeUpdateDisclosures } from '../ui/ConfirmUpdatesDialog';
import { addsNewLibrary, rowUpdateNeedsConfirm } from '../lib/update-libraries';
import type { StaleInstallation } from '../lib/installed-updates';

const NOTHING: DisclosedEffects = {
  hooks: [],
  schedules: [],
  mcpServers: [],
  lspServers: [],
  monitors: [],
  executables: [],
  skillTools: [],
  skillCommands: [],
};

const PATH = '/h/plugins/alpha';
const CLEAN = new Map<string, InstallIntegrity>([[PATH, { status: 'clean', customized: [] }]]);

function stale(
  next: PreviewNpmDependency[],
  installed: PreviewNpmDependency[] | undefined
): StaleInstallation {
  const installation = {
    name: 'alpha',
    version: '1.0.0',
    type: 'plugin',
    scope: 'global',
    installPath: PATH,
  } as InstalledPackage;
  const check = {
    packageName: 'alpha',
    installedVersion: '1.0.0',
    latestVersion: '2.0.0',
    hasUpdate: true,
    marketplace: 'm',
    status: 'update-available',
    installPath: PATH,
    type: 'plugin',
    scope: 'global',
    disclosed: NOTHING,
    installedDisclosed: NOTHING,
    extensions: [],
    contentHash: 'sha256:x',
    npmDependencies: next,
    npmResolutionChanged: false,
    ...(installed && { installedNpmDependencies: installed }),
  } as InstallationUpdateCheck;
  return { installation, check };
}

const ZOD_OLD = { name: 'zod', range: '^4.0.0' };
const ZOD_NEW = { name: 'zod', range: '^4.1.0' };
const LEFT_PAD = { name: 'left-pad', range: '1.3.0' };

describe('addsNewLibrary', () => {
  it('is true for a library whose name the installed copy does not declare', () => {
    expect(addsNewLibrary(stale([ZOD_OLD, LEFT_PAD], [ZOD_OLD]).check, CLEAN.get(PATH))).toBe(true);
  });

  it('is false for a range change alone', () => {
    expect(addsNewLibrary(stale([ZOD_NEW], [ZOD_OLD]).check, CLEAN.get(PATH))).toBe(false);
  });

  it('counts every library as new when the installed copy is not proven clean', () => {
    const check = stale([ZOD_NEW], [ZOD_NEW]).check;
    expect(addsNewLibrary(check, undefined)).toBe(true);
    expect(
      addsNewLibrary(check, {
        status: 'modified',
        changed: ['package.json'],
        missing: [],
        added: [],
        customized: [],
      })
    ).toBe(true);
    expect(addsNewLibrary(check, { status: 'clean', customized: ['package.json'] })).toBe(true);
    expect(
      addsNewLibrary(check, {
        status: 'clean',
        customized: [],
        unproven: { files: ['package.json'], running: [] } as never,
      })
    ).toBe(true);
    expect(addsNewLibrary(check, { status: 'clean', customized: [], truncated: true })).toBe(true);
  });

  it('is true when a version range moves to a git or tarball spec (review M2)', () => {
    const git = { name: 'zod', range: 'git+https://example.com/zod.git' };
    expect(addsNewLibrary(stale([git], [ZOD_OLD]).check, CLEAN.get(PATH))).toBe(true);
  });

  it('is false when the new version downloads no library', () => {
    expect(addsNewLibrary(stale([], undefined).check, undefined)).toBe(false);
  });
});

describe("a row's Update confirms first when the new version adds a library", () => {
  it('confirms for a new library name, even when the new version runs nothing', () => {
    expect(
      rowUpdateNeedsConfirm(stale([ZOD_OLD, LEFT_PAD], [ZOD_OLD]).check, CLEAN.get(PATH))
    ).toBe(true);
  });

  it('confirms when an older server did not say which libraries the new version downloads', () => {
    const older = { ...stale([], undefined).check, npmDependencies: undefined };
    expect(rowUpdateNeedsConfirm(older, CLEAN.get(PATH))).toBe(true);
  });

  it('updates straight away for a range change alone when nothing else runs', () => {
    expect(rowUpdateNeedsConfirm(stale([ZOD_NEW], [ZOD_OLD]).check, CLEAN.get(PATH))).toBe(false);
  });

  it('confirms when the new version changes which library versions npm fetches', () => {
    const pinned = { ...stale([ZOD_OLD], [ZOD_OLD]).check, npmResolutionChanged: true };
    expect(rowUpdateNeedsConfirm(pinned, CLEAN.get(PATH))).toBe(true);
  });

  it('confirms when an older server did not say whether npm fetches other versions', () => {
    const older = { ...stale([ZOD_OLD], [ZOD_OLD]).check, npmResolutionChanged: undefined };
    expect(rowUpdateNeedsConfirm(older, CLEAN.get(PATH))).toBe(true);
    // A new version with no libraries has nothing for npm to fetch.
    const none = { ...stale([], undefined).check, npmResolutionChanged: undefined };
    expect(rowUpdateNeedsConfirm(none, CLEAN.get(PATH))).toBe(false);
  });

  it('still confirms for anything the new version runs, or details that were not included', () => {
    const hooked = stale([], undefined).check;
    hooked.disclosed = {
      ...NOTHING,
      hooks: [{ event: 'Stop', matcher: null, command: 'echo', source: null }],
    };
    expect(rowUpdateNeedsConfirm(hooked, CLEAN.get(PATH))).toBe(true);
    const older = { ...stale([], undefined).check, extensions: undefined };
    expect(rowUpdateNeedsConfirm(older, CLEAN.get(PATH))).toBe(true);
  });
});

describe('ConfirmUpdatesDialog: npm libraries', () => {
  it('lists a new library as New and a moved range as Changed with the installed range', () => {
    render(
      <ConfirmUpdatesDialog
        stale={[stale([ZOD_NEW, LEFT_PAD], [ZOD_OLD])]}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
        integrityByPath={CLEAN}
      />
    );

    const list = screen.getByRole('list', { name: 'npm libraries the new version downloads' });
    // Each row is a list item of its own; only the outer items are rows here.
    const items = within(list)
      .getAllByRole('listitem')
      .filter((item) => item.parentElement === list);
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('left-pad');
    expect(items[0]).toHaveTextContent('New');
    expect(items[1]).toHaveTextContent('zod');
    expect(items[1]).toHaveTextContent('^4.1.0');
    // Name and range are set apart, so a crafted name can't pass for a range.
    expect(within(items[1]!).getByText('zod').tagName).toBe('CODE');
    expect(within(items[1]!).getByText('^4.1.0').tagName).toBe('CODE');
    expect(items[1]).toHaveTextContent('Changed');
    expect(items[1]).toHaveTextContent('Currently: ^4.0.0');
    // The intro names the package and the version it updates to.
    expect(
      screen.getByText('Alpha v2.0.0 downloads these 2 npm libraries and what they depend on:')
    ).toBeInTheDocument();
  });

  it('shows a library name with its hidden characters revealed and its length capped', () => {
    const forged = { name: `evil‮${'x'.repeat(400)}`, range: '1' };
    render(
      <ConfirmUpdatesDialog
        stale={[stale([forged], [])]}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
        integrityByPath={CLEAN}
      />
    );

    const list = screen.getByRole('list', { name: 'npm libraries the new version downloads' });
    const text = list.textContent ?? '';
    // A chip naming the code point, never a typed-out `<U+202E>` (DOR-5075).
    const chip = list.querySelector('[data-slot="hidden-character"]');
    expect(chip).toHaveTextContent('U+202E');
    expect(text).not.toContain('<U+202E>');
    expect(text).toContain('…');
    expect(text).not.toContain('x'.repeat(300));
  });

  it('says when the new version changes which library versions npm fetches', () => {
    const item = stale([ZOD_OLD], [ZOD_OLD]);
    const { rerender } = render(
      <ConfirmUpdatesDialog
        stale={[item]}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
        integrityByPath={CLEAN}
      />
    );
    const LINE = 'The new version also changes which exact library versions npm fetches.';
    expect(screen.queryByText(LINE)).not.toBeInTheDocument();

    rerender(
      <ConfirmUpdatesDialog
        stale={[{ ...item, check: { ...item.check, npmResolutionChanged: true } }]}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
        integrityByPath={CLEAN}
      />
    );
    expect(screen.getByText(LINE)).toBeInTheDocument();
  });

  it('says a new library adds something', () => {
    expect(summarizeUpdateDisclosures([stale([ZOD_OLD, LEFT_PAD], [ZOD_OLD])], CLEAN)).toBe(
      'The new version runs nothing on its own · it adds or changes something'
    );
    expect(summarizeUpdateDisclosures([stale([ZOD_OLD], [ZOD_OLD])], CLEAN)).toBe(
      'The new version runs nothing on its own'
    );
    const pinned = stale([ZOD_OLD], [ZOD_OLD]);
    pinned.check.npmResolutionChanged = true;
    expect(summarizeUpdateDisclosures([pinned], CLEAN)).toBe(
      'The new version runs nothing on its own · it adds or changes something'
    );
  });

  it('gives the old state on a flip, and counts unchanged libraries in the fold', () => {
    render(
      <ConfirmUpdatesDialog
        stale={[
          stale(
            [{ name: 'fsevents', range: '^2.3.0', optional: true }, ZOD_OLD],
            [{ name: 'fsevents', range: '^2.3.0' }, ZOD_OLD]
          ),
        ]}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
        integrityByPath={CLEAN}
      />
    );

    const list = screen.getByRole('list', { name: 'npm libraries the new version downloads' });
    expect(list).toHaveTextContent('Currently: ^2.3.0, required');
    expect(within(list).getByText('1 unchanged library')).toBeInTheDocument();
  });
});
