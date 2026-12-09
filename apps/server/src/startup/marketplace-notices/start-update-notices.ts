/**
 * Start the background marketplace update check (DOR-3069, DOR-3829): about
 * ten minutes after boot, then every six hours, each wait jittered so linked
 * computers never reach the same marketplace in step. It runs only where
 * DorkOS's own update check runs (a person's own computer, not a dev build,
 * not with telemetry or update checks turned off in the environment), and
 * reaches no marketplace while `marketplace.updateNotices` is `off`.
 *
 * @module startup/marketplace-notices/start-update-notices
 */
import { USER_CONFIG_DEFAULTS } from '@dorkos/shared/config-schema';
import { logger, logError } from '../../lib/logger.js';
import { configManager } from '../../services/core/config-manager.js';
import { jitteredDelay, scheduleJittered } from '../../lib/jittered-schedule.js';
import { checksRegistry } from '../../services/core/update-checker.js';
import { notify } from '../../services/notifications/notification-service.js';
import type { MarketplaceMcpDeps } from '../../services/marketplace-mcp/marketplace-mcp-tools.js';
import {
  runUpdateNoticeCheck,
  type UpdateNoticeDeps,
  type UpdateNoticeMode,
} from '../../services/marketplace/update-notices/update-notices.js';

/** The person's `marketplace.updateNotices`, read fresh on every call. */
export function updateNoticeMode(): UpdateNoticeMode {
  return (
    configManager.get('marketplace')?.updateNotices ??
    USER_CONFIG_DEFAULTS.marketplace.updateNotices
  );
}

/** The average time between checks. */
export const UPDATE_NOTICE_PERIOD_MS = 6 * 60 * 60 * 1000;

/** The average wait before the first check, so boot is never slowed by it. */
export const FIRST_UPDATE_NOTICE_MS = 10 * 60 * 1000;

/**
 * Off for the 0.148.0 release: the check ships with its Inbox card, skip and
 * Settings row (#5310), and is turned on in the release after it, on its own.
 */
export const UPDATE_NOTICES_RUN = false;

/**
 * The deps every notices caller shares, from the marketplace's own.
 *
 * @param marketplace - The marketplace deps the server built.
 */
export function updateNoticeDeps(marketplace: MarketplaceMcpDeps): UpdateNoticeDeps {
  return {
    dorkHome: marketplace.dorkHome,
    ...(marketplace.listAgentScopes && { listAgentScopes: marketplace.listAgentScopes }),
    updateFlow: marketplace.updateFlow,
    mode: updateNoticeMode,
    raise: (kind, payload) => void notify(kind, payload),
    logger,
  };
}

/**
 * Start the checks, or do nothing where update checks are off.
 *
 * @param marketplace - The marketplace deps, or `undefined` when it didn't start.
 * @returns What stops them, or `undefined` when none were started.
 */
export function startUpdateNotices(
  marketplace: MarketplaceMcpDeps | undefined
): { stop(): void } | undefined {
  if (!UPDATE_NOTICES_RUN || !marketplace || !checksRegistry()) return undefined;
  const deps = updateNoticeDeps(marketplace);
  const check = () =>
    runUpdateNoticeCheck(deps).catch((error: unknown) => {
      logger.warn('[Marketplace] Background update check failed', logError(error));
    });
  let schedule: { stop(): void } | undefined;
  const first = setTimeout(() => {
    void check();
    schedule = scheduleJittered(check, UPDATE_NOTICE_PERIOD_MS);
  }, jitteredDelay(FIRST_UPDATE_NOTICE_MS));
  first.unref?.();
  return {
    stop() {
      clearTimeout(first);
      schedule?.stop();
    },
  };
}
