import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { HandlerDetails, WindowOpenHandlerResponse } from 'electron';

vi.mock('electron', () => import('./electron-mock'));
vi.mock('node:fs', () => ({
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
  mkdirSync: vi.fn(),
}));

import {
  createWindow,
  isOwnFrameOrigin,
  isOwnOrigin,
  makeRendererUrlAccessor,
} from '../window-manager';
import { resetWindowStateModule } from '../window-state';
import { app, BrowserWindow, resetElectronMock, type MockBrowserWindow } from './electron-mock';
import { shell } from 'electron';

const mockedReadFileSync = vi.mocked(readFileSync);

beforeEach(() => {
  resetElectronMock();
  resetWindowStateModule();
  mockedReadFileSync.mockReset();
  vi.mocked(writeFileSync).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** The window-open handler `createWindow` installed on `win`. */
function windowOpenHandler(
  win: MockBrowserWindow
): (details: Pick<HandlerDetails, 'url'>) => WindowOpenHandlerResponse {
  const handler = vi.mocked(win.webContents.setWindowOpenHandler).mock.calls[0][0];
  return handler as (details: Pick<HandlerDetails, 'url'>) => WindowOpenHandlerResponse;
}

/** A live accessor returning a fixed origin, as `index.ts` supplies. */
function origin(url: string | undefined): () => string | undefined {
  return () => url;
}

describe('createWindow — first paint (M5)', () => {
  it('creates the window hidden with a background colour, and shows it on ready-to-show', async () => {
    const win = createWindow() as unknown as MockBrowserWindow;

    expect(win.options.show).toBe(false);
    expect(win.options.backgroundColor).toBe('#0a0a0a');
    expect(win.show).not.toHaveBeenCalled();

    await win.emit('ready-to-show');

    expect(win.show).toHaveBeenCalledTimes(1);
  });

  it('keeps the page out of the background from its first load until it paints', async () => {
    const win = createWindow() as unknown as MockBrowserWindow;
    const throttling = win.webContents.setBackgroundThrottling;

    // Before the load there is no page process yet, so an earlier call does nothing.
    expect(throttling.mock.calls).toEqual([[false]]);
    expect(win.loadFile.mock.invocationCallOrder[0]).toBeLessThan(
      throttling.mock.invocationCallOrder[0]!
    );

    await win.emit('ready-to-show');
    expect(throttling.mock.calls).toEqual([[false], [true]]);
    // On screen first: giving throttling back to a hidden window hides its page.
    expect(win.show.mock.invocationCallOrder[0]).toBeLessThan(
      throttling.mock.invocationCallOrder[1]!
    );
  });

  it('re-maximizes on show when the persisted state was maximized', async () => {
    mockedReadFileSync.mockReturnValue(
      JSON.stringify({ x: 100, y: 100, width: 1000, height: 700, isMaximized: true })
    );

    const win = createWindow() as unknown as MockBrowserWindow;
    // Maximizing before the window is shown opens it un-maximized on macOS.
    expect(win.maximize).not.toHaveBeenCalled();

    await win.emit('ready-to-show');

    expect(win.maximize).toHaveBeenCalledTimes(1);
    expect(win.show).toHaveBeenCalledTimes(1);
  });

  it('shows the window anyway if the renderer never paints', async () => {
    vi.useFakeTimers();
    const win = createWindow() as unknown as MockBrowserWindow;

    await vi.advanceTimersByTimeAsync(4_000);

    expect(win.show).toHaveBeenCalledTimes(1);
  });
});

describe('createWindow — renderer loading', () => {
  it('loads the built renderer via file:// when no dev server or rendererUrl is available', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '');

    const win = createWindow() as unknown as MockBrowserWindow;

    expect(win.loadFile).toHaveBeenCalledTimes(1);
    expect(win.loadURL).not.toHaveBeenCalled();
  });

  it("loads via the bundled server's localhost origin in a packaged build (rendererUrl passed, no dev server)", () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '');

    const win = createWindow({
      getRendererUrl: origin('http://localhost:54321'),
    }) as unknown as MockBrowserWindow;

    expect(win.loadURL).toHaveBeenCalledWith('http://localhost:54321');
    expect(win.loadFile).not.toHaveBeenCalled();
  });
});

