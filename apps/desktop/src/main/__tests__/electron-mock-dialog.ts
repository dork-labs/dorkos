import { vi } from 'vitest';
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron';

/**
 * Test double for `BaseWindow`: the window `message-box/` hangs a box from on
 * macOS when there is no app window. Never in `BrowserWindow.getAllWindows()`.
 */
export class BaseWindow {
  static instances: BaseWindow[] = [];
  private destroyed = false;

  constructor() {
    BaseWindow.instances.push(this);
  }

  center = vi.fn<() => void>();
  setAlwaysOnTop = vi.fn<(flag: boolean, level?: string) => void>();
  isDestroyed = (): boolean => this.destroyed;
  destroy = vi.fn((): void => {
    this.destroyed = true;
  });
}

/**
 * Electron's `dialog.showMessageBox` is overloaded: anchored to a window, or
 * not. Modelling both arms keeps the arguments in `.mock.calls`, which is how
 * tests assert *which* window a dialog was anchored to — a zero-argument stub
 * types those calls as empty tuples and loses that.
 */
type ShowMessageBox = (
  ...args: [options: MessageBoxOptions] | [window: unknown, options: MessageBoxOptions]
) => Promise<MessageBoxReturnValue>;

/** The options of the message box shown `index`th, whichever window it hangs from. */
export function shownMessageBox(index = 0): MessageBoxOptions {
  return dialog.showMessageBox.mock.calls[index]!.at(-1) as MessageBoxOptions;
}

export const dialog = {
  showMessageBox: vi.fn<ShowMessageBox>(() =>
    Promise.resolve({ response: 0, checkboxChecked: false })
  ),
  /**
   * The blocking variant. Modelled for the wrong-home guard's conflict
   * handler, which Electron calls synchronously and takes a plain boolean
   * back from — there is no await available on that path, so the async dialog
   * cannot be used there.
   */
  showMessageBoxSync: vi.fn<(options: MessageBoxOptions) => number>(() => 0),
  showErrorBox: vi.fn<(title: string, content: string) => void>(),
  /** The open-file dialog, cancelled by default: no file picked. */
  showOpenDialog: vi.fn<
    (...args: unknown[]) => Promise<{ canceled: boolean; filePaths: string[] }>
  >(() => Promise.resolve({ canceled: true, filePaths: [] })),
};

/** Forget every box and its hidden window; `resetElectronMock` calls this. */
export function resetDialogMock(): void {
  BaseWindow.instances.length = 0;
  dialog.showMessageBox = vi.fn<ShowMessageBox>(() =>
    Promise.resolve({ response: 0, checkboxChecked: false })
  );
  dialog.showMessageBoxSync = vi.fn(() => 0);
  dialog.showErrorBox = vi.fn();
  dialog.showOpenDialog = vi.fn(() => Promise.resolve({ canceled: true, filePaths: [] }));
}
