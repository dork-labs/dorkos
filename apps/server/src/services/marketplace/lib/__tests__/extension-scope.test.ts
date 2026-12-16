/**
 * Tests for which installs leave a plugin's apps out, and what the preview
 * says about it (DOR-3539).
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeAppsLeftOut, isAppsPath, leavesAppsOut } from '../extension-scope.js';

describe('leavesAppsOut', () => {
  let dorkHome: string;
  beforeEach(() => {
    dorkHome = mkdtempSync(path.join(tmpdir(), 'extension-scope-home-'));
  });
  afterEach(() => rmSync(dorkHome, { recursive: true, force: true }));

  const scoped = { type: 'plugin' as const, name: 'flow', extensionScope: 'global' as const };
  /** Install `flow` for all agents, carrying its app. */
  const installShared = () =>
    mkdirSync(path.join(dorkHome, 'plugins', 'flow', '.dork', 'extensions', 'flow'), {
      recursive: true,
    });

  it('is true only for a plugin that keeps its apps for all agents, installed into a project, when an install for all agents carries them', () => {
    installShared();
    expect(leavesAppsOut(scoped, '/projects/a', dorkHome)).toBe(true);
    expect(leavesAppsOut(scoped, undefined, dorkHome)).toBe(false);
    expect(leavesAppsOut({ type: 'plugin', name: 'flow' }, '/projects/a', dorkHome)).toBe(false);
    expect(
      leavesAppsOut(
        { type: 'skill-pack', name: 'flow', extensionScope: 'global' },
        '/projects/a',
        dorkHome
      )
    ).toBe(false);
  });

  it('keeps the apps in the project while nothing installed for all agents carries them', () => {
    expect(leavesAppsOut(scoped, '/projects/a', dorkHome)).toBe(false);
    // An install for all agents with no apps folder is no app either.
    mkdirSync(path.join(dorkHome, 'plugins', 'flow', '.dork'), { recursive: true });
    expect(leavesAppsOut(scoped, '/projects/a', dorkHome)).toBe(false);
  });
});

describe('isAppsPath', () => {
  it('matches the apps folder and everything in it, in any letter case', () => {
    expect(isAppsPath('.dork/extensions')).toBe(true);
    expect(isAppsPath('.dork/extensions/app/server.ts')).toBe(true);
    expect(isAppsPath('.DORK/Extensions/app')).toBe(true);
  });

  it('leaves near misses alone', () => {
    expect(isAppsPath('.dork/extensions-notes/a.md')).toBe(false);
    expect(isAppsPath('.dork/manifest.json')).toBe(false);
    expect(isAppsPath('docs/.dork/extensions/app')).toBe(false);
  });
});

describe('describeAppsLeftOut', () => {
  it('says where the app comes from when the version installed for all agents is unreadable', () => {
    expect(describeAppsLeftOut('Flow', '0.105.0', null)).toBe(
      'This agent gets Flow without its app; the app runs from the install for all agents.'
    );
  });

  it('says nothing when both are on the same version', () => {
    expect(describeAppsLeftOut('Flow', '0.105.0', '0.105.0')).toBe('');
  });

  it('names both versions and the step when the shared app is older', () => {
    expect(describeAppsLeftOut('Flow', '0.105.0', '0.104.0')).toBe(
      "Flow's app for all agents is on v0.104.0. This agent gets v0.105.0. Update Flow for all agents so both are on v0.105.0."
    );
  });

  it('names both versions without advice when the shared app is newer', () => {
    expect(describeAppsLeftOut('Flow', '0.104.4', '0.105.0')).toBe(
      "Flow's app for all agents is on v0.105.0. This agent gets v0.104.4."
    );
  });
});