describe('isOwnOrigin', () => {
  // The module under test resolves its renderer bundle relative to its own
  // location (`resolve(__dirname, '../renderer')` — same layout as loadFile),
  // so these tests build file:// URLs against that same directory.
  const rendererDir = join(__dirname, '../../renderer');

  it("treats the app's own renderer index.html as own origin (packaged build)", () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '');
    expect(isOwnOrigin(pathToFileURL(join(rendererDir, 'index.html')).href)).toBe(true);
  });

  it('rejects a file:// URL outside the renderer bundle (packaged build)', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '');
    expect(isOwnOrigin('file:///etc/passwd')).toBe(false);
  });

  it('rejects a sibling directory that shares the renderer path as a string prefix', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '');
    expect(isOwnOrigin(pathToFileURL(`${rendererDir}-evil/index.html`).href)).toBe(false);
  });

  it("treats the dev server origin as the app's own origin", () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173');
    expect(isOwnOrigin('http://localhost:5173/session?id=42')).toBe(true);
  });

  it('rejects a foreign http(s) origin even when a dev server URL is set', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173');
    expect(isOwnOrigin('https://example.com')).toBe(false);
  });

  it('rejects an unparseable URL', () => {
    expect(isOwnOrigin('not a url')).toBe(false);
  });

  it("treats the bundled server's localhost origin as own origin when passed explicitly (packaged build)", () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '');
    expect(isOwnOrigin('http://localhost:54321/agents', 'http://localhost:54321')).toBe(true);
  });

  it('rejects a foreign origin even when a rendererUrl is passed', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '');
    expect(isOwnOrigin('https://example.com', 'http://localhost:54321')).toBe(false);
  });
});

describe('createWindow — window.open (C2)', () => {
  it("opens the app's own origin as a second cockpit window, not in the system browser", () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '');
    const opener = createWindow({
      getRendererUrl: origin('http://localhost:54321'),
    }) as unknown as MockBrowserWindow;

    const result = windowOpenHandler(opener)({ url: 'http://localhost:54321/session?id=42' });

    expect(shell.openExternal).not.toHaveBeenCalled();
    expect(result).toEqual({ action: 'deny' });
    // Electron's own `allow` path would produce a popup shaped by the page's
    // `features` string; the second window is built here instead.
    expect(BrowserWindow.instances).toHaveLength(2);
    const second = BrowserWindow.instances[1];
    expect(second.loadURL).toHaveBeenCalledWith('http://localhost:54321/session?id=42');
  });

  it('gives the second window the same locked-down webPreferences as the first', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '');
    const opener = createWindow({
      getRendererUrl: origin('http://localhost:54321'),
    }) as unknown as MockBrowserWindow;

    windowOpenHandler(opener)({ url: 'http://localhost:54321/agents' });

    const second = BrowserWindow.instances[1];
    expect(second.options.webPreferences).toEqual(opener.options.webPreferences);
    expect(second.options.webPreferences).toMatchObject({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    });
    expect((second.options.webPreferences as { preload: string }).preload).toContain('preload');
  });

  it('guards the second window the same way, so it can open a third and still refuse foreign links', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '');
    const opener = createWindow({
      getRendererUrl: origin('http://localhost:54321'),
    }) as unknown as MockBrowserWindow;
    windowOpenHandler(opener)({ url: 'http://localhost:54321/agents' });

    const second = BrowserWindow.instances[1];
    expect(windowOpenHandler(second)({ url: 'https://example.com' })).toEqual({ action: 'deny' });
    expect(shell.openExternal).toHaveBeenCalledWith('https://example.com');
  });

  it('only the first window persists its geometry — two writers would race one file', async () => {
    vi.useFakeTimers();
    vi.stubEnv('ELECTRON_RENDERER_URL', '');
    mockedReadFileSync.mockReturnValue(
      JSON.stringify({ x: 100, y: 100, width: 1000, height: 700, isMaximized: false })
    );
    const opener = createWindow({
      getRendererUrl: origin('http://localhost:54321'),
    }) as unknown as MockBrowserWindow;
    windowOpenHandler(opener)({ url: 'http://localhost:54321/agents' });

    const second = BrowserWindow.instances[1];
    await second.emit('close');
    await vi.advanceTimersByTimeAsync(500);

    expect(writeFileSync).not.toHaveBeenCalled();

    await opener.emit('close');
    expect(writeFileSync).toHaveBeenCalledTimes(1);
  });

  it('opens an http(s) URL in the system browser and denies the in-app window', () => {
    const win = createWindow() as unknown as MockBrowserWindow;

    const result = windowOpenHandler(win)({ url: 'https://example.com/docs' });

    expect(shell.openExternal).toHaveBeenCalledWith('https://example.com/docs');
    expect(result).toEqual({ action: 'deny' });
    expect(BrowserWindow.instances).toHaveLength(1);
  });

  it('never loads the server’s API or other documents as an app window; the browser takes them', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '');
    const opener = createWindow({
      getRendererUrl: origin('http://localhost:54321'),
    }) as unknown as MockBrowserWindow;

    for (const url of [
      'http://localhost:54321/api/workbench/serve/made-up-token/index.html',
      'http://localhost:54321/api',
      'http://localhost:54321/mcp',
      'http://localhost:54321/relay-passkey',
    ]) {
      expect(windowOpenHandler(opener)({ url }), url).toEqual({ action: 'deny' });
      expect(shell.openExternal).toHaveBeenCalledWith(url);
    }
    expect(BrowserWindow.instances).toHaveLength(1);
  });

  it('denies a non-http(s) scheme without opening it externally', () => {
    const win = createWindow() as unknown as MockBrowserWindow;

    const result = windowOpenHandler(win)({ url: 'mailto:someone@example.com' });

    expect(shell.openExternal).not.toHaveBeenCalled();
    expect(result).toEqual({ action: 'deny' });
  });
});

