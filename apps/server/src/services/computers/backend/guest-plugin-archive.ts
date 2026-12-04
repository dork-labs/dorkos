import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { OPENCODE_ARTIFACT } from './artifact-pins.js';
import archive from './opencode-plugin-archive.json' with { type: 'json' };

/** Read the exact Linux guest plugin shipped beside the server without unpacking it. */
export async function readGuestPluginArchive(directory: string, pin = archive): Promise<Buffer> {
  if (
    pin.target !== 'linux-arm64-glibc' ||
    !/^\d+\.\d+\.\d+$/.test(pin.version) ||
    pin.filename !== `opencode-plugin-${pin.version}-linux-arm64.tar.gz` ||
    !Number.isSafeInteger(pin.bytes) ||
    pin.bytes <= 0
  )
    throw new Error('Invalid OpenCode guest plugin archive pin');
  if (!OPENCODE_ARTIFACT.url.endsWith(`/v${pin.version}/opencode-linux-arm64.tar.gz`))
    throw new Error('OpenCode guest plugin version differs from the guest executable pin');
  const source = join(directory, pin.filename);
  const original = await lstat(source);
  if (!original.isFile() || original.size !== pin.bytes)
    throw new Error('Wrong OpenCode guest plugin archive size or type');
  const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = await file.stat();
    if (!current.isFile() || current.dev !== original.dev || current.ino !== original.ino)
      throw new Error('OpenCode guest plugin archive changed during open');
    // The end is inclusive. Read at most one extra byte if the file grows.
    const bytes = await buffer(file.createReadStream({ end: pin.bytes, autoClose: false }));
    if (
      bytes.length !== pin.bytes ||
      createHash('sha256').update(bytes).digest('hex') !== pin.sha256
    )
      throw new Error('Wrong OpenCode guest plugin archive digest');
    return bytes;
  } finally {
    await file.close();
  }
}

async function replaceFile(target: string, bytes: Buffer): Promise<void> {
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, bytes, { flag: 'wx' });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Stage the verified guest archive with its redistribution notices on every applicable build. */
export async function copyGuestPluginArchive(
  root: string,
  destination: string,
  pin = archive
): Promise<void> {
  const source = join(root, 'apps/server/src/services/computers/backend');
  const bytes = await readGuestPluginArchive(source, pin);
  const name = 'opencode-plugin-NOTICES.md';
  const notices = await readFile(join(source, name));
  if (!notices.toString('utf8').trim()) throw new Error('Empty OpenCode guest plugin notices');
  await replaceFile(join(destination, name), notices);
  await replaceFile(join(destination, pin.filename), bytes);
}
