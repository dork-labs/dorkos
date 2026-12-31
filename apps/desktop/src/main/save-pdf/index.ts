/**
 * "Save as PDF": print one frame of the asking window and save it where the
 * person says.
 *
 * Everything a person can save this way sits in an `<iframe>`: a mini app, a
 * page, or the light copy the client draws of a doc. Printing that one frame
 * leaves the rest of the window out of the file.
 *
 * The client names the frame by its place in the window, never by its name or
 * address: the page inside can change both, and so could pass itself off as
 * another frame.
 *
 * @module main/save-pdf
 */
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell, type WebFrameMain } from 'electron';
import log from 'electron-log';
import { isCockpitSender } from '../window-manager';

/** IPC channel "Save as PDF" arrives on (mirrored in `preload/index.ts`). */
const SAVE_PDF_CHANNEL = 'save-pdf:save';

/** IPC channel "Reveal in Finder" arrives on (mirrored in `preload/index.ts`). */
const REVEAL_PDF_CHANNEL = 'save-pdf:reveal';

/** Longest file name, before `.pdf`. */
const MAX_NAME_LENGTH = 80;

/** What a document with no usable title is called. */
const FALLBACK_NAME = 'Page';

/** A frame stuck in a long script never answers the print; give up on it. */
const PRINT_TIMEOUT_MS = 30_000;

/** The countries that print on Letter paper. Everyone else uses A4. */
const LETTER_COUNTRIES = new Set(['US', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE', 'GT', 'CR', 'PA']);

/** Names Windows keeps for itself, whatever the extension. */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** What the client asks for. */
export interface SavePdfRequest {
  /** The frame's place in `window.frames`. */
  frameIndex: number;
  /** `window.length` at that moment, so a window that changed since is refused. */
  frameCount: number;
  /** The document's title, for the suggested file name. */
  title: string;
}

/**
 * What a save answers with. A result, never a thrown error, for the reason
 * {@link import('../capture').CaptureAppViewResult} gives. The client words it.
 *
 * Mirrored in the client as `DesktopSavePdfResult` (`apps/client/src/vite-env.d.ts`).
 */
export type SavePdfResult =
  | { status: 'saved'; fileName: string; id: string }
  | { status: 'cancelled' }
  | { status: 'failed' };

/** Options for {@link setupSavePdf}. */
export interface SavePdfOptions {
  /** Live accessor for the app's own origin; read fresh, as the port moves on a restart. */
  getRendererUrl: () => string | undefined;
}

/**
 * A document's title as a file name every system accepts.
 *
 * @param title - The title, as the client sent it.
 * @returns The name, ending in `.pdf`.
 */
export function pdfFileName(title: string): string {
  const cleaned = title
    // Characters Windows or macOS refuse, and control characters.
    // eslint-disable-next-line no-control-regex -- control characters are what this removes
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ');
  const name = [...cleaned]
    .slice(0, MAX_NAME_LENGTH)
    .join('')
    // A leading dot hides the file; Windows drops trailing dots and spaces.
    .replace(/^[\s.]+|[\s.]+$/g, '');
  return `${name && !WINDOWS_RESERVED.test(name) ? name : FALLBACK_NAME}.pdf`;
}

function isSavePdfRequest(value: unknown): value is SavePdfRequest {
  if (typeof value !== 'object' || value === null) return false;
  const { frameIndex, frameCount, title } = value as Record<string, unknown>;
  return Number.isInteger(frameIndex) && Number.isInteger(frameCount) && typeof title === 'string';
}

/**
 * The frame the client means, or `null` when the window's frames are not the
 * ones it counted. Both sides list frames in the order they were added. A frame
 * inside a shadow root is missing from the client's count, so it refuses too:
 * better no file than the wrong page in it.
 */
function pickFrame(main: WebFrameMain, request: SavePdfRequest): WebFrameMain | null {
  const frames = main.frames;
  if (frames.length !== request.frameCount) return null;
  return frames[request.frameIndex] ?? null;
}

/** Frames still printing, a print that was given up on included: it goes on until it ends. */
const printing = new WeakSet<WebFrameMain>();

async function printFrame(frame: WebFrameMain): Promise<Buffer> {
  if (printing.has(frame)) throw new Error('The page is still printing.');
  let timer: NodeJS.Timeout | undefined;
  const tooLong = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error('The page did not print in time.')),
      PRINT_TIMEOUT_MS
    );
  });
  const print = frame.printToPDF({
    pageSize: LETTER_COUNTRIES.has(app.getLocaleCountryCode()) ? 'Letter' : 'A4',
    // Without it a dark page prints pale text on white.
    printBackground: true,
    generateTaggedPDF: true,
  });
  printing.add(frame);
  const done = () => printing.delete(frame);
  print.then(done, done);
  try {
    return await Promise.race([print, tooLong]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Register the two channels the preload bridge exposes. Call once, before the
 * window is created, alongside the other IPC setup.
 *
 * @param options - See {@link SavePdfOptions}.
 */
export function setupSavePdf(options: SavePdfOptions): void {
  // Only files saved here can be revealed: the client holds an id, never a path.
  const saved = new Map<string, string>();

  ipcMain.handle(SAVE_PDF_CHANNEL, async (event, request: unknown): Promise<SavePdfResult> => {
    try {
      if (!isCockpitSender(event, options.getRendererUrl) || !isSavePdfRequest(request)) {
        return { status: 'failed' };
      }
      const frame = pickFrame(event.sender.mainFrame, request);
      if (!frame) {
        log.warn('[save-pdf] The window’s frames changed before the print.');
        return { status: 'failed' };
      }
      // Before the dialog, so the file holds what was on screen at the click.
      const pdf = await printFrame(frame);
      const dialogOptions: Electron.SaveDialogOptions = {
        defaultPath: path.join(app.getPath('downloads'), pdfFileName(request.title)),
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      };
      const owner = BrowserWindow.fromWebContents(event.sender);
      const picked = await (owner
        ? dialog.showSaveDialog(owner, dialogOptions)
        : dialog.showSaveDialog(dialogOptions));
      if (picked.canceled || !picked.filePath) return { status: 'cancelled' };
      await writeFile(picked.filePath, pdf);
      const id = randomUUID();
      saved.set(id, picked.filePath);
      return { status: 'saved', fileName: path.basename(picked.filePath), id };
    } catch (err) {
      log.error('[save-pdf] Saving failed.', err);
      return { status: 'failed' };
    }
  });

  ipcMain.handle(REVEAL_PDF_CHANNEL, (event, id: unknown): void => {
    if (!isCockpitSender(event, options.getRendererUrl) || typeof id !== 'string') return;
    const file = saved.get(id);
    if (file) shell.showItemInFolder(file);
  });
}
