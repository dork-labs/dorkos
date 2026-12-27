import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('electron', () => import('../../__tests__/electron-mock'));

import { allowHiddenParents, showMessageBox } from '../index';
import {
  BaseWindow,
  BrowserWindow,
  dialog,
  resetElectronMock,
} from '../../__tests__/electron-mock';

/**
 * The freeze itself needs a real Mac: a mocked box never pauses anything. These
 * pin what prevents it, that no macOS box opens without a parent.
 */

const originalPlatform = process.platform;
const options = { message: 'A made-up message', buttons: ['OK'] };

function onPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
}

beforeEach(() => {
  resetElectronMock();
  onPlatform('darwin');
  allowHiddenParents(true);
});

afterEach(() => onPlatform(originalPlatform));

describe('showMessageBox', () => {
  it('attaches to the app window when there is one', async () => {
    const win = new BrowserWindow({ width: 1200, height: 800 });

    await showMessageBox(win as unknown as Electron.BrowserWindow, options);

    expect(dialog.showMessageBox).toHaveBeenCalledWith(win, options);
    expect(BaseWindow.instances).toHaveLength(0);
  });

  it('never opens a macOS box without a parent, and removes the parent after', async () => {
    let answer = (_response: number): void => {};
    dialog.showMessageBox.mockImplementationOnce(
      () =>
        new Promise(
          (resolve) => (answer = (response) => resolve({ response, checkboxChecked: false }))
        )
    );

    const shown = showMessageBox(null, options);
    const [parent] = BaseWindow.instances;
    expect(dialog.showMessageBox).toHaveBeenCalledWith(parent, expect.objectContaining(options));
    expect(parent?.isDestroyed()).toBe(false);

    answer(1);
    await expect(shown).resolves.toMatchObject({ response: 1 });
    expect(parent?.isDestroyed()).toBe(true);
  });

  it('removes the parent when the box cannot open', async () => {
    dialog.showMessageBox.mockRejectedValueOnce(new Error('no display'));

    await expect(showMessageBox(null, options)).rejects.toThrow('no display');
    expect(BaseWindow.instances[0]?.isDestroyed()).toBe(true);
  });

  it('makes no parent without a tray, where closing it would quit the app', async () => {
    allowHiddenParents(false);

    await showMessageBox(null, options);

    expect(dialog.showMessageBox).toHaveBeenCalledWith(options);
    expect(BaseWindow.instances).toHaveLength(0);
  });

  it('needs no parent on Windows, where a box never pauses the app', async () => {
    onPlatform('win32');

    await showMessageBox(null, options);

    expect(dialog.showMessageBox).toHaveBeenCalledWith(options);
    expect(BaseWindow.instances).toHaveLength(0);
  });
});
