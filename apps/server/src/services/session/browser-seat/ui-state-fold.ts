/**
 * The optimistic fold `control_ui` makes into a session's window snapshot, so a
 * same-turn `get_ui_state` reflects a command that just ran (spec
 * `canvas-agent-seat` §5). Moved out of `ui-control.ts`; no space-side code.
 *
 * @module services/session/browser-seat/ui-state-fold
 */
import type { UiState, UiCommand } from '@dorkos/shared/types';
import { DEFAULT_UI_STATE } from './ui-state-report.js';

/** Deep clone of {@link DEFAULT_UI_STATE} — the seed when a session has no prior snapshot. */
export function cloneDefaultUiState(): UiState {
  return structuredClone(DEFAULT_UI_STATE);
}

/**
 * Fold a validated {@link UiCommand}'s deterministic effect into a UI-state
 * snapshot, returning a new state. Mirrors the client dispatcher's state writes
 * (`ui-action-dispatcher`) for the commands that change persistent UI state;
 * commands with no lasting state effect (toast, theme, scroll, command palette)
 * return the state unchanged.
 *
 * This is a best-effort projection of PANELS, the sidebar and the agent — the
 * three things the client still owns. The canvas is not among them: it is a
 * table on the server, and `get_ui_state` reads it rather than guessing.
 *
 * @param state - The current UI-state snapshot.
 * @param command - The validated command to apply.
 * @returns The folded snapshot.
 */
export function applyUiCommandToState(state: UiState, command: UiCommand): UiState {
  switch (command.action) {
    case 'open_panel':
      return { ...state, panels: { ...state.panels, [command.panel]: true } };
    case 'close_panel':
      return { ...state, panels: { ...state.panels, [command.panel]: false } };
    case 'toggle_panel':
      return {
        ...state,
        panels: { ...state.panels, [command.panel]: !state.panels[command.panel] },
      };
    case 'open_sidebar':
      return { ...state, sidebar: { ...state.sidebar, open: true } };
    case 'close_sidebar':
      return { ...state, sidebar: { ...state.sidebar, open: false } };
    case 'open_terminal':
      // The terminal is a right-panel tab, not a canvas document; it has no
      // canvas contentType. There is no server-projected panel/tab field beyond
      // canvas today, so the deterministic effect is a no-op on this snapshot —
      // the client reveals and focuses the Terminal tab (best-effort, web-only).
      return state;
    case 'switch_agent':
      return { ...state, agent: { ...state.agent, cwd: command.cwd } };
    default:
      // show_toast, set_theme, scroll_to_message, open_command_palette,
      // celebrate, open_pip, close_pip — and every CANVAS verb. The canvas arms
      // were removed here when the canvas moved to the server (spec
      // `canvas-agent-seat` §1.7): they existed to keep one nullable
      // `contentType` plausible for a surface that has held twelve documents
      // since DOR-219, and `get_ui_state` now reads the real table instead.
      return state;
  }
}
