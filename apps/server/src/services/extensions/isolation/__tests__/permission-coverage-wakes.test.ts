/**
 * Waking chats as a grant (spec `one-wake-and-watchers` §7.3, P33): an approved
 * copy that adds `allow.wakes` or marks a tool `registersWatches` stops and
 * waits for a person, with a saved set and with an approval from before the
 * saved set existed, and the ratchet that pins an old approval never records
 * them on its own. After a yes, the saved set holds both.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ExtensionManifest, ExtensionRecord } from '@dorkos/extension-api';
import { ApprovedPermissionSetSchema } from '@dorkos/shared/config-schema';
import { configManager, initConfigManager } from '../../../core/config-manager.js';
import { addedSince, declaredSet, type ApprovedPermissionSet } from '../permission-coverage.js';
import { isWithinApprovedPermissions } from '../../extension-load-policy.js';
import { ratchetFullAccessApprovals } from '../../pin/extension-approval-upkeep.js';
import { withRunApproval } from '../../pin/extension-approval-write.js';

const PATH = '/home/.dork/extensions/pr-pal';
const DIGEST = `sha256:${'e'.repeat(64)}`;

/** A watch tool, `act`, with a field for its card. */
const WATCH_TOOL = {
  name: 'watch_thing',
  title: 'Watch a thing',
  description: 'Wakes this chat when the thing changes.',
  tier: 'act',
  inputSchema: { type: 'object', properties: { thing: { type: 'string' } } },
  approvalDisplayFields: ['thing'],
  timeoutSeconds: 60,
};

/** A copy that runs separately, with these `allow` lists and tools. */
function record(allow: object, tools: object[] = []): ExtensionRecord {
  return {
    id: 'pr-pal',
    manifest: {
      id: 'pr-pal',
      name: 'PR Pal',
      version: '1.0.0',
      serverCapabilities: { serverEntry: './server.ts', runtime: 'subprocess', allow },
      tools,
    } as unknown as ExtensionManifest,
    status: 'enabled',
    scope: 'global',
    origin: 'user',
    path: PATH,
    bundleReady: false,
    hasServerEntry: true,
    hasDataProxy: false,
    currentDigest: DIGEST,
  };
}

const PLAIN: ApprovedPermissionSet = {
  runtime: 'subprocess',
  net: [],
  run: [],
  agents: false,
  slots: [],
};

/** The approval fields of `config.extensions`, for this copy, with this saved set. */
function approvals(saved: ApprovedPermissionSet | undefined) {
  return {
    approvedToRun: ['pr-pal'],
    approvedSources: { 'pr-pal': { path: PATH, digest: DIGEST } },
    ...(saved ? { approvedPermissions: { 'pr-pal': saved } } : {}),
  };
}

describe('declaredSet and wakes', () => {
  // Purpose: a set that declares neither is exactly the set it was, so no stored yes moves.
  it('adds nothing for a copy that declares neither', () => {
    expect(declaredSet(record({ net: [] }).manifest)).toEqual(PLAIN);
  });

  // Purpose: both grants are recorded, the tools sorted, so a yes saves what the card showed.
  it('records allow.wakes and the watch tools', () => {
    const set = declaredSet(
      record({ wakes: true }, [
        { ...WATCH_TOOL, name: 'watch_zeta' },
        { ...WATCH_TOOL, name: 'watch_alpha' },
        { ...WATCH_TOOL, name: 'plain_tool', registersWatches: false },
      ]).manifest
    );
    expect(set.wakes).toBe(true);
    expect(set.watchTools).toBeUndefined();
    const marked = declaredSet(
      record({ wakes: true }, [
        { ...WATCH_TOOL, name: 'watch_zeta', registersWatches: true },
        { ...WATCH_TOOL, name: 'watch_alpha', registersWatches: true },
      ]).manifest
    );
    expect(marked.watchTools).toEqual(['watch_alpha', 'watch_zeta']);
  });
});

describe('P33: an approved copy that adds a wake grant waits for a person', () => {
  // Purpose: with a saved set, adding allow.wakes is a widening.
  it('stops a copy that adds allow.wakes', () => {
    const copy = record({ wakes: true });
    expect(isWithinApprovedPermissions(copy, approvals(PLAIN))).toBe(false);
    expect(addedSince(declaredSet(copy.manifest), PLAIN)?.wakes).toBe(true);
  });

  // Purpose: a newly marked watch tool is a widening on its own.
  it('stops a copy that marks a tool registersWatches', () => {
    const copy = record({ wakes: true }, [{ ...WATCH_TOOL, registersWatches: true }]);
    const saved = { ...PLAIN, wakes: true };
    expect(isWithinApprovedPermissions(copy, approvals(saved))).toBe(false);
    expect(addedSince(declaredSet(copy.manifest), saved)?.watchTools).toEqual(['watch_thing']);
  });

  // Purpose: an approval from before the saved set covers any reach, but not wakes.
  it('stops a copy whose approval predates the saved set', () => {
    expect(isWithinApprovedPermissions(record({ net: [] }), approvals(undefined))).toBe(true);
    expect(isWithinApprovedPermissions(record({ wakes: true }), approvals(undefined))).toBe(false);
  });

  // Purpose: an in-process saved set (full access) does not cover them either.
  it('stops a copy whose saved set is in-process', () => {
    const inProcess: ApprovedPermissionSet = {
      runtime: 'in-process',
      net: [],
      run: [],
      agents: false,
    };
    expect(isWithinApprovedPermissions(record({ wakes: true }), approvals(inProcess))).toBe(false);
  });

  // Purpose: after the yes the saved set has both, survives the config schema, and covers the copy.
  it('saves wakes and watchTools with the yes', () => {
    const copy = record({ wakes: true }, [{ ...WATCH_TOOL, registersWatches: true }]);
    const next = withRunApproval(
      { approvedToRun: [] } as never,
      'pr-pal',
      { path: PATH, digest: DIGEST },
      declaredSet(copy.manifest)
    );
    const saved = ApprovedPermissionSetSchema.parse(next.approvedPermissions?.['pr-pal']);
    expect(saved).toMatchObject({ wakes: true, watchTools: ['watch_thing'] });
    expect(isWithinApprovedPermissions(copy, approvals(saved))).toBe(true);
  });
});

describe('the ratchet never records a wake grant', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dork-wake-ratchet-'));
    initConfigManager(dir);
    configManager.set('extensions', {
      ...configManager.get('extensions'),
      ...approvals(undefined),
    });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Purpose: pinning an old full-access yes to what is declared must not launder allow.wakes.
  it('pins the reach, leaves wakes out, and the copy still waits', () => {
    const copy = record({ net: ['api.example.com'], wakes: true }, [
      { ...WATCH_TOOL, registersWatches: true },
    ]);
    ratchetFullAccessApprovals([copy]);
    const extensions = configManager.get('extensions');
    const saved = extensions.approvedPermissions?.['pr-pal'];
    expect(saved).toMatchObject({ runtime: 'subprocess', net: ['api.example.com'] });
    expect(saved).not.toHaveProperty('wakes');
    expect(saved).not.toHaveProperty('watchTools');
    expect(isWithinApprovedPermissions(copy, extensions)).toBe(false);
  });
});
