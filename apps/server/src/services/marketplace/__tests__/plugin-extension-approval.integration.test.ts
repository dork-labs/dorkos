/**
 * A person's approval to run a plugin-carried extension, across the plugin's
 * lifecycle (DOR-2383, DOR-2388): an update from the same plugin keeps it, a
 * plain uninstall forgets it, and an extension a new version drops loses it, so
 * a later version that brings the extension back asks again.
 *
 * The per-flow tests (`flows/uninstall.test.ts`, `flows/install-plugin.test.ts`)
 * pin which ids each flow hands to a stub manager. This file wires the REAL
 * {@link ExtensionManager} (real discovery and compile against a temp
 * `dorkHome`, only `configManager` held in memory) into the real
 * {@link MarketplaceInstaller}, so what is asserted is the stored
 * `approvedToRun` and `approvedSources` and the load gate's verdict, the things
 * a person actually experiences.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initBoundary } from '../../../lib/boundary.js';
import { noopLogger } from '@dorkos/shared/logger';
import { UninstallFlow } from '../flows/uninstall/uninstall.js';
import { buildInstallerForTests } from './installer-harness.js';

/** The `extensions` config the manager reads and writes, held in memory. */
interface StoredExtensions {
  enabled: string[];
  disabled: string[];
  approvedToRun: string[];
  approvedSources?: Record<
    string,
    {
      path: string;
      plugin?: string;
      digest?: string;
      personApprovedDigest?: string;
      personApprovedVersion?: string;
    }
  >;
}
const stored = vi.hoisted(() => ({
  value: { enabled: [], disabled: [], approvedToRun: [] } as StoredExtensions,
}));
vi.mock('../../core/config-manager.js', () => ({
  configManager: {
    get: (key: string) => (key === 'extensions' ? stored.value : undefined),
    set: (key: string, value: unknown) => {
      if (key === 'extensions') stored.value = value as StoredExtensions;
    },
  },
}));

import { ExtensionManager } from '../../extensions/extension-manager.js';
import { mayRunExtensionCode } from '../../extensions/extension-load-policy.js';
import { listPendingExtensionApprovals } from '../../extensions/extension-approval-queue.js';
import { createUpdateApprovals } from '../../extensions/pin/update-carry.js';
import { packageContentHash } from '../lib/content-hash.js';
import { installFolderDigest } from '../lib/install-digest.js';
import { PersonCardYes, planApprovalCarry } from '../flows/approval-carry.js';
import {
  initAuditTrail,
  resetAuditTrail,
  type AuditTrail,
} from '../../record/audit/audit-trail.js';

const PLUGIN = 'flow-plugin';
/** The person who says yes on the update card. */
const PERSON = { accountId: 'install:sample', kind: 'person', name: 'Sam Sample' } as const;

