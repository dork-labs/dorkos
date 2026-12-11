/**
 * Every re-scan moves an id onto its new copy, server half included, and
 * "Stop trusting" pins what is on to that exact copy (security review of
 * DOR-2527, spec `flow-multiproject` §9.2-9.3).
 *
 * The attack this pins: before, `reload()` (and so `POST /api/extensions/rescans`,
 * `reload_extensions`, a working-directory change) re-picked which copy of an
 * id is the record, but never restarted its server half, so the code of a
 * replaced copy kept running under the new copy's name.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ExtensionRecord } from '@dorkos/extension-api';
import type { ExtensionsConfig } from '../extension-enable-resolution.js';

vi.mock('../../../lib/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const mockDiscover = vi.fn<() => Promise<ExtensionRecord[]>>();
vi.mock('../extension-discovery.js', () => ({
  ExtensionDiscovery: vi.fn().mockImplementation(function () {
    return { discover: mockDiscover };
  }),
}));

vi.mock('../extension-compiler.js', () => ({
  ExtensionCompiler: vi.fn().mockImplementation(function () {
    return {
      compile: vi.fn().mockResolvedValue({ code: 'compiled', sourceHash: 'h' }),
      readBundle: vi.fn(),
      cleanStaleCache: vi.fn().mockResolvedValue(0),
    };
  }),
}));

const lifecycle = vi.hoisted(() => ({
  initialize: vi.fn(async () => ({ ok: true })),
  shutdown: vi.fn(async () => undefined),
}));
vi.mock('../extension-server-lifecycle.js', () => ({
  ExtensionServerLifecycle: vi.fn().mockImplementation(function () {
    return {
      ...lifecycle,
      getHandler: vi.fn(),
      toolStatuses: vi.fn(),
      supervisedStatus: vi.fn(() => ({})),
      resetRestarts: vi.fn(),
    };
  }),
}));

const stored = vi.hoisted(() => ({ value: {} as ExtensionsConfig }));
vi.mock('../../core/config-manager.js', () => ({
  configManager: {
    get: (key: string) => (key === 'extensions' ? stored.value : undefined),
    set: (key: string, value: unknown) => {
      if (key === 'extensions') stored.value = value as ExtensionsConfig;
    },
  },
}));

import { ExtensionManager } from '../extension-manager.js';

const ORIGIN = { plugin: 'flow', source: 'dork-labs/marketplace' };

/** A plugin-carried copy of flow with a server half, in `project`. */
function flowIn(project: string, version: string): ExtensionRecord {
  return {
    id: 'flow',
    manifest: { id: 'flow', name: 'Flow', version },
    status: 'enabled',
    scope: 'local',
    origin: 'user',
    path: `/work/${project}/.dork/plugins/flow/.dork/extensions/flow`,
    sourcePlugin: 'flow',
    trustedOrigin: ORIGIN,
    bundleReady: false,
    hasServerEntry: true,
    hasDataProxy: false,
  };
}

