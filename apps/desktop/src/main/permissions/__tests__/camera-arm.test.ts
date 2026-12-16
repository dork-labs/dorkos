import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

vi.mock('electron', () => import('../../__tests__/electron-mock'));

import { ipcMain, session } from '../../__tests__/electron-mock';
import { applyPermissionPolicy } from '../index';
import { setupCameraArm } from '../camera-arm';

/** The arm channel and its window, as `camera-arm.ts` and the preload bridge name them. */
const ARM_CAMERA_CHANNEL = 'camera:arm';
const CAMERA_ARM_WINDOW_MS = 5_000;

/**
 * One photo per click in the desktop app (DOR-4220, Security's conditions).
 *
 * Drives the REAL arm channel and the REAL permission handler together, the way
 * the app does: the Camera row arms, then `getUserMedia` asks. Each case is one
 * of the ways Security said it must be refused.
 */

const OWN_ORIGIN = 'http://localhost:4242';
const OWN_PAGE = `${OWN_ORIGIN}/session`;

/** The app's own frame check, as `window-manager.ts` builds it: URL and real origin. */
const isOwnFrame = (frame: { url: string; origin: string }) =>
  frame.url.startsWith(OWN_ORIGIN) && frame.origin === OWN_ORIGIN;

/** A page whose main frame loaded `mainUrl`, wired into the arm like a real window. */
function fakePage(mainUrl = OWN_PAGE, origin = new URL(mainUrl).origin) {
  const listeners: Array<(details: { isMainFrame: boolean; isSameDocument: boolean }) => void> = [];
  const page = {
    mainFrame: { url: mainUrl, origin },
    getURL: () => mainUrl,
    on: (_event: string, listener: (typeof listeners)[number]) => listeners.push(listener),
    /** The main frame starts loading a new document. */
    navigate: () => listeners.forEach((l) => l({ isMainFrame: true, isSameDocument: false })),
  };
  setupCameraArm(page as never, { isOwnFrame });
  return page;
}

type Page = ReturnType<typeof fakePage>;

let clock = 1_000_000;
let systemSaysYes = true;
let armHandler: (event: unknown) => Promise<boolean>;

// Registered once, as in the app: the channel takes one handler for good.
beforeAll(() => {
  setupCameraArm({ on: () => {} } as never, {
    isOwnFrame,
    askForCamera: async () => systemSaysYes,
    now: () => clock,
  });
  const call = ipcMain.handle.mock.calls.find(([channel]) => channel === ARM_CAMERA_CHANNEL);
  if (!call) throw new Error('the arm channel was never registered');
  armHandler = call[1] as typeof armHandler;
});

beforeEach(() => {
  clock = 1_000_000;
  systemSaysYes = true;
  applyPermissionPolicy(session.defaultSession as never, (url) => url.startsWith(OWN_ORIGIN));
});

/** Arm the camera from `frame` of `page`; resolves to what the shell answered. */
function armFrom(
  page: Page,
  frame: { url: string; origin: string } = page.mainFrame
): Promise<boolean> {
  return armHandler({ sender: page, senderFrame: frame });
}

/** Make one `media` request from `page`, as Chromium would; returns the answer. */
function requestMedia(
  page: Page,
  details: { mediaTypes?: string[]; isMainFrame?: boolean; requestingUrl?: string } = {}
): boolean {
  const handler = session.defaultSession.setPermissionRequestHandler.mock.calls.at(-1)?.[0] as (
    webContents: unknown,
    permission: string,
    callback: (granted: boolean) => void,
    details: object
  ) => void;
  let answer: boolean | undefined;
  handler(page, 'media', (granted) => (answer = granted), {
    requestingUrl: OWN_PAGE,
    isMainFrame: true,
    mediaTypes: ['video'],
    ...details,
  });
  if (answer === undefined) throw new Error('the permission handler never answered');
  return answer;
}

describe('the camera in the desktop app', () => {
  it('opens for the one request right after a click in the app’s own window', async () => {
    const page = fakePage();
    expect(await armFrom(page)).toBe(true);
    expect(requestMedia(page)).toBe(true);
  });

  it('refuses a request nobody clicked for', () => {
    expect(requestMedia(fakePage())).toBe(false);
  });

  it('refuses a second request on the same click', async () => {
    const page = fakePage();
    await armFrom(page);
    expect(requestMedia(page)).toBe(true);
    expect(requestMedia(page)).toBe(false);
  });

  it('refuses a request that comes too late', async () => {
    const page = fakePage();
    await armFrom(page);
    clock += CAMERA_ARM_WINDOW_MS + 1;
    expect(requestMedia(page)).toBe(false);
  });

  it('refuses the microphone, and spends the click doing so', async () => {
    const page = fakePage();
    await armFrom(page);
    expect(requestMedia(page, { mediaTypes: ['video', 'audio'] })).toBe(false);
    expect(requestMedia(page)).toBe(false);
  });

  it('lets no frame inside the window arm it — mini apps, previews or anything else', async () => {
    const page = fakePage();
    const framed = { url: OWN_PAGE, origin: OWN_ORIGIN };
    expect(await armFrom(page, framed)).toBe(false);
    expect(requestMedia(page)).toBe(false);
  });

  it('lets no frame use a click the window armed', async () => {
    const page = fakePage();
    await armFrom(page);
    expect(requestMedia(page, { isMainFrame: false })).toBe(false);
  });

  it('refuses a page that is not the app’s own', async () => {
    const page = fakePage('https://example.com/');
    expect(await armFrom(page)).toBe(false);
    expect(requestMedia(page, { requestingUrl: 'https://example.com/' })).toBe(false);
  });

  it('refuses a sandboxed page that keeps the app’s URL but not its origin', async () => {
    const page = fakePage(`${OWN_ORIGIN}/api/workbench/serve/page.html`, 'null');
    expect(await armFrom(page)).toBe(false);
    expect(requestMedia(page)).toBe(false);
  });

  it('drops the click when the window moves to another page', async () => {
    const page = fakePage();
    await armFrom(page);
    page.navigate();
    expect(requestMedia(page)).toBe(false);
  });

  it('stays off when the system says no', async () => {
    systemSaysYes = false;
    const page = fakePage();
    expect(await armFrom(page)).toBe(false);
    expect(requestMedia(page)).toBe(false);
  });

  it('never reports a standing camera grant to a permission check', async () => {
    const page = fakePage();
    await armFrom(page);
    const check = session.defaultSession.setPermissionCheckHandler.mock.calls.at(-1)?.[0] as (
      webContents: unknown,
      permission: string,
      origin: string,
      details: object
    ) => boolean;
    expect(check(page, 'media', OWN_ORIGIN, { isMainFrame: true, mediaType: 'video' })).toBe(false);
  });
});
