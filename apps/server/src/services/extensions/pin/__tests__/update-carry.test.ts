/**
 * Which approvals an approved plugin update may carry to its new files, and
 * what it stores for them (DOR-4987). Pure decisions over stored approvals;
 * the files half is `marketplace/flows/__tests__/approval-carry.test.ts`.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import type { ExtensionRecord } from '@dorkos/extension-api';
import type { ExtensionApprovedSource } from '@dorkos/shared/config-schema';
import type { ExtensionApprovals } from '../../extension-load-policy.js';
import { carriedSources, createUpdateApprovals, plannedApprovals } from '../update-carry.js';

const ORIGIN = { plugin: 'flow', source: 'github.com/dork-labs/marketplace@main' };
const OLD = `sha256:${'a'.repeat(64)}`;
const NEW = `sha256:${'b'.repeat(64)}`;
const ROOT = path.resolve('/work/project/.dork/plugins/flow');
const OTHER = path.resolve('/work/other/.dork/plugins/flow');
const COPY = path.join(ROOT, '.dork', 'extensions', 'flow');

const approvedHere: ExtensionApprovedSource = {
  path: COPY,
  plugin: 'flow',
  origin: { ...ORIGIN },
  digest: OLD,
  personApprovedDigest: OLD,
};

function approvalsOf(source: ExtensionApprovedSource, approvedToRun = ['flow']) {
  return { approvedToRun, approvedSources: { flow: source } } as ExtensionApprovals;
}

function copyIn(root: string, origin = ORIGIN): ExtensionRecord {
  return {
    id: 'flow',
    path: path.join(root, '.dork', 'extensions', 'flow'),
    sourcePlugin: 'flow',
    trustedOrigin: { ...origin },
  } as unknown as ExtensionRecord;
}

const plan = (approvals: ExtensionApprovals, root = ROOT, copies: ExtensionRecord[] = []) =>
  plannedApprovals({ installRoot: root, priorDigest: OLD, ids: ['flow'], approvals, copies });

describe('plannedApprovals', () => {
  it('plans this copy when its approval is pinned to the folder as it is', () => {
    expect(plan(approvalsOf(approvedHere)).get('flow')).toEqual({
      source: approvedHere,
      copyPath: COPY,
    });
  });

  it('plans nothing for a stale pin, a dev link, a path approval or an id never approved', () => {
    const cases = [
      approvalsOf({ ...approvedHere, digest: NEW }),
      approvalsOf({ ...approvedHere, devLink: ROOT }),
      approvalsOf({ path: COPY, plugin: 'flow' }),
      approvalsOf(approvedHere, []),
    ];
    for (const approvals of cases) expect(plan(approvals).size).toBe(0);
  });

  it('plans a copy that shares the approved origin, at its own folder', () => {
    const elsewhere = { ...approvedHere, path: path.join(OTHER, '.dork', 'extensions', 'flow') };

    const planned = plan(approvalsOf(elsewhere), ROOT, [copyIn(ROOT)]);

    expect(planned.get('flow')).toEqual({ source: elsewhere, copyPath: COPY });
  });

  it('plans nothing for a copy of another origin', () => {
    const elsewhere = { ...approvedHere, path: path.join(OTHER, '.dork', 'extensions', 'flow') };
    const fork = copyIn(ROOT, { ...ORIGIN, source: 'github.com/someone-else/fork@main' });

    expect(plan(approvalsOf(elsewhere), ROOT, [fork]).size).toBe(0);
  });
});

describe('carriedSources', () => {
  it('teaches an older approval the version the person allowed, and keeps one it has (DOR-4984)', () => {
    const scanned = { ...copyIn(ROOT), currentDigest: OLD, manifest: { version: '1.2.0' } };
    const learns = approvalsOf(approvedHere);
    expect(
      carriedSources(plan(learns, ROOT, [scanned] as ExtensionRecord[]), ROOT, NEW, learns).flow
    ).toMatchObject({ personApprovedVersion: '1.2.0' });

    const keeps = approvalsOf({ ...approvedHere, personApprovedVersion: '1.0.0' });
    expect(
      carriedSources(plan(keeps, ROOT, [scanned] as ExtensionRecord[]), ROOT, NEW, keeps).flow
    ).toMatchObject({ personApprovedVersion: '1.0.0' });

    // Files other than the pinned ones name no version; nor does a pin no person gave.
    const edited = { ...scanned, currentDigest: NEW };
    expect(
      carriedSources(plan(learns, ROOT, [edited] as ExtensionRecord[]), ROOT, NEW, learns).flow
    ).not.toHaveProperty('personApprovedVersion');
    const { personApprovedDigest: _none, ...autoPinned } = approvedHere;
    const auto = approvalsOf(autoPinned);
    expect(
      carriedSources(plan(auto, ROOT, [scanned] as ExtensionRecord[]), ROOT, NEW, auto).flow
    ).not.toHaveProperty('personApprovedVersion');
  });

  it('moves the pin, and a person’s yes that named it, to the landed files', () => {
    const approvals = approvalsOf(approvedHere);

    expect(carriedSources(plan(approvals), ROOT, NEW, approvals).flow).toEqual({
      ...approvedHere,
      digest: NEW,
      personApprovedDigest: NEW,
    });
  });

  it('leaves out a person’s yes that did not name the old pin', () => {
    const { personApprovedDigest: _none, ...autoPinned } = approvedHere;
    const approvals = approvalsOf(autoPinned);

    const carried = carriedSources(plan(approvals), ROOT, NEW, approvals).flow;

    expect(carried?.digest).toBe(NEW);
    expect(carried).not.toHaveProperty('personApprovedDigest');
  });

  it('moves a shared-origin approval to this copy, keeping its origin', () => {
    const elsewhere = { ...approvedHere, path: path.join(OTHER, '.dork', 'extensions', 'flow') };
    const approvals = approvalsOf(elsewhere);

    const carried = carriedSources(plan(approvals, ROOT, [copyIn(ROOT)]), ROOT, NEW, approvals);

    expect(carried.flow).toEqual({
      ...elsewhere,
      path: COPY,
      digest: NEW,
      personApprovedDigest: NEW,
    });
  });

  it('carries nothing for an approval withdrawn or replaced since the plan', () => {
    const planned = plan(approvalsOf(approvedHere));
    const withdrawn = approvalsOf(approvedHere, []);
    const replaced = approvalsOf({ ...approvedHere, personApprovedDigest: NEW, digest: NEW });

    for (const now of [withdrawn, replaced]) {
      expect(carriedSources(planned, ROOT, NEW, now)).toEqual({});
    }
  });
});

describe('createUpdateApprovals', () => {
  it('lands between scans: the move and check run inside one queued job', async () => {
    let inside = false;
    const seen: boolean[] = [];
    const manager = {
      listCopies: () => [],
      betweenScans: async <T>(job: () => Promise<T>): Promise<T> => {
        inside = true;
        try {
          return await job();
        } finally {
          inside = false;
        }
      },
    };
    const port = createUpdateApprovals(manager, () => approvalsOf(approvedHere));

    const landed = await port.land(plan(approvalsOf(approvedHere)), ROOT, NEW, async () => {
      seen.push(inside);
      return false;
    });

    expect(seen).toEqual([true]);
    expect(landed.moved).toBe(0);
  });
});
