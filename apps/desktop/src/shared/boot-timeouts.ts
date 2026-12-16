/**
 * Boot-timeout constants shared by the desktop shell's parent process and the
 * server child it spawns.
 *
 * The parent judges the start (`main/startup-watchdog/`): it waits while the
 * child keeps talking, and gives up on silence or at an overall cap. The child
 * only polls its own health endpoint, and cannot judge a hang: while the server
 * runs synchronous database work its event loop is blocked, and so are its
 * timers.
 *
 * This module is dependency-free on purpose: `server-entry.ts` is bundled as a
 * separate child-process entry (esbuild, see `scripts/build-server.ts`), so
 * anything it imports must inline cleanly with no external dependency.
 *
 * @module shared/boot-timeouts
 */

/**
 * How long the parent lets a starting child go without a word.
 *
 * A booting server beats every 5 s (`booting`), and says when a data update
 * starts and ends (`migrating`, `migrated`); each one resets this window.
 * Between `migrating` and `migrated` this window is suspended: the update has
 * its own, much shorter one ({@link MIGRATION_LIVENESS_MS}), and the cap below
 * still applies. Any other synchronous stretch the server cannot beat through has to
 * fit inside it, which is why this is minutes, not seconds: QA measured one of
 * 64 s right after the database opened on a 6.6 GB install, outside the update,
 * and it grows with the database, so ten minutes leaves room for one several
 * times that size. A child that never says anything (an old or broken one)
 * still fails here.
 */
export const STARTUP_SILENCE_MS = 10 * 60_000;

/**
 * The most time a start gets, from spawn, however much the child talks.
 *
 * QA measured a 6.8 GB install taking about 3.5 minutes to open its port with
 * no data update at all, and one migration there took 3-6 minutes more. The
 * parent enforces this; the child polls its health endpoint for as long, so its
 * own give-up never comes first. Generous, because a start stopped early has to
 * begin again from the top at the next launch.
 */
export const STARTUP_TIMEOUT_MS = 30 * 60_000;

/**
 * The parent's wait for the next word from a data update: every step and every
 * heartbeat (sent each 5 s from the server's main thread while a worker does
 * the update) restarts it. Silence this long means the server stopped
 * responding, so the parent kills it (`main/data-update/watch.ts`). Armed only
 * once the child says a worker has the update: one on the main thread sends no
 * heartbeats, and only {@link STARTUP_TIMEOUT_MS} holds it.
 */
export const MIGRATION_LIVENESS_MS = 60_000;
