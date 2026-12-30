/**
 * Panels slice — transient dialog and panel open/close state for the app store.
 *
 * None of the fields here are persisted to localStorage; they reset on page refresh.
 *
 * @module shared/model/app-store-panels
 */
import type { StateCreator } from 'zustand';
import type { AppState } from './app-store-types';
import type { BuiltInSettingsTab } from '@/layers/shared/lib/constants';

// ---------------------------------------------------------------------------
// Tab identifier types
// ---------------------------------------------------------------------------

/** The Control Center rows a waiting line can open: the two limits on agents at once. */
export type ControlCenterRow = 'agent-chats' | 'claude-agents';

/** Valid tab identifiers for the Settings dialog. Extension tabs are allowed as arbitrary strings. */
export type SettingsTab = BuiltInSettingsTab | (string & {});

// ---------------------------------------------------------------------------
// Slice interface
// ---------------------------------------------------------------------------

export interface PanelsSlice {
  /**
   * Settings dialog open flag. Deep-linking to a *tab* is not a store concern —
   * the Settings dialog reads its active tab from `?settings=<tab>`, so callers
   * that want a specific tab use `useSettingsDeepLink().open(tab)`.
   */
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;

  tasksOpen: boolean;
  setTasksOpen: (open: boolean) => void;
  tasksAgentFilter: string | null;
  setTasksAgentFilter: (id: string | null) => void;
  tasksEditScheduleId: string | null;
  setTasksEditScheduleId: (id: string | null) => void;
  /** Open the Tasks dialog pre-filtered to a specific agent. */
  openTasksForAgent: (agentId: string) => void;
  /** Open the Tasks dialog in edit mode for a specific schedule. */
  openTasksToEdit: (scheduleId: string) => void;

  /**
   * The profile drawer's store half. Its URL half is `?profile=<member id>`,
   * and `DialogHost` opens the drawer on either — the same dual signal Settings
   * and Tasks carry (DOR-839).
   */
  profileOpen: boolean;
  setProfileOpen: (open: boolean) => void;
  /**
   * Whose profile the drawer is showing, in roster ids.
   */
  profileMemberId: string | null;

  profilePage: string | null;
  /** Push a page of the open profile, or go back to its root with `null`. */
  setProfilePage: (page: string | null) => void;
  /** Open the drawer on one identity — the only way it opens meaningfully. */
  openProfileForMember: (memberId: string, page?: string) => void;

  relayOpen: boolean;
  setRelayOpen: (open: boolean) => void;
  restartOverlayOpen: boolean;
  setRestartOverlayOpen: (open: boolean) => void;
  pickerOpen: boolean;
  setPickerOpen: (open: boolean) => void;

  /** The Shape switcher dialog — pick/apply an installed Shape (DOR-355). */
  shapeSwitcherOpen: boolean;
  setShapeSwitcherOpen: (open: boolean) => void;
  /**
   * The Shape to highlight when the switcher opens, or `null` for a plain open.
   * Set by the install toast / installed-list "Apply…" affordances so the user
   * lands on the exact Shape they meant, not a generic list. Cleared on close.
   */
  shapeSwitcherFocus: string | null;
  /** Open the switcher with a specific Shape's card highlighted (an Apply affordance). */
  openShapeSwitcherToShape: (name: string) => void;

  /**
   * Session-local suppression of the full-screen onboarding overlay. Set true
   * when the user finishes or skips the flow so the overlay hides immediately
   * (optimistic, ahead of the server config round-trip); reset to false by the
   * "Replay setup" affordance so the flow reopens in the same session. Never
   * persisted — a refresh reverts to the authoritative config signal.
   */
  onboardingHiddenForSession: boolean;
  setOnboardingHiddenForSession: (hidden: boolean) => void;

  /**
   * True once the moments rail has opened its one modal for this page life. Two
   * one-time modals in a single sitting is an interrogation, and the second gets
   * dismissed unread — so the first to open spends the launch.
   *
   * Never persisted, and deliberately not a record of WHICH moment was shown: a
   * reload is a new launch, and every moment's eligibility is a real state field
   * it already owns, so nothing is lost by waiting for the next one.
   */
  momentShownThisLaunch: boolean;
  /** Record that the rail has spent this launch's one moment. One-way. */
  markMomentShown: () => void;

