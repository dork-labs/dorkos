/**
 * @vitest-environment jsdom
 */
/**
 * A skill's allowed tools get their own section, "What its skills can do
 * without asking", so "Commands this package declares" never counts them and
 * the card cannot say "Declares no commands" above "Commands … 2" (DOR-3059).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { PermissionPreview } from '@dorkos/shared/marketplace-schemas';
import { PermissionPreviewSection } from '../ui/PermissionPreviewSection';

afterEach(cleanup);

/** A preview that has only these skill tools and hooks. */
function preview(overrides: Partial<PermissionPreview>): PermissionPreview {
  return {
    fileChanges: [{ path: '/tmp/x/SKILL.md', action: 'create' }],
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

const SKILL = { source: 'skills/release/SKILL.md', skill: 'release', tools: ['Bash'] };

describe('PermissionPreviewSection: skill access (DOR-3059)', () => {
  it('shows skill tools in their own open section, and no commands section without commands', () => {
    render(<PermissionPreviewSection preview={preview({ skillTools: [SKILL] })} />);
    expect(screen.getByText('What its skills can do without asking')).toBeInTheDocument();
    expect(
      screen.getByText('Skill "release" can run any shell command without asking.')
    ).toBeInTheDocument();
    expect(screen.queryByText('Commands this package declares')).not.toBeInTheDocument();
  });

  it('keeps real commands under the commands heading, apart from the skill tools', () => {
    render(
      <PermissionPreviewSection
        preview={preview({
          skillTools: [SKILL],
          hooks: [{ event: 'Stop', command: 'echo done' }],
        })}
      />
    );
    const commands = screen.getByText('Commands this package declares').closest('button')!;
    const skills = screen.getByText('What its skills can do without asking').closest('button')!;
    expect(commands.textContent).toContain('1');
    expect(skills.textContent).toContain('1');
  });
});
