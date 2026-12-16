/**
 * Uninstalling a package ends the watches of the mini apps it carried (spec
 * `one-wake-and-watchers` §7.6), so a reinstall starts with none: only for a
 * copy that was the live one, before its approval is forgotten, and never for
 * an app another copy keeps running or an update that keeps it.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Logger } from '@dorkos/shared/logger';
import { UninstallSideEffects } from '../side-effects.js';
import type { UninstallFlowDeps } from '../support.js';

const ROOT = '/home/demo/.dork/plugins/pr-tools';

/** Deps whose calls land in `calls`, in order; `live` is where each id's live copy sits. */
function depsFor(calls: string[], live: Record<string, string> = {}): UninstallFlowDeps {
  return {
    dorkHome: '/home/demo/.dork',
    extensionManager: {
      get: (id: string) => (live[id] ? { path: live[id] } : undefined),
      disable: vi.fn(async (id: string) => void calls.push(`disable:${id}`)),
      forgetRunApproval: vi.fn(async (id: string) => void calls.push(`forget:${id}`)),
    },
    adapterManager: { removeAdapter: vi.fn() },
    endWatches: (id: string) => void calls.push(`end:${id}`),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger,
  } as unknown as UninstallFlowDeps;
}

const located = { installRoot: ROOT, manifest: null, inferredType: 'plugin' as const };
const inputs = { extensionIds: ['pr-watcher'], generatedSchedulePaths: [] };

describe('uninstall and watches', () => {
  // Purpose: the removed app's watches end before its approval is forgotten.
  it('ends the watches of the live copy it removes', async () => {
    const calls: string[] = [];
    await new UninstallSideEffects(depsFor(calls)).runSideEffects(inputs, located, {
      name: 'pr-tools',
    });
    expect(calls).toEqual(['disable:pr-watcher', 'end:pr-watcher', 'forget:pr-watcher']);
  });

  // Purpose: another copy keeps the id live, so its watches stay.
  it('leaves the watches of an app another copy keeps running', async () => {
    const calls: string[] = [];
    const deps = depsFor(calls, { 'pr-watcher': '/home/demo/.dork/extensions/pr-watcher' });
    await new UninstallSideEffects(deps).runSideEffects(inputs, located, { name: 'pr-tools' });
    expect(calls).not.toContain('end:pr-watcher');
  });

  // Purpose: an update that keeps the app keeps its watches.
  it('leaves them on an update that keeps the app', async () => {
    const calls: string[] = [];
    await new UninstallSideEffects(depsFor(calls)).runSideEffects(inputs, located, {
      name: 'pr-tools',
      replacing: true,
      retainedExtensionIds: ['pr-watcher'],
    } as never);
    expect(calls).toEqual([]);
  });
});
