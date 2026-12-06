// @vitest-environment jsdom
/**
 * The footer strip: one row, four destinations, Ask DorkBot, and an update pill
 * that exists only while an update does.
 *
 * The suite this replaces belonged to `SidebarFooterBar` — the three-row footer
 * of logo, icon cluster and version line that BC-47 retires. The cases that
 * still describe live behaviour (settings reachable, an update announced, a
 * dismissal remembered) moved here onto their new surface; the ones that
 * described the branding block and the version row are gone with it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { marketplaceKeys } from '@/layers/entities/marketplace';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import type { Transport } from '@dorkos/shared/transport';

// ---------------------------------------------------------------------------
// Router. Navigating moves the location, so an "active route" assertion reads
// the same value the app would.
// ---------------------------------------------------------------------------
const mockNavigate = vi.fn();
let mockPathname = '/marketplace';
const allocatedDorkBotSessionId = 'ad9f425e-934a-4b50-85f7-0366b0acfad3';
const mockAllocateSession = vi
  .fn<Transport['allocateSession']>()
  .mockResolvedValue({ sessionId: allocatedDorkBotSessionId });
const mockCreateSessionLocation = vi
  .fn<Transport['createSessionLocation']>()
  .mockResolvedValue({ id: 'test-location' });
vi.mock('@/layers/shared/model/TransportContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/layers/shared/model/TransportContext')>()),
  useTransport: () => ({
    allocateSession: mockAllocateSession,
    createSessionLocation: mockCreateSessionLocation,
    getDefaultCwd: vi.fn(async () => ({ path: '/default' })),
  }),
}));

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => mockNavigate,
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) =>
    select({ location: { pathname: mockPathname } }),
}));

// ---------------------------------------------------------------------------
// Server config: the version, the published latest, and the dismissals.
// ---------------------------------------------------------------------------
let mockConfigData: Record<string, unknown> | undefined;
const mockUpdateConfigMutate = vi.fn();
vi.mock('@/layers/entities/config/model/use-config', () => ({
  useConfig: () => ({ data: mockConfigData }),
}));
vi.mock('@/layers/entities/config/model/use-update-config', () => ({
  useUpdateConfig: () => ({ mutate: mockUpdateConfigMutate, isPending: false }),
}));

// ---------------------------------------------------------------------------
// The roster, which is where DorkBot's address comes from.
// ---------------------------------------------------------------------------
let mockAgents: { id: string; name: string; projectPath: string }[] = [
  { id: 'a1', name: 'dorkbot', projectPath: '/home/me/.dork/agents/dorkbot' },
  { id: 'a2', name: 'tangerine', projectPath: '/projects/tangerine' },
];
vi.mock('@/layers/entities/mesh/model/use-mesh-agent-paths', () => ({
  useMeshAgentPaths: () => ({ data: { agents: mockAgents } }),
}));

// ---------------------------------------------------------------------------
// The desktop native updater. Off by default: these run in a browser.
// ---------------------------------------------------------------------------
let mockDesktop: { isDesktop: boolean; status: { state: string; version?: string } | null } = {
  isDesktop: false,
  status: null,
};
const mockRestart = vi.fn();
vi.mock('@/layers/features/session-list/model/use-desktop-updater', () => ({
  useDesktopUpdater: () => ({ ...mockDesktop, restart: mockRestart }),
}));

// The `sidebar.footer` extension slot, standing in for what `main.tsx`
// registers. Two of these are built-ins whose handlers the strip overrides by
// id; `edit-agent` is a plain contribution, which is what an extension's looks
// like.
const MockIcon = () => null;
const mockAgentDialog = vi.fn();
vi.mock('@/layers/shared/model/extension-registry', () => ({
  useSlotContributions: () => [
    {
      id: 'edit-agent',
      icon: MockIcon,
      label: 'Edit Agent',
      onClick: mockAgentDialog,
      priority: 1,
    },
    { id: 'theme', icon: MockIcon, label: 'Toggle theme', onClick: () => {}, priority: 3 },
    {
      id: 'devtools',
      icon: MockIcon,
      label: 'Devtools',
      onClick: () => {},
      priority: 4,
      showInDevOnly: true,
    },
    // An EXTENSION's dev-only button. The built-in `devtools` cannot stand in
    // for it: that one has its own `import.meta.env.DEV` gate, so a renderer
    // that ignored the slot's `showInDevOnly` flag entirely would still hide it
    // — and would still show this one to every production user.
    {
      id: 'ext-dev-only',
      icon: MockIcon,
      label: 'Extension Dev Thing',
      onClick: () => {},
      priority: 5,
      showInDevOnly: true,
    },
  ],
}));

const mockSetTheme = vi.fn();
let mockTheme = 'light';
vi.mock('@/layers/shared/model/use-theme', () => ({
  useTheme: () => ({ theme: mockTheme, setTheme: mockSetTheme }),
}));

const mockOpenSettings = vi.fn();
vi.mock('@/layers/shared/model/use-dialog-deep-link', () => ({
  useSettingsDeepLink: () => ({
    isOpen: false,
    activeTab: null,
    section: null,
    open: mockOpenSettings,
    close: vi.fn(),
    setTab: vi.fn(),
    setSection: vi.fn(),
  }),
}));

// The account rows read the roster, the auth session and two deep links; this
// suite is about the strip's own layout, so they stand in. Their behaviour is
// pinned in `features/profile`'s own suite.
let mockCurrentUser: { email: string } | null = null;
vi.mock('@/layers/features/auth', () => ({ useCurrentUser: () => mockCurrentUser }));
vi.mock('@/layers/features/profile', () => ({
  AccountMenuContainer: () => <div data-testid="account-menu-rows" />,
}));
// Same treatment: the help rows are the report-issue slice's subject.
vi.mock('@/layers/features/report-issue', () => ({
  HelpMenuItems: () => <div data-testid="help-menu-items" />,
  HelpRows: ({ rowClassName }: { rowClassName?: string }) => (
    <div role="group" aria-label="Help and feedback" data-row-class={rowClassName} />
  ),
}));

import { TooltipProvider } from '@/layers/shared/ui';
import { takeAskDorkBotOrigin } from '@/layers/shared/lib';
import { buildSidebarModel } from '../model/build-sidebar-model';
import { busyFixture } from '../model/fixtures';
import { SidebarFooterStrip } from '../ui/SidebarFooterStrip';

/** Mount the strip with the one provider its tooltips need. */
/** Packages with an update the person hears about (DOR-3829): none by default. */
let mockBehindCount = 0;