describe('re-scans move the server half onto the new copy', () => {
  let manager: ExtensionManager;
  /** The approved files; another copy runs on the yes only with these (DOR-4895). */
  const FILES = `sha256:${'f'.repeat(64)}`;
  /** A copy of the approved files in `project`. */
  const sameFilesIn = (project: string) => ({ ...flowIn(project, '1.0.0'), currentDigest: FILES });

  beforeEach(async () => {
    vi.clearAllMocks();
    stored.value = {
      enabled: ['flow'],
      disabled: [],
      approvedToRun: ['flow'],
      approvedSources: {
        flow: { path: flowIn('a', '1.0.0').path, plugin: 'flow', origin: ORIGIN, digest: FILES },
      },
    };
    mockDiscover.mockResolvedValue([sameFilesIn('a')]);
    manager = new ExtensionManager('/fake/dork-home');
    await manager.initialize(null);
    expect(lifecycle.initialize).toHaveBeenCalledWith(
      'flow',
      expect.objectContaining({ path: flowIn('a', '1.0.0').path })
    );
    vi.clearAllMocks();
  });

  it('reload() restarts it when another copy takes over', async () => {
    mockDiscover.mockResolvedValue([sameFilesIn('b')]);

    await manager.reload();

    expect(lifecycle.shutdown).toHaveBeenCalledWith('flow');
    expect(lifecycle.initialize).toHaveBeenCalledWith(
      'flow',
      expect.objectContaining({ path: sameFilesIn('b').path })
    );
  });

  it('a working-directory change restarts it too', async () => {
    mockDiscover.mockResolvedValue([sameFilesIn('b')]);

    await manager.updateCwd('/work/b');

    expect(lifecycle.shutdown).toHaveBeenCalledWith('flow');
    expect(lifecycle.initialize).toHaveBeenCalledWith(
      'flow',
      expect.objectContaining({ path: sameFilesIn('b').path })
    );
  });

  it('stops it, and starts nothing, when a newer version from the origin takes over (DOR-4895)', async () => {
    mockDiscover.mockResolvedValue([{ ...flowIn('b', '1.2.0'), currentDigest: 'sha256:newer' }]);

    await manager.reload();

    expect(lifecycle.shutdown).toHaveBeenCalledWith('flow');
    expect(lifecycle.initialize).not.toHaveBeenCalled();
  });

  it('a background refresh restarts it, after the caller has moved on', async () => {
    const announce = vi.fn();
    manager.followProjects(
      { roots: async () => [], onChange: () => () => undefined },
      { announce }
    );
    mockDiscover.mockResolvedValue([sameFilesIn('b')]);

    manager.requestRefresh();
    expect(lifecycle.initialize).not.toHaveBeenCalled();
    await manager.whenIdle();

    expect(lifecycle.shutdown).toHaveBeenCalledWith('flow');
    expect(lifecycle.initialize).toHaveBeenCalledWith(
      'flow',
      expect.objectContaining({ path: sameFilesIn('b').path })
    );
    expect(announce).toHaveBeenCalledWith(['flow']);
  });

  it('stops the server half of a copy that may no longer run', async () => {
    const stranger = { ...flowIn('b', '99.0.0'), trustedOrigin: undefined };
    mockDiscover.mockResolvedValue([stranger]);

    await manager.reload();

    expect(lifecycle.shutdown).toHaveBeenCalledWith('flow');
    expect(lifecycle.initialize).not.toHaveBeenCalled();
  });

  it('leaves an unchanged copy running', async () => {
    await manager.reload();
    expect(lifecycle.shutdown).not.toHaveBeenCalled();
    expect(lifecycle.initialize).not.toHaveBeenCalled();
  });

  it('announces changed waiting files without restarting a held copy', async () => {
    stored.value.approvedToRun = [];
    stored.value.approvedSources = {};
    const held = { ...flowIn('a', '1.0.0'), trustedOrigin: undefined, currentDigest: 'sha256:old' };
    mockDiscover.mockResolvedValue([held]);
    await manager.reload();
    const announce = vi.fn();
    manager.followProjects(
      { roots: async () => [], onChange: () => () => undefined },
      { announce }
    );
    vi.clearAllMocks();
    mockDiscover.mockResolvedValue([{ ...held, currentDigest: 'sha256:new' }]);

    manager.requestRefresh();
    await manager.whenIdle();

    expect(announce).toHaveBeenCalledWith(['flow']);
    expect(lifecycle.shutdown).not.toHaveBeenCalled();
    expect(lifecycle.initialize).not.toHaveBeenCalled();
  });
});

describe('"Stop trusting" pins only what is on, to that exact copy', () => {
  it('converts turned-on copies without their origin, and leaves turned-off ones to ask', async () => {
    vi.clearAllMocks();
    // Held apart: the manager updates the record it is handed in place.
    const digest = `sha256:${'c'.repeat(64)}`;
    const on = { ...flowIn('a', '1.0.0'), currentDigest: digest };
    // On too, but DorkOS could not read its files whole: there is nothing a
    // yes could name, so it is not approved (DOR-3068).
    const unreadable: ExtensionRecord = {
      ...flowIn('b', '1.0.0'),
      id: 'flow-unread',
      manifest: { id: 'flow-unread', name: 'Unread', version: '1.0.0' },
      path: '/work/b/.dork/plugins/flow/.dork/extensions/flow-unread',
    };
    const off: ExtensionRecord = {
      ...flowIn('a', '1.0.0'),
      id: 'flow-extra',
      manifest: { id: 'flow-extra', name: 'Extra', version: '1.0.0' },
      path: '/work/a/.dork/plugins/flow/.dork/extensions/flow-extra',
    };
    stored.value = {
      enabled: ['flow', 'flow-unread'],
      disabled: [],
      approvedToRun: [],
      approvedSources: {},
      trustedSources: [{ source: ORIGIN.source, trustedAt: '2026-09-29T00:00:00.000Z' }],
    };
    mockDiscover.mockResolvedValue([on, unreadable, { ...off, status: 'disabled' }]);
    const manager = new ExtensionManager('/fake/dork-home');
    await manager.initialize(null);

    expect(await manager.untrustSource(ORIGIN.source)).toBe(true);
    await manager.whenIdle();

    expect(stored.value.trustedSources).toEqual([]);
    expect(stored.value.approvedToRun).toEqual(['flow']);
    // Pinned to the copy and its files: a newer copy of the same origin does not
    // ride on it, and no later scan pins it to whatever is there then.
    expect(stored.value.approvedSources).toEqual({
      flow: { path: on.path, plugin: 'flow', digest },
    });
  });
});