describe('createWindow — will-navigate guard', () => {
  it('blocks navigation to a foreign origin and hands http(s) off to the system browser', async () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '');
    const win = createWindow() as unknown as MockBrowserWindow;
    const preventDefault = vi.fn();

    await win.webContents.emit('will-navigate', {
      url: 'https://example.com/evil',
      preventDefault,
    });

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(shell.openExternal).toHaveBeenCalledWith('https://example.com/evil');
  });

  it("allows navigation to the app's own origin", async () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173');
    const win = createWindow() as unknown as MockBrowserWindow;
    const preventDefault = vi.fn();

    await win.webContents.emit('will-navigate', {
      url: 'http://localhost:5173/agents',
      preventDefault,
    });

    expect(preventDefault).not.toHaveBeenCalled();
    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it('follows the server to a new port after a restart, instead of externalising our own pages (H4)', async () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '');
    let port = 54321;
    const win = createWindow({
      getRendererUrl: () => `http://localhost:${port}`,
    }) as unknown as MockBrowserWindow;

    // The server crashed and came back on a different port.
    port = 54999;
    const preventDefault = vi.fn();
    await win.webContents.emit('will-navigate', {
      url: 'http://localhost:54999/agents',
      preventDefault,
    });

    expect(preventDefault).not.toHaveBeenCalled();
    expect(shell.openExternal).not.toHaveBeenCalled();
  });
});

describe('isOwnFrameOrigin', () => {
  it('accepts only the app’s own HTTP origin, never a sandboxed document’s "null"', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '');
    const own = 'http://localhost:54321';
    expect(isOwnFrameOrigin(own, `${own}/`)).toBe(true);
    expect(isOwnFrameOrigin('null', `${own}/`)).toBe(false);
    expect(isOwnFrameOrigin(undefined, `${own}/`)).toBe(false);
    expect(isOwnFrameOrigin('http://localhost:54322', `${own}/`)).toBe(false);
    expect(isOwnFrameOrigin('file://', undefined)).toBe(false);
  });
});

describe('makeRendererUrlAccessor', () => {
  it('loads preview over its running HTTP server, even though the app is unpackaged', () => {
    app.isPackaged = false;
    vi.stubEnv('ELECTRON_RENDERER_URL', '');
    const getRendererUrl = makeRendererUrlAccessor(() => 4242);
    const win = createWindow({ getRendererUrl }) as unknown as MockBrowserWindow;

    expect(win.loadURL).toHaveBeenCalledWith('http://localhost:4242');
    expect(win.loadFile).not.toHaveBeenCalled();
  });

  it("is the server's own origin in a packaged build, re-read every call", () => {
    app.isPackaged = true;
    let port: number | null = 4242;
    const accessor = makeRendererUrlAccessor(() => port);

    expect(accessor()).toBe('http://localhost:4242');
    port = 5555;
    expect(accessor()).toBe('http://localhost:5555');
  });

  it('keeps answering with the last origin it served while the port is gone (DOR-542)', () => {
    // The window is still sitting on that origin through every gap — a crash, a
    // restart in flight, a restart that failed. Answering `undefined` there tells
    // the link guards, the permission policy and the admin channels that our own
    // cockpit is a foreign document, which is how Restart came back with "DorkOS
    // only takes this from its own window" at the one moment somebody needs it.
    app.isPackaged = true;
    let port: number | null = 4242;
    const accessor = makeRendererUrlAccessor(() => port);
    expect(accessor()).toBe('http://localhost:4242');

    port = null;

    expect(accessor()).toBe('http://localhost:4242');
  });
});
