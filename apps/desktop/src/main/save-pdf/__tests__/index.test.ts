import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Whether Electron prints our locked-down frames is a real-Electron fact, not
 * checked here. What this module decides is: who may ask, WHICH frame is
 * printed, what the file is called, and that only a file saved here is revealed.
 */

vi.mock('electron', () => import('../../__tests__/electron-mock'));
vi.mock('electron-log', () => import('../../__tests__/electron-log-mock'));

const OWN_ORIGIN = 'http://localhost:4242';
let dir: string;
const showSaveDialog = vi.fn();
const showItemInFolder = vi.fn();

type Handler = (event: unknown, arg: unknown) => Promise<import('../index').SavePdfResult>;

const frame = (text: string) => ({ printToPDF: vi.fn(async () => Buffer.from(text)) });
type FakeFrame = ReturnType<typeof frame>;

/** Register the channels and hand back both, called from a window with `frames`. */
async function setup(frames: FakeFrame[], url = `${OWN_ORIGIN}/`) {
  const electron = (await import('electron')) as unknown as Record<string, object>;
  Object.assign(electron.dialog!, { showSaveDialog });
  Object.assign(electron.shell!, { showItemInFolder });
  Object.assign(electron.app!, { getLocaleCountryCode: () => 'DE', getPath: () => dir });
  Object.assign(electron.BrowserWindow!, { fromWebContents: () => null });
  const { setupSavePdf } = await import('../index');
  setupSavePdf({ getRendererUrl: () => OWN_ORIGIN });
  const { ipcMain } = electron as unknown as typeof import('../../__tests__/electron-mock');
  const event = { sender: { getURL: () => url, mainFrame: { frames } } };
  const handler = (channel: string) =>
    ipcMain.handle.mock.calls.find(([name]) => name === channel)![1] as unknown as Handler;
  return {
    save: (request: unknown) => handler('save-pdf:save')(event, request),
    reveal: (id: unknown) => handler('save-pdf:reveal')(event, id),
  };
}

beforeEach(async () => {
  vi.resetModules();
  const mock = await import('../../__tests__/electron-mock');
  mock.resetElectronMock();
  showSaveDialog.mockReset();
  showItemInFolder.mockReset();
  dir = await mkdtemp(path.join(os.tmpdir(), 'save-pdf-'));
});

afterEach(() => rm(dir, { recursive: true, force: true }));

describe('Save as PDF', () => {
  it('saves the frame that was asked for, and reveals only that file', async () => {
    const [other, wanted] = [frame('other'), frame('wanted')];
    const { save, reveal } = await setup([other, wanted]);
    const filePath = path.join(dir, 'Plan.pdf');
    showSaveDialog.mockResolvedValue({ canceled: false, filePath });

    const result = await save({ frameIndex: 1, frameCount: 2, title: 'Plan' });

    expect(result).toMatchObject({ status: 'saved', fileName: 'Plan.pdf' });
    expect(await readFile(filePath, 'utf8')).toBe('wanted');
    expect(other.printToPDF).not.toHaveBeenCalled();
    expect(wanted.printToPDF).toHaveBeenCalledWith(
      expect.objectContaining({ pageSize: 'A4', printBackground: true })
    );

    await reveal('/etc/passwd');
    expect(showItemInFolder).not.toHaveBeenCalled();
    await reveal(result.status === 'saved' && result.id);
    expect(showItemInFolder).toHaveBeenCalledWith(filePath);
  });

  it('prints nothing when the window’s frames are not the ones the client counted', async () => {
    const only = frame('only');
    const { save } = await setup([only]);

    expect(await save({ frameIndex: 0, frameCount: 2, title: 'Plan' })).toEqual({
      status: 'failed',
    });
    expect(only.printToPDF).not.toHaveBeenCalled();
  });

  it('refuses a page that is not DorkOS', async () => {
    const only = frame('only');
    const { save } = await setup([only], 'https://example.com/');

    expect(await save({ frameIndex: 0, frameCount: 1, title: 'Plan' })).toEqual({
      status: 'failed',
    });
    expect(only.printToPDF).not.toHaveBeenCalled();
  });

  it('does not start a second print of a page whose first was given up on', async () => {
    vi.useFakeTimers();
    try {
      const stuck = { printToPDF: vi.fn(() => new Promise<never>(() => {})) };
      const { save } = await setup([stuck as unknown as FakeFrame]);
      const request = { frameIndex: 0, frameCount: 1, title: 'Plan' };

      const first = save(request);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await first).toEqual({ status: 'failed' });
      expect(await save(request)).toEqual({ status: 'failed' });
      expect(stuck.printToPDF).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes nothing on Cancel, and says so when the folder can’t be written', async () => {
    const { save } = await setup([frame('page')]);
    const request = { frameIndex: 0, frameCount: 1, title: 'Plan' };

    showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: '' });
    expect(await save(request)).toEqual({ status: 'cancelled' });

    const filePath = path.join(dir, 'missing', 'Plan.pdf');
    showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath });
    expect(await save(request)).toEqual({ status: 'failed' });
  });
});

describe('the suggested file name', () => {
  it.each([
    ['Q4: plan / draft?', 'Q4 plan draft.pdf'],
    ['../../.ssh/config', 'ssh config.pdf'],
    ['', 'Page.pdf'],
    ['CON', 'Page.pdf'],
    ['a'.repeat(200), `${'a'.repeat(80)}.pdf`],
  ])('%j becomes %j', async (title, expected) => {
    const { save } = await setup([frame('page')]);
    showSaveDialog.mockResolvedValue({ canceled: true, filePath: '' });

    await save({ frameIndex: 0, frameCount: 1, title });

    // The dialog may or may not be given its owner window first.
    expect(showSaveDialog.mock.lastCall!.at(-1)).toMatchObject({
      defaultPath: path.join(dir, expected),
    });
  });
});
