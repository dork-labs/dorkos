import { vi } from 'vitest';

/**
 * The mock `app.dock` (macOS): the Dock menu and the badge the tray mirrors.
 * Kept beside `electron-mock.ts`, which spreads it into the mock `app`.
 */
export function makeMockDock() {
  return {
    setMenu: vi.fn<(menu: unknown) => void>(),
    setBadge: vi.fn<(text: string) => void>(),
  };
}
