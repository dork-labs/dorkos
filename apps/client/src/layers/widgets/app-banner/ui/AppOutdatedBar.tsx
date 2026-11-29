import { useEffect, useReducer, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw } from 'lucide-react';

import { getAppOutdated, subscribeAppOutdated } from '@/layers/shared/lib';
import { Banner, Button } from '@/layers/shared/ui';

/** The words, said once wherever they show. */
const MESSAGE = 'DorkOS was updated. Reload this tab before you save anything.';

/** An open Radix dialog, sheet or alert, or a popover, which carries the same marks. */
const OPEN_DIALOG = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

/**
 * The topmost open modal, or `null`. A popover also reads as an open dialog,
 * but it traps nothing, so anything inside a Radix popper is skipped.
 */
function topModal(): Element | null {
  const open = [...document.querySelectorAll(OPEN_DIALOG)].filter(
    (el) => el.closest('[data-radix-popper-content-wrapper]') === null
  );
  return open.at(-1) ?? null;
}

/**
 * Where the words were announced: the top bar, or the modal open at that
 * moment. Decided once, when the page turns outdated, so a copy that moves
 * later is never a second announcement.
 */
let announcedIn: Element | 'top' | null = null;
subscribeAppOutdated(() => {
  announcedIn = getAppOutdated() ? (announcedIn ?? topModal() ?? 'top') : null;
});

/** Re-render whenever a dialog opens or closes, while `watching`. */
function useDialogChanges(watching: boolean): void {
  const [, changed] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!watching) return;
    const observer = new MutationObserver(changed);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-state'],
    });
    return () => observer.disconnect();
  }, [watching]);
}

/**
 * Says this tab is older than DorkOS and offers the reload (DOR-5515).
 *
 * While it shows, the window's `fetch` holds every change unsent
 * (`shared/lib/app-version-guard`), so nothing is saved from old code. It asks
 * rather than reloading on its own, because the page can't tell whether
 * something typed and unsaved would be lost. Fixed to the top and mounted at
 * the app root, outside the router, so it shows over every screen. A modal
 * hides everything outside itself from screen readers and keeps focus inside,
 * so while one is open a plain copy with the Reload button sits at its foot.
 * The words are announced once: by the bar, or by the first copy when a modal
 * was already open. Not dismissible: the held changes wait for it.
 *
 * @param reload - Load the page afresh; the browser's own reload by default.
 */
export function AppOutdatedBar({
  reload = () => window.location.reload(),
}: {
  reload?: () => void;
}) {
  const outdated = useSyncExternalStore(subscribeAppOutdated, getAppOutdated, getAppOutdated);
  useDialogChanges(outdated);
  if (!outdated) return null;
  const modal = topModal();

  const button = (
    <Button size="sm" onClick={reload}>
      Reload
    </Button>
  );
  return (
    <>
      <div className="fixed inset-x-0 top-0 z-[100]" data-testid="app-outdated-bar">
        <Banner
          variant="critical"
          icon={RefreshCw}
          role={announcedIn === 'top' ? 'alert' : 'status'}
          actions={button}
        >
          {MESSAGE}
        </Banner>
      </div>
      {modal &&
        createPortal(
          <div
            role={announcedIn === modal ? 'alert' : undefined}
            className="bg-background sticky bottom-0 z-10 flex flex-wrap items-center gap-2 border-t px-4 py-2 text-sm"
            data-testid="app-outdated-in-dialog"
          >
            <RefreshCw
              className="text-status-error-fg size-(--size-icon-sm) shrink-0"
              aria-hidden
            />
            <span className="flex-1">{MESSAGE}</span>
            {button}
          </div>,
          modal
        )}
    </>
  );
}
