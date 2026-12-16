/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { PermissionPreview } from '@dorkos/shared/marketplace-schemas';

import { PermissionPreviewSection } from '../ui/PermissionPreviewSection';

function makePreview(overrides: Partial<PermissionPreview> = {}): PermissionPreview {
  return {
    fileChanges: [],
    extensions: [],
    hooks: [],
    unreadableHooks: [],
    mcpServers: [],
    lspServers: [],
    monitors: [],
    executables: [],
    skillTools: [],
    skillCommands: [],
    skippedLinks: [],
    unreadableDeclarations: [],
    npmDependencies: [],
    schedules: [],
    secrets: [],
    externalHosts: [],
    requires: [],
    conflicts: [],
    ...overrides,
  };
}

describe('PermissionPreviewSection, an install that leaves the app out (DOR-3539)', () => {
  afterEach(cleanup);

  it("says where a plugin's app comes from when this install leaves it out (DOR-3539)", () => {
    const description =
      "Scoped Suite's app for all agents is on v1.0.0. This agent gets v2.0.0. Update Scoped Suite for all agents so both are on v2.0.0.";
    render(
      <PermissionPreviewSection
        preview={makePreview({
          appsLeftOut: { version: '2.0.0', sharedVersion: '1.0.0', description },
        })}
      />
    );
    expect(screen.getByTestId('preview-apps-left-out')).toHaveTextContent(description);
  });

  it('says nothing about the app when both versions match', () => {
    render(
      <PermissionPreviewSection
        preview={makePreview({
          appsLeftOut: { version: '2.0.0', sharedVersion: '2.0.0', description: '' },
        })}
      />
    );
    expect(screen.queryByTestId('preview-apps-left-out')).toBeNull();
  });
});
