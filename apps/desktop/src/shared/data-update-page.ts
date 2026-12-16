/**
 * The start-up window ("Updating your data", or "Starting DorkOS"), and
 * therefore files the build has to package.
 *
 * A data update after an install can take minutes, a big install's start can
 * too, and the app has no window until the server is up. The shell shows its
 * own small window meanwhile, from a local file with its own preload; it
 * becomes the failure screen if the start fails, and gives way to the app's
 * window once the server is ready.
 *
 * One set of constants, three consumers: `src/main/data-update/` opens the
 * window and answers its preload, `src/preload/data-update.ts` drives the page,
 * and `electron.vite.config.ts` emits the page and its icon beside the compiled
 * main process and builds the preload beside the app's own.
 *
 * @module shared/data-update-page
 */

/** Name of the page, in {@link DATA_UPDATE_PAGE_SOURCE_DIR} and beside the compiled main process. */
export const DATA_UPDATE_PAGE_FILE = 'data-update.html';

/**
 * Directory the page is authored in, relative to `apps/desktop/`.
 *
 * @public Read by electron.vite.config.ts at build; knip's electron-vite plugin loads that config but never follows its imports.
 */
export const DATA_UPDATE_PAGE_SOURCE_DIR = 'src/main/data-update';

/**
 * The app icon the page shows, emitted beside the page from `build/icon.svg`.
 *
 * @public Read by electron.vite.config.ts at build; knip's electron-vite plugin loads that config but never follows its imports.
 */
export const DATA_UPDATE_ICON_FILE = 'data-update-icon.svg';

/** Name of the window's preload, beside the app's own in `dist/preload/`. */
export const DATA_UPDATE_PRELOAD_FILE = 'data-update.js';

/** The preload asks the shell what to show (once, when the page loads). */
export const DATA_UPDATE_GET_VIEW_CHANNEL = 'data-update:get-view';

/** The shell pushes what to show whenever it changes. */
export const DATA_UPDATE_VIEW_CHANNEL = 'data-update:view';

/** The failed screen's "Try again". */
export const DATA_UPDATE_TRY_AGAIN_CHANNEL = 'data-update:try-again';

/** The failed screen's "Copy details". */
export const DATA_UPDATE_COPY_DETAILS_CHANNEL = 'data-update:copy-details';

/** The failed screen's "Quit". */
export const DATA_UPDATE_QUIT_CHANNEL = 'data-update:quit';

/**
 * The start's four steps, in order, as the window names them; the title above
 * already says "your data". The server numbers its steps the same way
 * (`DATA_UPDATE_STEPS` in `apps/server/src/startup/boot-watch/migration-phase.ts`).
 * The last two are the server's own start, which every start runs, update or not.
 */
export const DATA_UPDATE_STEP_NAMES = [
  'Backing up',
  'Updating',
  'Checking open chats',
  'Starting DorkOS',
] as const;

/**
 * What kind of start the window follows: one that updates the data, a new
 * install's first start (`setup`, which sets the data up), or one with no data
 * update at all (`start`). Until the server says, a start is a `start`.
 */
export type StartKind = 'update' | 'setup' | 'start';

/**
 * What the window shows. `step` and `total` are `null` until the server has
 * said them (a start with no update names its step but never a count);
 * `openedAt` is when the window opened, which the elapsed time counts from and
 * which a "Try again" keeps.
 */
export type DataUpdateView =
  | {
      state: 'running';
      kind: StartKind;
      openedAt: number;
      step: number | null;
      total: number | null;
    }
  | {
      state: 'failed';
      kind: StartKind;
      openedAt: number;
      step: number | null;
      total: number | null;
      /** Why it stopped: picks the notice ("stopped responding", "took too long"). */
      cause: 'error' | 'stalled' | 'too-long';
      /** The data was already updated or set up (a stop in step 3 or 4). */
      changed: boolean;
      /** The server's own words. The page shows the first line; Copy details all of it. */
      error: string;
      /**
       * The migration it stopped in, when the stop came inside one. For
       * support: Copy details carries it, the page never shows it.
       */
      migration?: DataUpdateMigration;
    };

/** One migration's place among the pending ones: "Migration 12 of 40 (0042_agent_ids)". */
export interface DataUpdateMigration {
  /** 1-based among the pending migrations. */
  index: number;
  /** How many were pending. */
  total: number;
  /** Its journal tag. */
  tag: string;
}

/**
 * The failed screen's title, which Copy details also starts with. Once the data
 * is updated, or when no update ran, it was the start that failed.
 *
 * @param view - The failed screen's kind of start, and whether the data changed.
 */
export function failedTitle(view: { kind: StartKind; changed: boolean }): string {
  if (view.changed || view.kind === 'start') return 'Couldn’t start DorkOS';
  return view.kind === 'setup' ? 'Couldn’t set up your data' : 'Couldn’t update your data';
}
