/**
 * The save itself: pick or draw the frame, hand it to the desktop shell, and
 * say how it went.
 *
 * @module features/save-pdf/lib/save-pdf
 */
import { toast } from 'sonner';
import { cloneInto, drawLightCopy, type LightCopy } from './light-copy';
import { findPrintSource, placeOfFrame } from './print-source';

/** How long a save runs before it says so, so a quick one never flashes it. */
const SAVING_LINE_DELAY_MS = 1_000;

/** What a save would put in the file. */
export interface SavePdfTarget {
  /** The tab's title, which becomes the file name. */
  title: string;
  /** The doc's text, when the tab is a doc. */
  markdown?: string;
  /** Whether it can't be saved yet: a room doc's edits stay in its editor until kept. */
  isEditing?: boolean;
}

/** Whether this window can save a PDF at all: only the desktop app can. */
export function canSavePdf(): boolean {
  return typeof window !== 'undefined' && typeof window.electronAPI?.savePdf === 'function';
}

/** The file manager's name on this computer. */
function revealLabel(): string {
  if (window.electronAPI?.platform === 'darwin') return 'Reveal in Finder';
  if (window.electronAPI?.platform === 'win32') return 'Reveal in File Explorer';
  return 'Show in file manager';
}

/** Draw the light copy a doc or widget prints from. */
async function drawCopy(source: HTMLElement, target: SavePdfTarget): Promise<LightCopy> {
  const { markdown } = target;
  if (markdown === undefined) return drawLightCopy(cloneInto(source));
  // Loaded on demand: the editor is heavy, and a doc on screen has it already.
  const { loadPrintDoc } = await import('@/layers/features/canvas');
  const { drawDoc, docProgress } = await loadPrintDoc();
  return drawLightCopy((body) => drawDoc(body, markdown), docProgress);
}

async function printTarget(target: SavePdfTarget) {
  const source = findPrintSource();
  if (!source) return { status: 'failed' as const };
  const isFrame = source instanceof HTMLIFrameElement;
  const copy = isFrame ? null : await drawCopy(source, target);
  try {
    const place = placeOfFrame(copy?.frame ?? (source as HTMLIFrameElement));
    if (!place) return { status: 'failed' as const };
    const result = await window.electronAPI!.savePdf!({ ...place, title: target.title });
    // A page inside a frame can hold its own scroll areas, and those can't be seen from here.
    const note = isFrame
      ? ' Parts that scroll may be cut off.'
      : copy?.isWhole
        ? ''
        : ' Only the part on screen was saved.';
    return { ...result, note };
  } finally {
    copy?.dispose();
  }
}

let saving = false;

/**
 * Save the open tab as a PDF. The desktop shell shows its own Save box. Never
 * rejects: a failure is a toast. A second call while one runs does nothing.
 *
 * @param target - What to save.
 */
export async function savePdf(target: SavePdfTarget): Promise<void> {
  if (saving) return;
  saving = true;
  let savingToast: string | number | undefined;
  const timer = setTimeout(() => {
    savingToast = toast.loading('Saving PDF…');
  }, SAVING_LINE_DELAY_MS);
  const result = await printTarget(target).catch(() => ({ status: 'failed' as const }));
  clearTimeout(timer);
  if (savingToast !== undefined) toast.dismiss(savingToast);
  saving = false;

  if (result.status === 'cancelled') return;
  if (result.status === 'failed') {
    toast.error('Couldn’t save the PDF', { description: 'Try again, or pick another folder.' });
    return;
  }
  const { fileName, id, note } = result;
  toast.success('Saved as PDF', {
    description: note ? `${fileName}.${note}` : fileName,
    action: {
      label: revealLabel(),
      onClick: () => void window.electronAPI?.revealSavedPdf?.(id),
    },
  });
}
