import { ipcRenderer } from 'electron';
import type { SavePdfRequest, SavePdfResult } from '../main/save-pdf';

/** IPC channels "Save as PDF" goes out on (mirror `main/save-pdf/index.ts`). */
const SAVE_PDF_CHANNEL = 'save-pdf:save';
const REVEAL_PDF_CHANNEL = 'save-pdf:reveal';

/** The right panel's "Save as PDF…", as the page sees it. */
export const savePdfBridge = {
  /**
   * Print one `<iframe>` of this page to a PDF, and save it where the person
   * picks. Never rejects.
   */
  savePdf: (request: SavePdfRequest): Promise<SavePdfResult> =>
    ipcRenderer.invoke(SAVE_PDF_CHANNEL, request),
  /** Show a saved PDF, by the id `savePdf` answered with, in its folder. */
  revealSavedPdf: (id: string): Promise<void> => ipcRenderer.invoke(REVEAL_PDF_CHANNEL, id),
};
