import { createHash } from 'node:crypto';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { resolveAsarUnpacked } from '../../shared/asar-path.js';
import { matchesWindowsImage, PE_MACHINE } from '../providers/windows-image.js';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const packed = /\.asar[\\/]/i;
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const receipt = z.object({
  origin: z.literal('dorkos/opencode-owner'),
  sourceOrigin: z.literal('packages/test-utils/native/windows-run-custody'),
  protocolVersion: z.literal(1),
  architecture: z.enum(['x64', 'arm64']),
  machine: z.number(),
  artifactBytes: z
    .int()
    .positive()
    .max(8 * 1024 * 1024),
  artifactSha256: sha256,
  sourceSha256: z.record(z.string(), sha256).refine((files) => Object.keys(files).length > 0),
  compiler: z.string().trim().min(1),
  sdk: z.string().trim().min(1),
});

/** The managed Windows OpenCode package architectures. */
export type WindowsOwnerArchitecture = 'x64' | 'arm64';

const ownerFiles = {
  x64: { image: 'opencode-owner-win32-x64.exe', receipt: 'opencode-owner-win32-x64.json' },
  arm64: { image: 'opencode-owner-win32-arm64.exe', receipt: 'opencode-owner-win32-arm64.json' },
} as const;

/** The verified pair that sits beside the server bundle or its development cache entry. */
export function windowsSidecarOwnerFiles(architecture: WindowsOwnerArchitecture) {
  return ownerFiles[architecture];
}

// Identity and length must survive the bounded read. npm may hard-link
// installed package files, so link count alone does not establish identity.
async function readPhysical(file: string, size: number) {
  if (relative(file, await realpath(file)) !== '')
    throw new Error('OpenCode sidecar owner is outside its package');
  const handle = await open(file, 'r');
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size !== BigInt(size))
      throw new Error('OpenCode sidecar owner size differs from the build');
    const bytes = Buffer.alloc(size);
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await handle.read(bytes, offset, size - offset, offset);
      if (!bytesRead) throw new Error('OpenCode sidecar owner is incomplete');
      offset += bytesRead;
    }
    const after = await lstat(file, { bigint: true });
    if (
      !after.isFile() ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs ||
      before.size !== after.size ||
      relative(file, await realpath(file)) !== ''
    )
      throw new Error('OpenCode sidecar owner changed while reading');
    return bytes;
  } finally {
    await handle.close();
  }
}

/** Verify the adjacent receipt against a build-supplied pin on every managed start. */
export async function resolveWindowsSidecarOwner({
  moduleUrl,
  architecture,
  manifestSha256,
}: {
  moduleUrl: string;
  architecture: NodeJS.Architecture;
  manifestSha256: string;
}): Promise<string> {
  if (architecture !== 'x64' && architecture !== 'arm64')
    throw new Error('Unsupported Windows architecture for the OpenCode sidecar owner');
  if (!sha256.safeParse(manifestSha256).success)
    throw new Error('Missing build digest for the OpenCode sidecar owner');

  const names = windowsSidecarOwnerFiles(architecture);
  const manifest = fileURLToPath(new URL(names.receipt, moduleUrl));
  // Electron reads the original receipt inside app.asar. Only the image is unpacked.
  const info = await lstat(manifest);
  if (!info.isFile() || info.size < 1 || info.size > 8192)
    throw new Error('Invalid OpenCode sidecar owner receipt');
  const record = packed.test(manifest)
    ? await readFile(manifest)
    : await readPhysical(manifest, info.size);
  if (record.length !== info.size || digest(record) !== manifestSha256)
    throw new Error('OpenCode sidecar owner receipt differs from the build');
  const parsed = receipt.safeParse(JSON.parse(record.toString('utf8')));
  if (
    !parsed.success ||
    parsed.data.architecture !== architecture ||
    parsed.data.machine !== PE_MACHINE[architecture]
  )
    throw new Error('Invalid OpenCode sidecar owner receipt');
  const { artifactBytes, artifactSha256, machine } = parsed.data;
  const file = resolveAsarUnpacked(fileURLToPath(new URL(names.image, moduleUrl)));
  if (packed.test(file)) throw new Error('Missing unpacked OpenCode sidecar owner');
  const bytes = await readPhysical(file, artifactBytes);
  if (
    digest(bytes) !== artifactSha256 ||
    !matchesWindowsImage(machine, bytes.length, (into, offset) => bytes.copy(into, 0, offset), true)
  )
    throw new Error('OpenCode sidecar owner image differs from the build');
  return file;
}
