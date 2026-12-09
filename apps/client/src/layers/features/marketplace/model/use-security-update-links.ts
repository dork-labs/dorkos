/**
 * What the Installed view takes from the background update check (DOR-3069):
 * the security fixes a person skipped, so a row can offer "Update anyway",
 * and the `update` link the Inbox's security-fix card opens, so its Update…
 * lands on that row's own confirm.
 *
 * @module features/marketplace/model/use-security-update-links
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { InstalledPackage } from '@dorkos/shared/marketplace-schemas';
import { useUpdateNotices } from '@/layers/entities/marketplace';
import { useSafeNavigate, useSafeSearch } from '@/layers/shared/model';

/** Per installation path, the newest security fix the person skipped. */
export function useSkippedSecurityFixes(): ReadonlyMap<string, string> {
  const { data } = useUpdateNotices();
  return useMemo(
    () =>
      new Map(
        (data?.skipped ?? []).flatMap((notice) =>
          notice.installPath ? [[notice.installPath, notice.skippedFix] as const] : []
        )
      ),
    [data]
  );
}

/** The `update` link the Inbox opened, and how to spend it, from the URL. */
export function useUpdateLink(): { target: string | undefined; spend: () => void } {
  // Safe outside a router: the Dev Playground draws this view on its own.
  const navigate = useSafeNavigate();
  const search = useSafeSearch();
  const target = typeof search.update === 'string' ? search.update : undefined;
  const spend = useCallback(() => {
    void navigate?.({
      search: (prev) => ({ ...(prev as Record<string, unknown>), update: undefined }) as never,
      replace: true,
    });
  }, [navigate]);
  return { target, spend };
}

/**
 * Open the update a link names, once the list and its checks have loaded,
 * then spend the link, so Back or a refresh never opens it again. A link
 * naming an installation that is gone, or one with nothing to update, is
 * spent without opening anything.
 *
 * @param link - The installation the link names, and how to spend it.
 * @param installed - The installations in view, once loaded.
 * @param ready - The update checks have answered.
 * @param open - Start the update of one installation, as its row's button does.
 */
export function useUpdateFromLink(
  link: { target: string | undefined; spend: () => void },
  installed: readonly InstalledPackage[] | undefined,
  ready: boolean,
  open: (installation: InstalledPackage) => void
): void {
  const { target, spend } = link;
  // One link opens one update, even when an effect runs twice (StrictMode) or
  // the URL hasn't caught up with the spend yet.
  const opened = useRef<string | undefined>(undefined);
  useEffect(() => {
    // A spent link frees the guard, so the same card's Update… opens again later.
    if (!target) {
      opened.current = undefined;
      return;
    }
    if (!installed || !ready || opened.current === target) return;
    opened.current = target;
    const installation = installed.find((pkg) => pkg.installPath === target);
    if (installation) open(installation);
    spend();
  }, [target, installed, ready, open, spend]);
}