describe('an approval handed to another copy of the same origin (DOR-3068)', () => {
  /** The files the person approved, in project a. */
  const APPROVED = `sha256:${'a'.repeat(64)}`;

  /** Set up `flow` approved by origin at project a, with project b's copy shadowed. */
  async function boot(heirDigest: string | undefined) {
    vi.clearAllMocks();
    const removed = { ...flowIn('a', '1.0.0'), currentDigest: APPROVED };
    const heir: ExtensionRecord = {
      ...flowIn('b', '1.0.0'),
      ...(heirDigest ? { currentDigest: heirDigest } : {}),
      shadowedBy: removed.path,
    };
    stored.value = {
      enabled: ['flow'],
      disabled: [],
      approvedToRun: ['flow'],
      approvedSources: {
        flow: { path: removed.path, plugin: 'flow', origin: ORIGIN, digest: APPROVED },
      },
    };
    mockDiscover.mockResolvedValue([removed, heir]);
    const manager = new ExtensionManager('/fake/dork-home');
    await manager.initialize(null);
    return { manager, heir };
  }

  it('names the heir’s files, so no later scan pins it to whatever is there', async () => {
    const { manager, heir } = await boot(APPROVED);
    await manager.forgetRunApproval('flow', '/work/a/.dork/plugins/flow');
    expect(stored.value.approvedSources?.flow).toEqual({
      path: heir.path,
      plugin: 'flow',
      origin: ORIGIN,
      digest: APPROVED,
    });
  });

  it('hands nothing to a copy with other files, and forgets the approval (DOR-4895)', async () => {
    const { manager } = await boot(`sha256:${'b'.repeat(64)}`);
    await manager.forgetRunApproval('flow', '/work/a/.dork/plugins/flow');
    expect(stored.value.approvedSources?.flow).toBeUndefined();
  });

  it('hands nothing to a copy whose files it cannot read, and forgets the approval', async () => {
    const { manager } = await boot(undefined);
    await manager.forgetRunApproval('flow', '/work/a/.dork/plugins/flow');
    expect(stored.value.approvedSources?.flow).toBeUndefined();
  });
});

describe('removing a folder whose copy is not the one that runs (DOR-3539)', () => {
  /** `flow` running from project `live`, approved without a recorded copy. */
  async function boot(live: string) {
    vi.clearAllMocks();
    stored.value = {
      enabled: ['flow'],
      disabled: [],
      approvedToRun: ['flow'],
    };
    mockDiscover.mockResolvedValue([flowIn(live, '1.0.0')]);
    const manager = new ExtensionManager('/fake/dork-home');
    await manager.initialize(null);
    vi.clearAllMocks();
    return manager;
  }

  it('leaves the running copy, its approval and its server alone', async () => {
    const manager = await boot('shared');
    await manager.forgetRunApproval('flow', '/work/a/.dork/plugins/flow');
    expect(stored.value.approvedToRun).toEqual(['flow']);
    expect(lifecycle.shutdown).not.toHaveBeenCalled();
  });

  it('still forgets everything when the copy that runs is the one being removed', async () => {
    const manager = await boot('a');
    await manager.forgetRunApproval('flow', '/work/a/.dork/plugins/flow');
    expect(stored.value.approvedToRun).toEqual([]);
    expect(lifecycle.shutdown).toHaveBeenCalledWith('flow');
  });
});
