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

const WINDOWS_PACKAGE_BIN = 'bin/opencode.exe';
const PE_MACHINE = { x64: 0x8664, arm64: 0xaa64 } as const;
const PE_OPTIONAL_HEADER_OFFSET = 24; // Four-byte signature and 20-byte COFF header.
const PE32_PLUS_FIXED_OPTIONAL_SIZE = 112;
const PE_SECTION_HEADER_SIZE = 40;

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
    const headers = Buffer.alloc(64);
    const size = fstatSync(file).size;
    if (readSync(file, headers, 0, headers.length, 0) !== headers.length) return false;
    if (headers.toString('ascii', 0, 2) !== 'MZ') return false;
    const offset = headers.readUInt32LE(0x3c);
    const pe = Buffer.alloc(PE_OPTIONAL_HEADER_OFFSET + 2);
    if (offset < headers.length || offset > size - pe.length) return false;
    if (readSync(file, pe, 0, pe.length, offset) !== pe.length) return false;
    const sections = pe.readUInt16LE(6);
    const optionalSize = pe.readUInt16LE(20);
    const flags = pe.readUInt16LE(22);
    const headersEnd =
      offset + PE_OPTIONAL_HEADER_OFFSET + optionalSize + sections * PE_SECTION_HEADER_SIZE;
    return (
      pe.readUInt32LE(0) === 0x00004550 &&
      pe.readUInt16LE(4) === machine &&
      optionalSize >= PE32_PLUS_FIXED_OPTIONAL_SIZE &&
      sections > 0 &&
      headersEnd <= size &&
      (flags & 0x0002) !== 0 && // Executable image.
      (flags & 0x2000) === 0 && // The image is not a DLL.
      pe.readUInt16LE(PE_OPTIONAL_HEADER_OFFSET) === 0x020b // A 64-bit optional header.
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
