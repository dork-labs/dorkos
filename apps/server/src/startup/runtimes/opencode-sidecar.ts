import path from 'node:path';
import {
  resolveChildBundle,
  verifyDevChildBundle,
} from '../../services/core/child-bundle/child-bundle.js';
import {
  createPosixSidecarPort,
  POSIX_SIDECAR_CHILD,
} from '../../services/runtimes/opencode/sidecar-owner/posix-sidecar.js';

/** Own the ordinary host sidecar group on supported POSIX systems. */
export function composeOpenCodeSidecarOwnership(dorkHome: string) {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return;
  return createPosixSidecarPort(async () => {
    const file = await resolveChildBundle({
      fileName: POSIX_SIDECAR_CHILD,
      sources: [
        '../../services/runtimes/opencode/sidecar-owner/anchor-entry.ts',
        '../../services/runtimes/opencode/sidecar-owner/anchor-entry.js',
      ],
      devCacheDir: path.join(dorkHome, 'runtime-child-bundles'),
      moduleUrl: import.meta.url,
      description: 'OpenCode sidecar owner',
    });
    if (!(await verifyDevChildBundle(file))) throw new Error('OpenCode sidecar owner changed');
    return file;
  });
}