  globalPaletteOpen: boolean;
  setGlobalPaletteOpen: (open: boolean) => void;
  toggleGlobalPalette: () => void;
  globalPaletteInitialSearch: string | null;
  openGlobalPaletteWithSearch: (text: string) => void;
  clearGlobalPaletteInitialSearch: () => void;

  /**
   * The message-search box — the second search surface (spec `message-search`
   * §8). ⌘K finds things by what they are CALLED; this finds them by what was
   * SAID in them, and the two stay apart deliberately: Slack keeps ⌘K and ⌘F
   * separate, and the one product that merged them is the cautionary example.
   */
  messageSearchOpen: boolean;
  /**
   * Words the box should open holding, or `null` to open empty.
   *
   * Set by ⌘K's hand-off row, which carries across whatever was typed there so
   * nobody types it twice. Cleared when the box closes — a search box that
   * reopened holding last week's question would be answering nobody.
   */
  messageSearchQuery: string | null;
  setMessageSearchOpen: (open: boolean) => void;
  toggleMessageSearch: () => void;
  /** Open the box with words already in it. */
  openMessageSearch: (query: string) => void;

  shortcutsPanelOpen: boolean;
  setShortcutsPanelOpen: (open: boolean) => void;
  toggleShortcutsPanel: () => void;

  /**
   * The Control Center flyout — the one top-level place to see and change the
   * fleet's power posture (spec `full-power-defaults`, D7). Transient like every
   * flag here: a refresh closes it.
   *
   * This flag is also the open-seam the full-power consent door wires its
   * "Customize…" link to (task 2.1): a caller anywhere flips it to open the
   * flyout, exactly as the command palette and the keyboard shortcut do.
   */
  controlCenterOpen: boolean;
  setControlCenterOpen: (open: boolean) => void;
  toggleControlCenter: () => void;
  /**
   * A row the Control Center should bring into view and focus once it opens,
   * or `null`. Set by {@link openControlCenterAt}; the row clears it when it
   * has taken focus, and closing the Control Center clears it (DOR-3441).
   */
  controlCenterFocus: ControlCenterRow | null;
  /** Open the Control Center with one row in view and focused. */
  openControlCenterAt: (row: ControlCenterRow) => void;
  /** Clear {@link controlCenterFocus} once the row has taken focus. */
  clearControlCenterFocus: () => void;

  /**
   * The Remote Access dialog — the full one, with setup, the auth token and the
   * custom domain.
   *
   * It lived as `useState` inside `SettingsDialog` until DOR-1743, which is why
   * only Settings could open it. Four doors flip this flag now: Settings'
   * sidebar action, the Control Center's Remote-access row (when nothing is set
   * up yet, and again from a failure's "Fix…"), the beacon's "Manage…", and the
   * sidebar promo.
   */
  remoteAccessOpen: boolean;
  setRemoteAccessOpen: (open: boolean) => void;

  /**
   * The beacon's flyout — the link, the QR code and an off switch, one click
   * from the top bar while remote access is on.
   *
   * A store flag rather than the popover's own state so ⌘K's "Show QR code" can
   * open it, exactly as the Control Center's glyph works.
   */
  remoteAccessBeaconOpen: boolean;
  setRemoteAccessBeaconOpen: (open: boolean) => void;
}

// ---------------------------------------------------------------------------
// Slice creator
// ---------------------------------------------------------------------------

/** Creates the panels slice (all transient dialog/panel open-state). */
export const createPanelsSlice: StateCreator<
  AppState,
  [['zustand/devtools', never]],
  [],
  PanelsSlice
