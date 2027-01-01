/**
 * Finding what to print, and naming its frame to the desktop shell.
 *
 * Whatever can be printed marks itself with `data-print-source` once it has
 * drawn: a frame when its page loads, a doc or widget when it is on screen.
 *
 * @module features/save-pdf/lib/print-source
 */

/** The right panel's body (`RIGHT_PANEL_PANEL_ID` in `features/right-panel`). */
const PANEL_BODY_ID = 'right-panel-content';

/** The open tab's printable element, or `null` while it loads or after it failed. */
export function findPrintSource(): HTMLElement | null {
  return (
    document.getElementById(PANEL_BODY_ID)?.querySelector<HTMLElement>('[data-print-source]') ??
    null
  );
}

/**
 * Where a frame sits in this window, the way the desktop shell counts frames.
 *
 * @param frame - The frame to print.
 * @returns Its place and the count, or `null` when the window doesn't list it.
 */
export function placeOfFrame(
  frame: HTMLIFrameElement
): { frameIndex: number; frameCount: number } | null {
  const { frames } = window;
  for (let index = 0; index < frames.length; index++) {
    if (frames[index] === frame.contentWindow) {
      return { frameIndex: index, frameCount: frames.length };
    }
  }
  return null;
}
