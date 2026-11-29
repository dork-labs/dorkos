import { useSyncExternalStore } from 'react';
import { RefreshCw } from 'lucide-react';

import { getAppOutdated, subscribeAppOutdated } from '@/layers/shared/lib';
import { Banner, Button } from '@/layers/shared/ui';

/**
 * Says this tab is older than DorkOS and offers the reload (DOR-5515).
 *
 * While it shows, the window's `fetch` holds every change unsent
 * (`shared/lib/app-version-guard`), so nothing is saved from old code. It asks
 * rather than reloading on its own, because the page can't tell whether
 * something typed and unsaved would be lost. Fixed to the top and mounted at
 * the app root, outside the router, so it shows over every screen and stays
 * clickable over a modal. Not
 * dismissible: the held changes wait for it.
 *
 * @param reload - Load the page afresh; the browser's own reload by default.
 */
export function AppOutdatedBar({
  reload = () => window.location.reload(),
}: {
  reload?: () => void;
}) {
  const outdated = useSyncExternalStore(subscribeAppOutdated, getAppOutdated, getAppOutdated);
  if (!outdated) return null;
  return (
    // `pointer-events-auto`: an open modal turns pointer events off outside itself, and
    // Reload must still work over one.
    <div
      className="pointer-events-auto fixed inset-x-0 top-0 z-[100]"
      data-testid="app-outdated-bar"
    >
      <Banner
        variant="critical"
        icon={RefreshCw}
        actions={
          <Button size="sm" onClick={reload}>
            Reload
          </Button>
        }
      >
        DorkOS was updated. Reload this tab before you save anything.
      </Banner>
    </div>
  );
}