> = (set) => ({
  settingsOpen: false,
  setSettingsOpen: (open) => set({ settingsOpen: open }),

  tasksOpen: false,
  setTasksOpen: (open) =>
    set(
      open
        ? { tasksOpen: true }
        : { tasksOpen: false, tasksAgentFilter: null, tasksEditScheduleId: null }
    ),
  tasksAgentFilter: null,
  setTasksAgentFilter: (id) => set({ tasksAgentFilter: id }),
  tasksEditScheduleId: null,
  setTasksEditScheduleId: (id) => set({ tasksEditScheduleId: id }),
  openTasksForAgent: (agentId) =>
    set({ tasksOpen: true, tasksAgentFilter: agentId, tasksEditScheduleId: null }),
  openTasksToEdit: (scheduleId) =>
    set({ tasksOpen: true, tasksEditScheduleId: scheduleId, tasksAgentFilter: null }),

  profileOpen: false,
  // Closing drops the subject with it: a drawer that reopened on whoever was in
  // it last would be showing a stale answer to a question nobody asked.
  setProfileOpen: (open) =>
    set(
      open
        ? { profileOpen: true }
        : { profileOpen: false, profileMemberId: null, profilePage: null }
    ),
  profileMemberId: null,
  profilePage: null,
  setProfilePage: (page) => set({ profilePage: page }),
  openProfileForMember: (memberId, page) =>
    set({ profileOpen: true, profileMemberId: memberId, profilePage: page ?? null }),

  relayOpen: false,
  setRelayOpen: (open) => set({ relayOpen: open }),
  restartOverlayOpen: false,
  setRestartOverlayOpen: (open) => set({ restartOverlayOpen: open }),
  pickerOpen: false,
  setPickerOpen: (open) => set({ pickerOpen: open }),
  shapeSwitcherOpen: false,
  setShapeSwitcherOpen: (open) =>
    set(
      open ? { shapeSwitcherOpen: true } : { shapeSwitcherOpen: false, shapeSwitcherFocus: null }
    ),
  shapeSwitcherFocus: null,
  openShapeSwitcherToShape: (name) => set({ shapeSwitcherOpen: true, shapeSwitcherFocus: name }),

  onboardingHiddenForSession: false,
  setOnboardingHiddenForSession: (hidden) => set({ onboardingHiddenForSession: hidden }),

  momentShownThisLaunch: false,
  markMomentShown: () => set({ momentShownThisLaunch: true }),

  globalPaletteOpen: false,
  setGlobalPaletteOpen: (open) => set({ globalPaletteOpen: open }),
  toggleGlobalPalette: () => set((s) => ({ globalPaletteOpen: !s.globalPaletteOpen })),
  globalPaletteInitialSearch: null,
  openGlobalPaletteWithSearch: (text) =>
    set({ globalPaletteOpen: true, globalPaletteInitialSearch: text }),
  clearGlobalPaletteInitialSearch: () => set({ globalPaletteInitialSearch: null }),

  messageSearchOpen: false,
  messageSearchQuery: null,
  // Closing drops the query with it, the same way `setProfileOpen` drops its
  // subject: the box is a question somebody asked once, not a setting.
  setMessageSearchOpen: (open) =>
    set(
      open ? { messageSearchOpen: true } : { messageSearchOpen: false, messageSearchQuery: null }
    ),
  toggleMessageSearch: () =>
    set((s) =>
      s.messageSearchOpen
        ? { messageSearchOpen: false, messageSearchQuery: null }
        : { messageSearchOpen: true }
    ),
  openMessageSearch: (query) => set({ messageSearchOpen: true, messageSearchQuery: query }),

  shortcutsPanelOpen: false,
  setShortcutsPanelOpen: (open) => set({ shortcutsPanelOpen: open }),
  toggleShortcutsPanel: () => set((s) => ({ shortcutsPanelOpen: !s.shortcutsPanelOpen })),

  controlCenterOpen: false,
  // Closing drops any focus request, so a row never shown can't take focus later.
  setControlCenterOpen: (open) =>
    set(
      open ? { controlCenterOpen: true } : { controlCenterOpen: false, controlCenterFocus: null }
    ),
  toggleControlCenter: () =>
    set((s) =>
      s.controlCenterOpen
        ? { controlCenterOpen: false, controlCenterFocus: null }
        : { controlCenterOpen: true }
    ),
  controlCenterFocus: null,
  openControlCenterAt: (row) => set({ controlCenterOpen: true, controlCenterFocus: row }),
  clearControlCenterFocus: () => set({ controlCenterFocus: null }),

  remoteAccessOpen: false,
  setRemoteAccessOpen: (open) => set({ remoteAccessOpen: open }),

  remoteAccessBeaconOpen: false,
  setRemoteAccessBeaconOpen: (open) => set({ remoteAccessBeaconOpen: open }),
});
