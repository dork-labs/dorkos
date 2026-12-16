/**
 * One photo per click: the only way a page in the desktop app reaches the
 * camera (DOR-4220, Security's conditions of 2026-12-16).
 *
 * The permission policy (`./index.ts`) denies `media` to every page, always —
 * except right after the app's own main frame has armed it here. The composer's
 * Camera row arms it inside the person's click, then calls `getUserMedia` at
 * once. The arm:
 *
 * - is taken only from the app's own origin AND its main frame: a mini app, a
 *   preview or anything else framed inside the window cannot arm it;
 * - lasts {@link CAMERA_ARM_WINDOW_MS}, and is spent by the next `media`
 *   request whether that request is granted or not, so a click buys exactly one
 *   attempt and nothing is remembered;
 * - on macOS, first asks the system for camera access, so the OS prompt — not a
 *   silent failure — is what a person sees the first time.
 *
 * Nothing an agent can call reaches this: no tool, no capability and no canvas
 * route arms the camera. The renderer refuses to arm without a live user
 * activation (`camera-capture.ts` in the client), and this side refuses any
 * frame but the window's own.
 *
 * @module main/permissions/camera-arm
 */
import { ipcMain, systemPreferences, type IpcMainInvokeEvent, type WebContents } from 'electron';
import log from 'electron-log';

/** IPC channel the Camera row arms on (mirrored in `preload/camera-bridge.ts`). */
export const ARM_CAMERA_CHANNEL = 'camera:arm';

/** How long an arm waits for its one `getUserMedia` call. */
export const CAMERA_ARM_WINDOW_MS = 5_000;

/** When each page last armed the camera. Weak, so a closed page leaves nothing behind. */
const armedAt = new WeakMap<WebContents, number>();

/** The one clock both arming and spending read; {@link setupCameraArm} may swap it. */
let clock: () => number = Date.now;

/**
 * Spend this page's arm and say whether it was still good.
 *
 * Always spends: a request that is refused for any other reason still uses the
 * click up, so no second request can ride on it.
 *
 * @param contents - The page making the `media` request.
 */
export function spendCameraArm(contents: WebContents): boolean {
  const at = armedAt.get(contents);
  armedAt.delete(contents);
  const age = clock() - (at ?? Number.NaN);
  return age >= 0 && age <= CAMERA_ARM_WINDOW_MS;
}

/** The two facts about a frame that say whose it is. */
export interface FrameIdentity {
  /** The last URL the frame loaded. */
  url: string;
  /** Its real security origin: `"null"` for a page served with a CSP `sandbox`. */
  origin: string;
}

/** Options for {@link setupCameraArm}. */
export interface CameraArmOptions {
  /**
   * Whether a frame is the app's own page, judged by its URL AND its real
   * origin — the same two checks `main/index.ts` asks of its own-page IPC. A
   * sandboxed document keeps the app's URL but not its origin.
   *
   * Read from the first window only. Every window shares one live renderer-URL
   * accessor, so the answer is the same whichever window set it up.
   */
  isOwnFrame: (frame: FrameIdentity) => boolean;
  /** Ask the OS for camera access. Defaults to macOS's own prompt; elsewhere, yes. */
  askForCamera?: () => Promise<boolean>;
  /** The clock, for tests. */
  now?: () => number;
}

/** macOS asks the person; other systems have no per-app camera prompt. */
function askTheSystem(): Promise<boolean> {
  if (process.platform !== 'darwin') return Promise.resolve(true);
  return systemPreferences.askForMediaAccess('camera');
}

/**
 * Whether an arm request came from the app's own main frame.
 *
 * Reads the frame, not just the page: `event.sender` is the whole window, and a
 * frame inside it shares that sender.
 */
function isOwnMainFrame(
  event: IpcMainInvokeEvent,
  isOwnFrame: (frame: FrameIdentity) => boolean
): boolean {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame) return false;
  return isOwnFrame(frame);
}

let registered = false;

/**
 * Wire one window into the camera arm: register the arm channel (once for the
 * app — `ipcMain.handle` refuses a second handler on one channel), and drop
 * this window's arm whenever its main frame starts loading a new document, so
 * a click never carries over to the next page.
 *
 * @param contents - The window's page.
 * @param options - See {@link CameraArmOptions}.
 */
export function setupCameraArm(contents: WebContents, options: CameraArmOptions): void {
  contents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) armedAt.delete(contents);
  });
  if (registered) return;
  registered = true;
  const ask = options.askForCamera ?? askTheSystem;
  clock = options.now ?? Date.now;
  ipcMain.handle(ARM_CAMERA_CHANNEL, async (event): Promise<boolean> => {
    try {
      if (!isOwnMainFrame(event, options.isOwnFrame)) {
        log.info('[permissions] Refused to arm the camera for a frame that is not the app.');
        return false;
      }
      if (!(await ask())) return false;
      armedAt.set(event.sender, clock());
      return true;
    } catch (err) {
      log.error('[permissions] Arming the camera failed.', err);
      return false;
    }
  });
}