function renderStrip() {
  // The notices read seeded fresh, so the strip never fetches it.
  const client = new QueryClient();
  client.setQueryData(marketplaceKeys.updateNotices(), { behindCount: mockBehindCount });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <SidebarFooterStrip />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/** The strip's single row — what BC-47's "one row" means in the DOM. */
function row() {
  return screen.getByTestId('sidebar-footer-strip-row');
}

// ── The viewport ───────────────────────────────────────────────────────────
// On a phone this strip is the whole You tab rather than a 272px footer, and
// that is a `matchMedia` question jsdom cannot answer for itself.
let phone = false;
function useEmulatedViewport() {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => {
      const maxWidth = /max-width:\s*(\d+)px/.exec(query);
      return {
        matches: maxWidth === null ? false : phone && 390 <= Number(maxWidth[1]),
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      };
    },
  });
}

describe('SidebarFooterStrip', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    phone = false;
    useEmulatedViewport();
    mockPathname = '/marketplace';
    mockConfigData = {
      version: '1.2.3',
      latestVersion: null,
      isDevMode: false,
      dismissedUpgradeVersions: [],
    };
    mockAgents = [
      { id: 'a1', name: 'dorkbot', projectPath: '/home/me/.dork/agents/dorkbot' },
      { id: 'a2', name: 'tangerine', projectPath: '/projects/tangerine' },
    ];
    mockDesktop = { isDesktop: false, status: null };
    mockTheme = 'light';
    takeAskDorkBotOrigin();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    // Radix locks the page while a menu is open and restores on close, not on
    // unmount. A suite that leaves one open hands the NEXT test a body with
    // `pointer-events: none`, and user-event refuses to click through that — so
    // the following test fails for a reason that has nothing to do with it.
    document.body.style.pointerEvents = '';
    document.body.removeAttribute('data-scroll-locked');
  });

  // ── BC-47: one slim tinted strip ─────────────────────────────────────────

  it('is one row: the four destinations, one overflow glyph, then Ask DorkBot', () => {
    renderStrip();

    const buttons = within(row()).getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Home',
      'Team',
      'Marketplace',
      'Connections',
      'More',
      'Ask DorkBot',
    ]);
  });

  it('marks its destinations structurally, so a fifth one cannot hide from a count', () => {
    renderStrip();

    // The browser spec counts `[data-sidebar-destination]`. It was a name-match
    // regex first, which could never have seen a fifth destination — the
    // newcomer was filtered out before the count ran.
    const marked = row().querySelectorAll('[data-sidebar-destination]');
    expect([...marked].map((el) => el.getAttribute('aria-label'))).toEqual([
      'Home',
      'Team',
      'Marketplace',
      'Connections',
    ]);
    // …and nothing else in the row wears the mark: `More` and Ask DorkBot are
    // excluded by structure, not by name.
    expect(marked).toHaveLength(within(row()).getAllByRole('button').length - 2);
  });

  it('gives every control in the row a keyboard focus ring', () => {
    renderStrip();

    // These are bare `<button>`s. The shadcn `SidebarMenuButton` they replaced
    // carried the ring; the repo's ring is a UTILITY, not a global
    // `:focus-visible` rule, so it has to be asked for by name or a keyboard
    // sees nothing at all.
    for (const button of within(row()).getAllByRole('button')) {
      expect(button.className).toContain('focus-ring');
    }
  });

  it('draws every control as the real Button, at least 24px (Phase 4 S17)', () => {
    renderStrip();

    // `data-size` is the Button's own stamp (a tooltip trigger takes over its
    // `data-slot`), so every control here carrying one is the real Button.
    for (const button of within(row()).getAllByRole('button')) {
      expect(button).toHaveAttribute('data-size');
    }
    for (const name of ['Home', 'Team', 'Marketplace', 'Connections', 'More']) {
      expect(screen.getByLabelText(name)).toHaveAttribute('data-size', 'icon-xs');
    }
    // A primary door reads at the small body size, not 11px (Phase 4 S8).
    const ask = screen.getByLabelText('Ask DorkBot');
    expect(ask).toHaveAttribute('data-size', 'xs');
    expect(ask.className).toContain('text-xs');
    expect(ask.className).not.toContain('text-2xs');
  });

  it('keeps the Ask DorkBot label on one line', () => {
    renderStrip();

    // Measured, not assumed: laid out as peers rather than folded into `More`,
    // the footer contributions wrapped this label onto a second line in a real
    // 272px panel, which is what turned a "slim strip" into a two-line block.
    expect(screen.getByLabelText('Ask DorkBot').className).toContain('whitespace-nowrap');
  });

  it('keeps the sidebar.footer extension seam alive', async () => {
    renderStrip();

    // A contribution nothing special-cases still gets a row and still fires: the
    // slot is a published API, and the footer redesign must not quietly orphan
    // whatever an extension put there.
    await userEvent.click(screen.getByLabelText('More'));
    await userEvent.click(await screen.findByText('Edit Agent'));
    expect(mockAgentDialog).toHaveBeenCalled();
  });

  it('honours showInDevOnly for an extension button, not only for the built-in', async () => {
    vi.stubEnv('DEV', false);
    renderStrip();

    await userEvent.click(screen.getByLabelText('More'));
    // Observable: the menu IS open and its ordinary rows are on screen.
    expect(await screen.findByText('Edit Agent')).toBeInTheDocument();
    // The flag belongs to the SLOT, and the footer bar this replaced applied it
    // to every contribution. Gating only the built-in `devtools` on
    // `import.meta.env.DEV` would put an extension's dev-only button in front of
    // every production user.
    expect(screen.queryByText('Extension Dev Thing')).toBeNull();
    expect(screen.queryByText('React Query')).toBeNull();
  });

  it('shows the dev-only rows in a development build', async () => {
    renderStrip();

    await userEvent.click(screen.getByLabelText('More'));
    expect(await screen.findByText('Extension Dev Thing')).toBeInTheDocument();
    expect(screen.getByText('React Query')).toBeInTheDocument();
  });

  it('keeps help and feedback reachable after its ? trigger left the footer', async () => {
    renderStrip();

    // The help menu had its own trigger in the old icon cluster. One row has
    // room for one fold, so its rows moved into `More` — deleting the slice
    // instead would have taken the docs link, the GitHub path and the
    // feedback-requests entry with it.
    await userEvent.click(screen.getByLabelText('More'));
    expect(await screen.findByTestId('help-menu-items')).toBeInTheDocument();
    // Your account folded in beside it, for the same reason and by the same
    // measurement: a seventh control took the row's scrollWidth past its box.
    expect(screen.getByTestId('account-menu-rows')).toBeInTheDocument();
  });

  it('offers no Settings row of its own — the header block’s menu is the one door', async () => {
    // P2.4's header block carries "Settings" (BC-43), so the built-in
    // `settings` contribution retired rather than leaving one dialog behind two
    // differently-named rows in two menus. Deleting the assertion would have
    // been the cheap way out; this one fails if the row comes back.
    renderStrip();

    await userEvent.click(screen.getByLabelText('More'));
    // Observable: the fold really did open and really does have rows.
    expect(await screen.findByTestId('help-menu-items')).toBeInTheDocument();
    expect(screen.queryByText('Settings')).not.toBeInTheDocument();
    expect(mockOpenSettings).not.toHaveBeenCalled();
  });

  it.each([
    ['light', 'dark'],
    ['dark', 'system'],
    ['system', 'light'],
  ])('cycles the theme from %s to %s', async (from, to) => {
    mockTheme = from;
    renderStrip();

    await userEvent.click(screen.getByLabelText('More'));
    await userEvent.click(await screen.findByText('Theme'));
    expect(mockSetTheme).toHaveBeenCalledWith(to);
  });

  it('carries no logo block and no version line', () => {
    renderStrip();

    // The brand link the old footer wore, and the `v1.2.3` beside it. The
    // version is loaded (the pill cases below prove this mock is live), so a
    // version line would be drawn if the component still drew one.
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByText(/v1\.2\.3/)).toBeNull();
  });

  it('separates by tint, never by a border', () => {
    const { container } = renderStrip();

    const bordered = container.querySelectorAll('[class*="border-t"]');
    expect(bordered).toHaveLength(0);
    // The tint itself, and specifically NOT `--muted`, which inverts between
    // themes (spec R1).
    expect(row().className).toContain('bg-sidebar-accent');
    expect(container.innerHTML).not.toContain('bg-muted');
  });

  // ── Destinations ─────────────────────────────────────────────────────────

  it.each([
    ['Home', '/'],
    ['Team', '/team'],
    ['Marketplace', '/marketplace'],
    ['Connections', '/connections'],
  ])('%s navigates to %s', (label, to) => {
    renderStrip();

    fireEvent.click(screen.getByLabelText(label));
    expect(mockNavigate).toHaveBeenCalledWith({ to });
  });

  it('counts packages with an update on Marketplace, in its name too (DOR-3829)', () => {
    mockBehindCount = 3;
    renderStrip();

    const marketplace = screen.getByLabelText('Marketplace, 3 updates');
    expect(marketplace).toHaveTextContent('3');
    mockBehindCount = 0;
  });

  it('caps the Marketplace count at 9+, and draws none at 0 (DOR-3829)', () => {
    mockBehindCount = 12;
    const { unmount } = renderStrip();
    expect(screen.getByLabelText('Marketplace, more than 9 updates')).toHaveTextContent('9+');
    unmount();

    mockBehindCount = 0;
    renderStrip();
    expect(screen.getByLabelText('Marketplace')).not.toHaveTextContent(/\d/);
  });

  it('gives the active route the active tint and nothing else', () => {
    mockPathname = '/marketplace';
    renderStrip();

    const marketplace = screen.getByLabelText('Marketplace');
    expect(marketplace).toHaveAttribute('aria-current', 'page');
    expect(marketplace.className).toContain('bg-sidebar/70');
    for (const other of ['Home', 'Team', 'Connections']) {
      expect(screen.getByLabelText(other)).not.toHaveAttribute('aria-current');
      expect(screen.getByLabelText(other).className).not.toContain('bg-sidebar/70');
    }
  });

  it('reads Home as active across the whole home surface', () => {
    mockPathname = '/activity';
    renderStrip();

    expect(screen.getByLabelText('Home')).toHaveAttribute('aria-current', 'page');
  });

  it('keeps the Team anchor the e2e specs and tours resolve', () => {
    renderStrip();

    expect(screen.getByTestId('nav-agents')).toHaveAttribute('aria-label', 'Team');
  });

  // ── BC-48: Ask DorkBot ───────────────────────────────────────────────────

  it('opens a fresh DorkBot session carrying the seed, and records where you came from', async () => {
    mockPathname = '/marketplace';
    renderStrip();

    fireEvent.click(screen.getByLabelText('Ask DorkBot'));

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledTimes(1));
    expect(mockAllocateSession).toHaveBeenCalledExactlyOnceWith({
      kind: 'registered-agent',
      agentId: 'a1',
    });
    expect(mockCreateSessionLocation).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith({
      to: '/session',
      search: expect.objectContaining({
        agentId: 'a1',
        dir: undefined,
        launchRef: undefined,
        draft: '1',
        seed: 'dorkbot-help',
        session: allocatedDorkBotSessionId,
      }),
    });
    expect(takeAskDorkBotOrigin()).toBe('/marketplace');
  });

  it('waits rather than guessing while the roster has not answered', async () => {
    mockAgents = [];
    renderStrip();

    const ask = screen.getByLabelText('Ask DorkBot');
    expect(ask).toBeDisabled();
    fireEvent.click(ask);
    expect(mockAllocateSession).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    // …and the same button works the moment DorkBot has an address, which is
    // what makes the assertion above about readiness rather than about a button
    // that never works.
    cleanup();
    mockAgents = [{ id: 'a1', name: 'dorkbot', projectPath: '/dorkbot' }];
    renderStrip();
    fireEvent.click(screen.getByLabelText('Ask DorkBot'));
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledTimes(1));
    expect(mockAllocateSession).toHaveBeenCalledExactlyOnceWith({
      kind: 'registered-agent',
      agentId: 'a1',
    });
  });

  // ── BC-44: the update pill ───────────────────────────────────────────────
  //
  // The pill's own cases live in `UpdatePill.test.tsx` now: it moved out of this
  // component and into the sidebar's bottom slot, where it takes its turn
  // against the other cards (spec `sidebar-simplification` D4). What stays here
  // is the property about THIS component — that it no longer draws one.

  it('draws no update pill of its own — the strip is one row and nothing else', () => {
    // What this catches: the pill being put back on top of the strip, which is
    // the arrangement D4 replaced. It would stack a second thing at the bottom
    // of the panel beside whatever the slot is already showing.
    mockConfigData = {
      version: '1.2.3',
      latestVersion: '1.4.0',
      isDevMode: false,
      dismissedUpgradeVersions: [],
    };
    const { container } = renderStrip();

    expect(screen.queryByText(/Update ready/)).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-footer-strip"]')?.children).toHaveLength(
      1
    );
  });

  describe('the You tab, at 390 wide (P4.2)', () => {
    beforeEach(() => {
      phone = true;
      useEmulatedViewport();
    });

    it('names every destination on the row itself, not in a tooltip', () => {
      // **A tooltip is not a name on a touch screen.** These were four 28px
      // glyphs whose only names were hover text, on a device with no hover.
      renderStrip();
      const destinations = Array.from(row().querySelectorAll('[data-sidebar-destination]'));
      expect(destinations).toHaveLength(4);
      for (const button of destinations) {
        // The visible words, not just the `aria-label` — a label alone is a
        // name for a screen reader and still a mystery glyph for everyone else.
        expect(button.textContent?.trim()).toBe(button.getAttribute('aria-label'));
        expect(button.textContent?.trim()).not.toBe('');
      }
      // Every one of them is a thumb's target, by the class that decides it.
      for (const button of destinations) expect(button.className).toContain('min-h-11');
    });

    it('leaves them unlabelled under a pointer, where the strip is 272px wide', () => {
      // The pair. Without it the case above could pass against a strip that had
      // always been labelled, and BC-47's one-row footer would have quietly
      // become four words wide.
      phone = false;
      useEmulatedViewport();
      renderStrip();
      const destinations = Array.from(row().querySelectorAll('[data-sidebar-destination]'));
      expect(destinations).toHaveLength(4);
      for (const button of destinations) expect(button.textContent?.trim()).toBe('');
    });

    it('says what the fold holds instead of calling itself "More"', () => {
      mockCurrentUser = null;
      renderStrip();
      const trigger = screen.getByTestId('sidebar-footer-menu-trigger');
      // No login on this install (the default): nothing to sign out of.
      expect(trigger).toHaveAccessibleName('Theme');
      expect(trigger.textContent).toContain('Theme');
      expect(trigger.textContent).not.toMatch(/account|login|sign/i);
      expect(trigger.className).toContain('min-h-11');
    });

    it('names signing out only when there is a login to sign out of', () => {
      mockCurrentUser = { email: 'owner@example.com' };
      try {
        renderStrip();
        expect(screen.getByTestId('sidebar-footer-menu-trigger')).toHaveAccessibleName(
          'Sign out and theme'
        );
      } finally {
        mockCurrentUser = null;
      }
    });

    it('still opens the account rows it has always held', async () => {
      const user = userEvent.setup();
      renderStrip();
      await user.click(screen.getByTestId('sidebar-footer-menu-trigger'));
      // The fold holds the same rows; on a phone it rises as a bottom sheet
      // (Overlay B, Phase 4 S9), named for what it holds.
      expect(await screen.findByRole('dialog', { name: 'Theme' })).toBeInTheDocument();
      expect(screen.getByTestId('account-menu-rows')).toBeInTheDocument();
    });

    it('wears the theme’s glyph while it holds only the theme, and the person once it signs out too', () => {
      // A person icon on a fold that holds only the theme read as "your
      // account" (Phase 4 S9).
      mockCurrentUser = null;
      renderStrip();
      const trigger = screen.getByTestId('sidebar-footer-menu-trigger');
      expect(trigger.querySelector('svg.lucide-sun-moon')).not.toBeNull();
      expect(trigger.querySelector('svg.lucide-user-round')).toBeNull();
      cleanup();
      mockCurrentUser = { email: 'owner@example.com' };
      try {
        renderStrip();
        const signedIn = screen.getByTestId('sidebar-footer-menu-trigger');
        expect(signedIn.querySelector('svg.lucide-user-round')).not.toBeNull();
      } finally {
        mockCurrentUser = null;
      }
    });

    it('offers the theme as three choices in the sheet, and keeps the sheet up after one', async () => {
      const user = userEvent.setup();
      mockTheme = 'light';
      renderStrip();
      await user.click(screen.getByTestId('sidebar-footer-menu-trigger'));
      const sheet = await screen.findByRole('dialog', { name: 'Theme' });
      const choices = within(sheet).getAllByRole('radio');
      expect(choices.map((c) => c.textContent)).toEqual(['Light', 'Dark', 'System']);
      expect(within(sheet).getByRole('radio', { name: 'Light' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
      // `fireEvent`: the drawer's own drag handling asks for pointer capture,
      // which jsdom does not have.
      fireEvent.click(within(sheet).getByRole('radio', { name: 'Dark' }));
      expect(mockSetTheme).toHaveBeenCalledWith('dark');
      expect(sheet).toBeInTheDocument();
    });

    it('gives Ask DorkBot a thumb-sized row of its own', () => {
      renderStrip();
      const ask = screen.getByRole('button', { name: 'Ask DorkBot' });
      expect(ask.className).toContain('min-h-11');
    });

    it('offers help and feedback as rows in plain sight, in the You tab’s own row shape', () => {
      renderStrip();
      const group = screen.getByRole('group', { name: 'Help and feedback' });
      // What the rows do is the report-issue slice's subject; here, only that
      // they are drawn, and drawn as thumb-sized rows like the ones above them.
      expect(group.getAttribute('data-row-class')).toContain('min-h-11');
    });

    it('leaves them out of the fold on a phone, so they are not offered twice', async () => {
      const user = userEvent.setup();
      renderStrip();
      await user.click(screen.getByTestId('sidebar-footer-menu-trigger'));
      await screen.findByRole('dialog');
      expect(screen.queryByTestId('help-menu-items')).not.toBeInTheDocument();
    });

    it('keeps them in the fold, and draws no rows, under a pointer', async () => {
      phone = false;
      useEmulatedViewport();
      const user = userEvent.setup();
      renderStrip();
      expect(screen.queryByRole('group', { name: 'Help and feedback' })).not.toBeInTheDocument();
      await user.click(screen.getByTestId('sidebar-footer-menu-trigger'));
      expect(await screen.findByTestId('help-menu-items')).toBeInTheDocument();
    });

    it('is still ONE nav — four destinations and no second implementation', () => {
      // The reason this grew a shape rather than a sibling component: a second
      // nav would be a second `nav-agents` anchor to keep alive and a second
      // place a fifth destination could be forgotten.
      renderStrip();
      expect(row().querySelectorAll('[data-sidebar-destination]')).toHaveLength(4);
      expect(screen.getByTestId('nav-agents')).toBeInTheDocument();
    });
  });
});