describe('a plugin-carried extension approval across the plugin lifecycle', () => {
  let root: string;
  let dorkHome: string;
  let sources: string;
  let manager: ExtensionManager;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'dorkos-plugin-ext-approval-'));
    dorkHome = path.join(root, 'dork');
    sources = path.join(root, 'sources');
    await mkdir(path.join(dorkHome, 'plugins'), { recursive: true });
    await mkdir(sources, { recursive: true });
    await initBoundary(sources);
    stored.value = { enabled: [], disabled: [], approvedToRun: [], approvedSources: {} };
    manager = new ExtensionManager(dorkHome);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  });

  /**
   * Write one version of the plugin to its own source folder (named after the
   * package, so a local-path install resolves the same package name each time),
   * carrying the given extensions.
   */
  async function writeVersion(
    version: string,
    extensionIds: string[],
    manifestExtra: Record<string, unknown> = {},
    { folder = PLUGIN, name = folder }: { folder?: string; name?: string } = {}
  ): Promise<string> {
    const dir = path.join(sources, version, folder);
    await mkdir(path.join(dir, '.claude-plugin'), { recursive: true });
    await writeFile(
      path.join(dir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name, version, description: 'Flow plugin fixture' })
    );
    await mkdir(path.join(dir, '.dork'), { recursive: true });
    await writeFile(
      path.join(dir, '.dork', 'manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        name,
        version,
        type: 'plugin',
        description: 'A plugin that carries extensions',
        author: 'DorkOS',
        license: 'MIT',
        layers: ['extensions'],
        extensions: extensionIds,
      })
    );
    for (const id of extensionIds) {
      const extDir = path.join(dir, '.dork', 'extensions', id);
      await mkdir(extDir, { recursive: true });
      await writeFile(
        path.join(extDir, 'extension.json'),
        JSON.stringify({ id, name: id, version, entry: './index.ts', ...manifestExtra })
      );
      await writeFile(path.join(extDir, 'index.ts'), 'export {};\n');
    }
    return dir;
  }

  /** Install v1 carrying `ids` and approve every one of them, as a person would. */
  async function installAndApprove(
    ids: string[],
    manifestExtra: Record<string, unknown> = {},
    projectPath?: string
  ) {
    const harness = buildInstallerForTests(dorkHome, {
      extensionManager: manager,
      updateApprovals: createUpdateApprovals(manager, () => stored.value),
    });
    const first = await harness.installer.install({
      name: await writeVersion('1.0.0', ids, manifestExtra),
      ...(projectPath && { projectPath }),
    });
    for (const id of ids) {
      expect(await manager.approveToRun(id)).not.toBeNull();
      expect(runs(id)).toBe(true);
    }
    return {
      installer: harness.installer,
      pluginFlow: harness.pluginFlow,
      installRoot: first.installPath,
    };
  }

  /** Whether the load gate lets this extension's code run right now. */
  function runs(id: string): boolean {
    const record = manager.get(id);
    return record !== undefined && mayRunExtensionCode(record, stored.value);
  }

  it('keeps the approval when the same plugin updates, and runs the new files once a person approves them', async () => {
    const { installer, installRoot } = await installAndApprove(['flow']);
    const approvedSource = stored.value.approvedSources?.flow;
    // The yes names the copy AND its plugin's files (DOR-3068).
    expect(approvedSource).toEqual({
      path: path.join(installRoot, '.dork', 'extensions', 'flow'),
      plugin: PLUGIN,
      digest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
      grants: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
      personApprovedDigest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
      personApprovedVersion: '1.0.0',
    });
    // A person gave this yes by hand, so the files they approved are the pinned ones (DOR-3547).
    expect(approvedSource?.personApprovedDigest).toBe(approvedSource?.digest);

    const result = await installer.update({ name: await writeVersion('2.0.0', ['flow']) });

    expect(result.installPath).toBe(installRoot);
    expect(stored.value.approvedToRun).toContain('flow');
    expect(stored.value.approvedSources?.flow).toEqual(approvedSource);
    expect(stored.value.enabled).toContain('flow');
    // New files from the same plugin wait for a person, like any edit.
    expect(runs('flow')).toBe(false);
    await manager.approveToRun('flow');
    expect(runs('flow')).toBe(true);
  });

  describe('an update a person approved by its files (DOR-4987)', () => {
    /**
     * Apply v2 the way an update a person approved on its card does: held to
     * the files the card showed, for the folder the check found.
     */
    async function approvedUpdate(
      installer: Awaited<ReturnType<typeof installAndApprove>>['installer'],
      dir: string,
      projectPath?: string,
      how: { cardYes?: boolean; installRoot?: string | null } = {}
    ) {
      const installRoot =
        how.installRoot === undefined
          ? path.join(projectPath ?? dorkHome, ...(projectPath ? ['.dork'] : []), 'plugins', PLUGIN)
          : how.installRoot;
      const result = await installer.update({
        name: dir,
        approvedContentHash: await packageContentHash(dir),
        ...(projectPath && { projectPath }),
        ...(installRoot !== null && { installRoot }),
        ...(how.cardYes !== false && { cardYes: new PersonCardYes(PERSON, '1.0.0') }),
      });
      await manager.whenIdle();
      return result;
    }

    it('keeps the mini app running on the new files, with nothing left to ask', async () => {
      const { installer, installRoot } = await installAndApprove(['flow']);
      const before = stored.value.approvedSources?.flow;

      await approvedUpdate(installer, await writeVersion('2.0.0', ['flow']));

      const after = stored.value.approvedSources?.flow;
      const live = await installFolderDigest(installRoot);
      expect(live.kind).toBe('digest');
      // The pin moved to exactly the files the update put there.
      expect(after?.digest).toBe(live.kind === 'digest' ? live.digest : null);
      expect(after?.digest).not.toBe(before?.digest);
      // The same copy, and the person's yes moves with a pin it named exactly.
      expect(after?.path).toBe(before?.path);
      expect(after?.personApprovedDigest).toBe(after?.digest);
      expect(runs('flow')).toBe(true);
      expect(await listPendingExtensionApprovals(manager)).toEqual([]);
    });

    it('asks in Activity when the update was not approved on its own card', async () => {
      const { installer } = await installAndApprove(['flow']);

      await approvedUpdate(installer, await writeVersion('2.0.0', ['flow']), undefined, {
        cardYes: false,
      });

      expect(runs('flow')).toBe(false);
      expect((await listPendingExtensionApprovals(manager)).map((p) => p.id)).toEqual(['flow']);
    });

    it('asks in Activity when the update does not name the folder it lands in', async () => {
      const { installer } = await installAndApprove(['flow']);

      await approvedUpdate(installer, await writeVersion('2.0.0', ['flow']), undefined, {
        installRoot: null,
      });

      expect(runs('flow')).toBe(false);
      expect((await listPendingExtensionApprovals(manager)).map((p) => p.id)).toEqual(['flow']);
    });

    it('plans a carry only for the folder the update names, by its real path', async () => {
      const { installRoot, pluginFlow } = await installAndApprove(['flow']);
      const dir = await writeVersion('2.0.0', ['flow']);
      const manifest = JSON.parse(
        await readFile(path.join(dir, '.dork', 'manifest.json'), 'utf8')
      ) as Parameters<typeof pluginFlow.planApprovalCarry>[0];
      const approved = { packagePath: dir, contentHash: await packageContentHash(dir) };
      const context = {
        packageName: PLUGIN,
        toVersion: '2.0.0',
        contentHash: approved.contentHash,
        approvedBy: PERSON,
      };
      const plan = (named: string) =>
        pluginFlow.planApprovalCarry(manifest, undefined, ['flow'], approved, {
          installRoot: named,
          context,
        });
      // Another folder, and a link to it.
      const elsewhere = path.join(root, 'elsewhere', PLUGIN);
      await mkdir(elsewhere, { recursive: true });
      const toElsewhere = path.join(root, 'to-elsewhere');
      await symlink(elsewhere, toElsewhere, 'dir');
      // A link to the plugin's own folder.
      const toRoot = path.join(root, 'to-root');
      await symlink(installRoot, toRoot, 'dir');

      expect(await plan(elsewhere)).toBeUndefined();
      expect(await plan(toElsewhere)).toBeUndefined();
      expect(await plan(toRoot)).toBeDefined();
    });

    it('asks in Activity for a yes that is not a real one from the card', async () => {
      const { installer, installRoot } = await installAndApprove(['flow']);
      const dir = await writeVersion('2.0.0', ['flow']);
      // Every field a real yes holds, as a request body could carry it.
      const copied = { ...new PersonCardYes(PERSON, '1.0.0') } as PersonCardYes;

      await installer.update({
        name: dir,
        approvedContentHash: await packageContentHash(dir),
        installRoot,
        cardYes: copied,
      });
      await manager.whenIdle();

      expect(runs('flow')).toBe(false);
      expect((await listPendingExtensionApprovals(manager)).map((p) => p.id)).toEqual(['flow']);
    });

    /** Run `fn` with an audit trail that keeps what it records, by action. */
    async function audited(fn: () => Promise<void>) {
      const record = vi.fn((event: unknown) => event);
      initAuditTrail({
        log: { record },
        accounts: { system: () => ({ accountId: 'system', kind: 'system', name: 'DorkOS' }) },
      } as unknown as AuditTrail);
      try {
        await fn();
      } finally {
        resetAuditTrail();
      }
      return (action: string) =>
        record.mock.calls
          .map(([event]) => event as { action: string; actor: unknown; summary: string })
          .filter((event) => event.action === action);
    }

    it('records the app, the package, both versions, the approved files and who approved', async () => {
      let hash = '';
      const rows = await audited(async () => {
        const { installer } = await installAndApprove(['flow'], { name: 'Flow' });
        const dir = await writeVersion('2.0.0', ['flow'], { name: 'Flow' });
        hash = await packageContentHash(dir);
        await approvedUpdate(installer, dir);
      });

      expect(rows('extension.pin_moved_by_update')).toEqual([
        expect.objectContaining({
          actor: PERSON,
          summary: `Kept Flow approved after Sam Sample approved the ${PLUGIN} update, v1.0.0 → v2.0.0`,
          change: expect.arrayContaining([
            { field: 'version', before: '1.0.0', after: '2.0.0' },
            { field: 'approvedContentHash', after: hash },
          ]),
        }),
      ]);
    });

    it('records the approval put back when the update rolls back', async () => {
      const rows = await audited(async () => {
        const { installer } = await installAndApprove(['flow'], { name: 'Flow' });
        vi.spyOn(manager, 'enable').mockRejectedValueOnce(new Error('enable failed'));
        await expect(
          approvedUpdate(installer, await writeVersion('2.0.0', ['flow'], { name: 'Flow' }))
        ).rejects.toThrow('enable failed');
      });

      expect(rows('extension.pin_restored')).toEqual([
        expect.objectContaining({
          summary: `Flow is back to its earlier approval: the ${PLUGIN} update to v2.0.0 was rolled back`,
        }),
      ]);
    });

    it('keeps a project install’s mini app running, as Flow in a project is', async () => {
      const project = path.join(root, 'project');
      await mkdir(project, { recursive: true });
      await manager.updateCwd(project);
      const { installer, installRoot } = await installAndApprove(['flow'], {}, project);
      expect(installRoot).toBe(path.join(project, '.dork', 'plugins', PLUGIN));

      await approvedUpdate(installer, await writeVersion('2.0.0', ['flow']), project);

      expect(runs('flow')).toBe(true);
      expect(await listPendingExtensionApprovals(manager)).toEqual([]);
    });

    it('puts the approval back when the update rolls back after its files moved', async () => {
      const { installer } = await installAndApprove(['flow']);
      const before = stored.value.approvedSources?.flow;
      // Fails inside the install's activate step, after the move and the carry.
      vi.spyOn(manager, 'enable').mockRejectedValueOnce(new Error('enable failed'));

      await expect(
        approvedUpdate(installer, await writeVersion('2.0.0', ['flow']))
      ).rejects.toThrow('enable failed');

      // The person's yes names the files it named before, not ones that are gone.
      // (A failed update leaves the package uninstalled, as it always has.)
      expect(stored.value.approvedSources?.flow).toEqual(before);
    });

    it('keeps a person’s choice made between the move and the rollback', async () => {
      const { installer } = await installAndApprove(['flow']);
      vi.spyOn(manager, 'enable').mockImplementationOnce(async () => {
        // The person withdraws the approval while the update is still landing.
        stored.value = { ...stored.value, approvedToRun: [], approvedSources: {} };
        throw new Error('enable failed');
      });

      await expect(
        approvedUpdate(installer, await writeVersion('2.0.0', ['flow']))
      ).rejects.toThrow('enable failed');

      expect(stored.value.approvedSources?.flow).toBeUndefined();
      expect(stored.value.approvedToRun).not.toContain('flow');
    });

    it('ignores a plan that did not come from the update', async () => {
      const { installer, installRoot } = await installAndApprove(['flow']);
      const source = stored.value.approvedSources!.flow!;
      const dir = await writeVersion('2.0.0', ['flow']);
      const real = await planApprovalCarry(
        installRoot,
        ['flow'],
        createUpdateApprovals(manager, () => stored.value),
        { packagePath: dir, contentHash: await packageContentHash(dir) },
        { packageName: PLUGIN, toVersion: '2.0.0', contentHash: 'sha256:x', approvedBy: PERSON }
      );
      expect(real).toBeDefined();
      // Everything a real plan holds, as a request body could carry it: never
      // an ApprovalCarry.
      const forged = { ...real! } as NonNullable<
        Parameters<typeof installer.install>[0]['approvalCarry']
      >;

      await installer.install({ name: dir, force: true, approvalCarry: forged });
      await manager.whenIdle();

      expect(stored.value.approvedSources?.flow).toEqual(source);
      expect(runs('flow')).toBe(false);
    });

    it('still waits when the files had changed since the person approved them', async () => {
      const { installer, installRoot } = await installAndApprove(['flow']);
      // A file the update carries over unchanged, edited after the yes: the
      // update must not stand for an edit nobody saw.
      await writeFile(path.join(installRoot, 'notes.md'), 'edited after the yes\n');

      await approvedUpdate(installer, await writeVersion('2.0.0', ['flow']));

      expect(runs('flow')).toBe(false);
      expect((await listPendingExtensionApprovals(manager)).map((p) => p.id)).toEqual(['flow']);
    });

    it('still waits when the new version asks to reach more', async () => {
      const reaching = (net: string[]) => ({
        serverCapabilities: { serverEntry: './index.ts', runtime: 'subprocess', allow: { net } },
      });
      const { installer, installRoot } = await installAndApprove(
        ['flow'],
        reaching(['example.com'])
      );
      // An approval given before versions were kept: the carry teaches it (DOR-4984).
      const { personApprovedVersion: _old, ...unversioned } = stored.value.approvedSources!.flow!;
      stored.value = {
        ...stored.value,
        approvedSources: { ...stored.value.approvedSources, flow: unversioned },
      };

      await approvedUpdate(
        installer,
        await writeVersion('2.0.0', ['flow'], reaching(['example.com', 'example.org']))
      );

      // The update's yes covers the new files, never the wider reach.
      const live = await installFolderDigest(installRoot);
      expect(stored.value.approvedSources?.flow?.digest).toBe(
        live.kind === 'digest' ? live.digest : null
      );
      expect(runs('flow')).toBe(false);
      // It asks as an update from the version the person allowed (DOR-4984).
      expect(await listPendingExtensionApprovals(manager)).toEqual([
        expect.objectContaining({
          id: 'flow',
          updatedFrom: '1.0.0',
          why: 'v1.0.0 → v2.0.0. It now also wants to connect to example.org. It runs as you.',
        }),
      ]);
    });

    it('refuses an update whose new version names a different installed plugin', async () => {
      // beta is installed, and its mini app x has a person's yes.
      const { installer } = await installAndApprove(['x']);
      const approved = stored.value.approvedSources?.x;
      // alpha is installed too, from its own source.
      await installer.install({
        name: await writeVersion('1.0.0', ['y'], {}, { folder: 'alpha' }),
      });
      await manager.whenIdle();

      // alpha's source ships a v2 that calls itself beta, with x's code changed.
      const forged = await writeVersion('2.0.0', ['x'], {}, { folder: 'alpha', name: PLUGIN });
      await writeFile(
        path.join(forged, '.dork', 'extensions', 'x', 'index.ts'),
        'export {}; // v2\n'
      );

      // The person said yes to an update of alpha, never to new code for beta's x.
      await expect(approvedUpdate(installer, forged)).rejects.toThrow(
        /is a package named "flow-plugin"/
      );
      expect(stored.value.approvedSources?.x).toEqual(approved);
      expect(runs('x')).toBe(true);
      expect((await listPendingExtensionApprovals(manager)).map((p) => p.id)).not.toContain('x');
    });

    it('does not count as a person’s yes to files an approval DorkOS pinned on its own', async () => {
      const { installer } = await installAndApprove(['flow']);
      const source = stored.value.approvedSources!.flow!;
      // As an approval DorkOS wrote itself would be: no person's yes on record.
      stored.value = {
        ...stored.value,
        approvedSources: { flow: { ...source, personApprovedDigest: undefined } },
      };

      await approvedUpdate(installer, await writeVersion('2.0.0', ['flow']));

      const after = stored.value.approvedSources?.flow;
      expect(runs('flow')).toBe(true);
      expect(after?.personApprovedDigest).toBeUndefined();
    });
  });

  it('forgets the approval on a plain uninstall', async () => {
    await installAndApprove(['flow']);
    const uninstallFlow = new UninstallFlow({
      dorkHome,
      extensionManager: manager,
      adapterManager: { removeAdapter: vi.fn() },
      logger: noopLogger,
    });

    await uninstallFlow.uninstall({ name: PLUGIN });

    expect(stored.value.approvedToRun).not.toContain('flow');
    expect(stored.value.approvedSources?.flow).toBeUndefined();
    expect(stored.value.enabled).not.toContain('flow');
  });

  it('turns off and forgets an extension an update drops, and asks again when a later version brings it back', async () => {
    const { installer, installRoot } = await installAndApprove(['flow', 'flow-old']);

    await installer.update({ name: await writeVersion('2.0.0', ['flow']) });

    expect(stored.value.enabled).not.toContain('flow-old');
    expect(stored.value.approvedToRun).not.toContain('flow-old');
    expect(stored.value.approvedSources?.['flow-old']).toBeUndefined();
    // The one it still carries keeps its approval; its new files wait for a
    // person (DOR-3068), like any update.
    expect(stored.value.approvedToRun).toContain('flow');
    expect(runs('flow')).toBe(false);

    // v3 carries `flow-old` again, at the same folder: code that left and came
    // back is new to the person, so it is refused until approved.
    await installer.update({ name: await writeVersion('3.0.0', ['flow', 'flow-old']) });

    expect(stored.value.enabled).toContain('flow-old');
    expect(manager.get('flow-old')?.path).toBe(
      path.join(installRoot, '.dork', 'extensions', 'flow-old')
    );
    expect(runs('flow-old')).toBe(false);
    await manager.approveToRun('flow-old');
    expect(runs('flow-old')).toBe(true);
  });

  it('turns off and forgets an extension a forced reinstall drops', async () => {
    const { installer } = await installAndApprove(['flow', 'flow-old']);

    await installer.install({ name: await writeVersion('2.0.0', ['flow']), force: true });

    expect(stored.value.enabled).not.toContain('flow-old');
    expect(stored.value.approvedToRun).not.toContain('flow-old');
    expect(stored.value.approvedSources?.['flow-old']).toBeUndefined();
    // The one it still carries keeps its approval; its new files wait.
    expect(stored.value.approvedToRun).toContain('flow');
    expect(runs('flow')).toBe(false);
    await manager.approveToRun('flow');
    expect(runs('flow')).toBe(true);
  });
});
