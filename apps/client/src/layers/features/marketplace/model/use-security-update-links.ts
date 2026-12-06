/**
 * What the Installed view takes from the background update check (DOR-3069):
 * the security fixes a person skipped, so a row can offer "Update anyway",
 * and the `update` link the Inbox's security-fix card opens, so its Update…
 * lands on that row's own confirm.
 *
 * @module features/marketplace/model/use-security-update-links
 */
import { useEffect, useMemo } from 'react';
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

/**
 * Open the update the `update` link names, once the list and its checks have
 * loaded, then spend the link, so Back or a refresh never opens it again. A
 * link naming an installation that is gone, or one with nothing to update,
 * is spent without opening anything.
 *
 * @param installed - The installations in view, once loaded.
 * @param ready - The update checks have answered.
 * @param open - Start the update of one installation, as its row's button does.
 */
export function useUpdateFromLink(
  installed: readonly InstalledPackage[] | undefined,
  ready: boolean,
  open: (installation: InstalledPackage) => void
): void {
  // Safe outside a router: the Dev Playground draws this view on its own.
  const navigate = useSafeNavigate();
  const search = useSafeSearch();
  const target = typeof search.update === 'string' ? search.update : undefined;
  useEffect(() => {
    if (!target || !installed || !ready || !navigate) return;
    const installation = installed.find((pkg) => pkg.installPath === target);
    if (installation) open(installation);
    void navigate({
      search: (prev) => ({ ...(prev as Record<string, unknown>), update: undefined }) as never,
      replace: true,
    });
  }, [target, installed, ready, open, navigate]);
}
