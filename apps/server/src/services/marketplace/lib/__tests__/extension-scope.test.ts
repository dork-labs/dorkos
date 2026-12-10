/**
 * Tests for which installs leave a plugin's apps out, and what the preview
 * says about it (DOR-3539).
 */
import { describe, expect, it } from 'vitest';
import { describeAppsLeftOut, isAppsPath, leavesAppsOut } from '../extension-scope.js';

describe('leavesAppsOut', () => {
  it('is true only for a plugin that keeps its apps for all agents, installed into a project', () => {
    const scoped = { type: 'plugin' as const, extensionScope: 'global' as const };
    expect(leavesAppsOut(scoped, '/projects/a')).toBe(true);
    expect(leavesAppsOut(scoped, undefined)).toBe(false);
    expect(leavesAppsOut({ type: 'plugin' }, '/projects/a')).toBe(false);
    expect(leavesAppsOut({ type: 'skill-pack', extensionScope: 'global' }, '/projects/a')).toBe(
      false
    );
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
  it('says where the app comes from when nothing is installed for all agents', () => {
    expect(describeAppsLeftOut('Flow', '0.105.0', null)).toBe(
      "This installs Flow for this agent only, without its app. Flow's app comes with installing Flow for all agents."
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
