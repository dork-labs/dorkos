/**
 * Boot hands back the extension manager before its first scan is done, so the
 * port opens without waiting on it (`startup/extensions.ts`). What follows the
 * scan (the approval queue, the "initialized" line) runs once it is done, and
 * a scan that fails is logged and leaves the server running.
 *
 * The manager is real on a throwaway data directory; only its first start is
 * held on a promise the test settles.
 *
 * @vitest-environment node
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../lib/logger.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { ExtensionManager } from '../../services/extensions/extension-manager.js';
import { startExtensions } from '../extensions.js';

const INITIALIZED = '[Extensions] Extension system initialized';

let dorkHome: string;

beforeEach(async () => {
  dorkHome = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ext-boot-')));
  initConfigManager(dorkHome);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(dorkHome, { recursive: true, force: true });
});

describe('starting the extension system at boot', () => {
  it('hands back the manager before the first scan is done, and follows up after it', async () => {
    let finish!: () => void;
    const firstScan = new Promise<void>((resolve) => (finish = resolve));
    vi.spyOn(ExtensionManager.prototype, 'initialize').mockReturnValue(firstScan);
    // The approval queue subscribes to the manager's changes when it starts.
    const subscribe = vi.spyOn(ExtensionManager.prototype, 'onChange');
    const info = vi.spyOn(logger, 'info');

    const manager = startExtensions(dorkHome, [], null);

    expect(manager).toBeInstanceOf(ExtensionManager);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(subscribe).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalledWith(INITIALIZED);

    finish();

    await vi.waitFor(() => expect(info).toHaveBeenCalledWith(INITIALIZED));
    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  it('logs a first scan that fails, keeps going, and starts nothing after it', async () => {
    vi.spyOn(ExtensionManager.prototype, 'initialize').mockRejectedValue(new Error('disk gone'));
    const subscribe = vi.spyOn(ExtensionManager.prototype, 'onChange');
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    const manager = startExtensions(dorkHome, [], null);

    expect(manager).toBeInstanceOf(ExtensionManager);
    await vi.waitFor(() =>
      expect(error).toHaveBeenCalledWith(
        '[Extensions] Failed to initialize extension system',
        expect.objectContaining({ message: 'disk gone' })
      )
    );
    expect(subscribe).not.toHaveBeenCalled();
  });
});
