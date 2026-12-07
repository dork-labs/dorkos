import path from 'node:path';
import {
  resolveChildBundle,
  verifyDevChildBundle,
} from '../../services/core/child-bundle/child-bundle.js';
import {
  createPosixSidecarPort,
  POSIX_SIDECAR_CHILD,
} from '../../services/runtimes/opencode/sidecar-owner/posix-sidecar.js';
import {
  resolveWindowsSidecarOwner,
  type WindowsOwnerArchitecture,
} from '../../services/runtimes/opencode/sidecar-owner/windows-resource.js';
import { createWindowsSidecarPort } from '../../services/runtimes/opencode/sidecar-owner/windows-sidecar.js';
import { windowsDevOwnerResolver } from './opencode-windows-dev-owner.js';

type WindowsReceipts = Partial<Record<WindowsOwnerArchitecture, string>>;
declare const __OPENCODE_OWNER_RECEIPTS__: WindowsReceipts | undefined;

/** Select the matching build pin or checkout builder for use at managed start. */
export function windowsOwnerResolver(
  moduleUrl: string,
  architecture: NodeJS.Architecture,
  receipts: WindowsReceipts | undefined,
  dorkHome?: string
) {
  if (architecture !== 'x64' && architecture !== 'arm64') return;
  const dev =
    receipts === undefined && dorkHome
      ? windowsDevOwnerResolver(moduleUrl, architecture, dorkHome)
      : undefined;
  if (dev) return dev;
  // A missing pin must fail the managed start. Omitting the port would allow a direct launch.
  const manifestSha256 = receipts?.[architecture] ?? '';
  return () => resolveWindowsSidecarOwner({ moduleUrl, architecture, manifestSha256 });
}

/** Resolve lazily from this server module's own build pins and supported checkout layout. */
export function windowsHostOwnerResolver(dorkHome: string) {
  return windowsOwnerResolver(
    import.meta.url,
    process.arch,
    typeof __OPENCODE_OWNER_RECEIPTS__ === 'undefined' ? undefined : __OPENCODE_OWNER_RECEIPTS__,
    dorkHome
  );
}

/** Select the host's sidecar owner when registering the runtime. */
export function composeOpenCodeSidecarOwnership(dorkHome: string) {
  if (process.platform === 'win32') {
    const resolve = windowsHostOwnerResolver(dorkHome);
    return resolve && createWindowsSidecarPort(resolve);
  }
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
