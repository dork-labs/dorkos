/**
 * Which removals leave an id's approval and running copy alone (DOR-3539),
 * with paths compared after resolving symlinks.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ExtensionRecord } from '@dorkos/extension-api';
import { isRealPathWithin, keptForAnotherCopy } from '../approval-heir.js';

let root: string;
let real: string;
let linked: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'kept-for-another-copy-'));
  real = path.join(root, 'real', 'project');
  mkdirSync(path.join(real, '.dork', 'plugins', 'flow', '.dork', 'extensions', 'flow'), {
    recursive: true,
  });
  linked = path.join(root, 'linked');
  symlinkSync(real, linked);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A copy of `flow` at `dir`. */
const copyAt = (dir: string) => ({ path: dir }) as ExtensionRecord;
const appIn = (project: string) =>
  path.join(project, '.dork', 'plugins', 'flow', '.dork', 'extensions', 'flow');
const pluginIn = (project: string) => path.join(project, '.dork', 'plugins', 'flow');

describe('keptForAnotherCopy', () => {
  it('treats a project reached through a symlink as the folder being removed', () => {
    // The copy runs from the real path; the removal names the linked one.
    expect(keptForAnotherCopy(undefined, copyAt(appIn(real)), pluginIn(linked))).toBeUndefined();
    expect(keptForAnotherCopy({ path: appIn(linked) }, undefined, pluginIn(real))).toBeUndefined();
  });

  it('still keeps a copy that really is elsewhere', () => {
    const elsewhere = path.join(root, 'shared', 'plugins', 'flow', '.dork', 'extensions', 'flow');
    expect(keptForAnotherCopy(undefined, copyAt(elsewhere), pluginIn(linked))).toMatch(
      /the copy that runs is at/
    );
  });

  it('compares a folder that is already gone by its nearest real parent', () => {
    const gone = path.join(linked, '.dork', 'plugins', 'removed');
    expect(
      isRealPathWithin(path.join(gone, 'app'), path.join(real, '.dork', 'plugins', 'removed'))
    ).toBe(true);
  });
});
