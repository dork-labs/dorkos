import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw } from 'lucide-react';

import { getAppOutdated, subscribeAppOutdated } from '@/layers/shared/lib';
import { Banner, Button } from '@/layers/shared/ui';

/** An open modal (a dialog, a sheet, an alert), as Radix marks one. */
const OPEN_MODAL = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

/**
 * The topmost open modal, or `null`, kept current while `watching`.
 *
 * A Radix modal hides everything outside itself from screen readers and keeps
 * focus inside, so a bar outside it can be seen but not reached.
 */
function useTopModal(watching: boolean): Element | null {
  const [modal, setModal] = useState<Element | null>(null);
  useEffect(() => {
    if (!watching) return;
    const read = () => setModal([...document.querySelectorAll(OPEN_MODAL)].at(-1) ?? null);
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-state'],
    });
    return () => observer.disconnect();
  }, [watching]);
  return watching ? modal : null;
}

/**
 * Says this tab is older than DorkOS and offers the reload (DOR-5515).
 *
 * While it shows, the window's `fetch` holds every change unsent
 * (`shared/lib/app-version-guard`), so nothing is saved from old code. It asks
 * rather than reloading on its own, because the page can't tell whether
 * something typed and unsaved would be lost. Fixed to the top and mounted at
 * the app root, outside the router, so it shows over every screen; while a
 * modal is open it moves to the foot of that modal instead, where focus and
 * screen readers can reach it. Not dismissible: the held changes wait for it.
 *
 * @param reload - Load the page afresh; the browser's own reload by default.
 */
export function AppOutdatedBar({
  reload = () => window.location.reload(),
}: {
  reload?: () => void;
}) {
  const outdated = useSyncExternalStore(subscribeAppOutdated, getAppOutdated, getAppOutdated);
  const modal = useTopModal(outdated);
  if (!outdated) return null;
  const bar = (
    <div
      className={modal ? 'sticky bottom-0 z-10' : 'fixed inset-x-0 top-0 z-[100]'}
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
  return modal ? createPortal(bar, modal) : bar;
}
