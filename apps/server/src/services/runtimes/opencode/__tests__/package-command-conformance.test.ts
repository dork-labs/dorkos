/** OpenCode against the shared installed-package-command cases (DOR-4440). */
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';
import { runtimePackageCommandConformance } from '@dorkos/test-utils';
import { setPackageCommandSource } from '../../shared/package-commands/package-command-source.js';
import { OpenCodeInstalledCommandBindings } from '../messaging/installed-command-bindings.js';
import { OpenCodeRuntime } from '../opencode-runtime.js';

let folder: Promise<string> | undefined;
const projectDir = () =>
  (folder ??= mkdtemp(path.join(tmpdir(), 'opencode-package-commands-')).then((dir) =>
    realpath(dir)
  ));

afterAll(async () => {
  setPackageCommandSource(undefined);
  if (folder) await rm(await folder, { recursive: true, force: true });
});

/** A sidecar that is never started: listing and resolving read no native state. */
const idle = {
  peekClient: () => null,
  getClient: async (): Promise<never> => {
    throw new Error('These cases never start the sidecar');
  },
};

runtimePackageCommandConformance('OpenCodeRuntime', {
  makeRuntime: () =>
    new OpenCodeRuntime({
      provider: {
        ...idle,
        installedCommands: new OpenCodeInstalledCommandBindings(() => tmpdir()),
      },
    }),
  makeUnwiredRuntime: () => new OpenCodeRuntime({ provider: idle }),
  projectDir,
  wire(projectRoot) {
    setPackageCommandSource({
      commandsIn: async (root) =>
        root === projectRoot
          ? [{ packageName: 'qa-hello', command: 'cmd', text: 'Inert greeting', revision: 'rev-1' }]
          : [],
    });
    return { name: 'qa-hello-cmd', unwire: () => setPackageCommandSource(undefined) };
  },
});
