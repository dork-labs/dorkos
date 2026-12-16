/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

/** The effects group, which starts closed when it holds only the npm row. */
const EFFECTS = 'What this package will do';

/** Expand the effects group, the way a person would. */
async function openEffects(): Promise<void> {
  const trigger = screen.getByText(EFFECTS).closest('button');
  if (!trigger) throw new Error(`No disclosure trigger for the "${EFFECTS}" section`);
  await userEvent.click(trigger);
}

/** The npm row's libraries, one line each, in order. */
function libraryLines(): string[] {
  const list = screen.getByRole('list', { name: 'npm libraries this install downloads' });
  return within(list)
    .getAllByRole('listitem')
    .map((item) => item.textContent ?? '');
}

describe('PermissionPreviewSection, the npm libraries an install downloads', () => {
  afterEach(cleanup);

  it('names every npm library the install will download, with its version', async () => {
    // The person is consenting to a network fetch of third-party code before
    // the package runs at all, so the row names each library rather than
    // counting them (DOR-1341).
    const preview = makePreview({
      npmDependencies: [
        { name: 'zod', range: '^4.3.6' },
        { name: 'cronstrue', range: '~2.0.0' },
      ],
    });

    render(<PermissionPreviewSection preview={preview} />);
    await openEffects();

    expect(
      screen.getByText(/download 2 npm libraries and their dependencies/i)
    ).toBeInTheDocument();
    expect(libraryLines()).toEqual(['zod@^4.3.6', 'cronstrue@~2.0.0']);
  });

  it('says "library", singular, when there is exactly one', async () => {
    render(
      <PermissionPreviewSection
        preview={makePreview({ npmDependencies: [{ name: 'zod', range: '^4.3.6' }] })}
      />
    );
    await openEffects();

    expect(screen.getByText(/download 1 npm library and their dependencies/i)).toBeInTheDocument();
  });

  it('marks an optionalDependency as optional', async () => {
    // npm installs these by default, so they are disclosed like any other; the
    // marker only says this one is allowed to fail.
    render(
      <PermissionPreviewSection
        preview={makePreview({
          npmDependencies: [{ name: 'fsevents', range: '^2.3.3', optional: true }],
        })}
      />
    );
    await openEffects();

    expect(screen.getByText(/fsevents@\^2\.3\.3 \(optional\)/)).toBeInTheDocument();
  });

  it("says whether the package's lockfile pins each library, and nothing when unknown", async () => {
    // DOR-2394: the same words the approval card uses. A library nobody could
    // tell about (`locked` absent) gets no pin claim at all.
    render(
      <PermissionPreviewSection
        preview={makePreview({
          npmDependencies: [
            { name: 'zod', range: '^4.3.6', locked: '4.3.7' },
            { name: 'fsevents', range: '^2.3.3', optional: true, locked: null },
            { name: 'cronstrue', range: '~2.0.0' },
          ],
        })}
      />
    );
    await openEffects();

    // One library per line, so the commas inside the brackets never blur
    // where one library ends and the next begins (design review).
    expect(libraryLines()).toEqual([
      'zod@^4.3.6 (pinned to 4.3.7 by the package)',
      'fsevents@^2.3.3 (optional, not pinned: npm picks one in that range at install)',
      'cronstrue@~2.0.0',
    ]);
  });
});
