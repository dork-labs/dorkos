import {
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import { matchesWindowsImage, PE_MACHINE } from './windows-image.js';

const WINDOWS_PACKAGE_BIN = 'bin/opencode.exe';

/**
 * The Windows executable the managed npm package installs alongside its own manifest.
 * @param provisionDir - The DorkOS-owned npm install directory.
 */
export function windowsManagedOpenCodePath(provisionDir: string): string {
  return path.join(provisionDir, 'node_modules', 'opencode-ai', WINDOWS_PACKAGE_BIN);
}

/** Check the PE architecture and that its declared headers fit in the file. */
function matchesWindowsImageHeader(binary: string, machine: number): boolean {
  // A directory or a nonregular path cannot be the vendor's copied executable.
  if (!statSync(binary).isFile()) return false;
  const file = openSync(binary, 'r');
  try {
    return matchesWindowsImage(machine, fstatSync(file).size, (into, offset) =>
      readSync(file, into, 0, into.length, offset)
    );
  } finally {
    closeSync(file);
  }
}

/**
 * Resolve the pinned wrapper's native file for this process architecture.
 * npm's generated .cmd remains install evidence, while the package's fixed
 * executable path is the one DorkOS can launch directly.
 *
 * @param provisionDir - The DorkOS-owned npm install directory.
 * @param version - The expected version of the opencode-ai wrapper.
 * @param arch - The architecture the wrapper installs for.
 */
export function resolveWindowsManagedOpenCode(
  provisionDir: string,
  version: string,
  arch: NodeJS.Architecture
): string | null {
  if (arch !== 'x64' && arch !== 'arm64') return null;
  const binary = windowsManagedOpenCodePath(provisionDir);
  try {
    const root = realpathSync(provisionDir);
    const shim = path.join(root, 'node_modules', '.bin', 'opencode.cmd');
    const manifestPath = path.join(root, 'node_modules', 'opencode-ai', 'package.json');
    const expected = windowsManagedOpenCodePath(root);
    if (
      !statSync(shim).isFile() ||
      path.relative(manifestPath, realpathSync(manifestPath)) !== '' ||
      !statSync(manifestPath).isFile() ||
      path.relative(expected, realpathSync(expected)) !== ''
    ) {
      return null;
    }
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      name?: unknown;
      version?: unknown;
      bin?: { opencode?: unknown };
    } | null;
    const entry = manifest?.bin?.opencode;
    if (
      manifest?.name !== 'opencode-ai' ||
      manifest.version !== version ||
      (entry !== WINDOWS_PACKAGE_BIN && entry !== `./${WINDOWS_PACKAGE_BIN}`)
    ) {
      return null;
    }
    return matchesWindowsImageHeader(expected, PE_MACHINE[arch]) ? binary : null;
  } catch {
    return null;
  }
}
