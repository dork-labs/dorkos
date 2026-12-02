/** Verification and explicit loading for the prepared Windows inbox addon. */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { TextDecoder } from 'node:util';
import { checkedBytes, sameEntry } from './artifact-files.mjs';

const manifestName = 'custody_inbox.json';
const binaryName = 'custody_inbox.node';
const origin = 'packages/test-utils/native/windows-run-custody/inbox';
const inputNames = [
  'binding.gyp',
  'directory-binding.c',
  'private-directory.c',
  'private-directory.h',
  'private-record.c',
  'private-record.h',
];
const targets = new Map([
  ['x64', { machine: 0x8664, magic: 0x20b }],
  ['arm64', { machine: 0xaa64, magic: 0x20b }],
  ['ia32', { machine: 0x14c, magic: 0x10b }],
]);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const SHA256 = /^[a-f0-9]{64}$/u;
const NODE_VERSION = /^\d+\.\d+\.\d+$/u;

function record(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(value, keys) {
  return (
    record(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function requireWindowsAddon(artifact, target) {
  const image = new DataView(artifact.buffer, artifact.byteOffset, artifact.byteLength);
  const word = (offset) => image.getUint16(offset, true);
  const dword = (offset) => image.getUint32(offset, true);
  if (image.byteLength < 0x40 || word(0) !== 0x5a4d)
    throw new Error('Windows custody inbox addon has an invalid DOS header');
  const pe = dword(0x3c);
  const coff = pe + 4;
  const optional = coff + 20;
  if (pe < 0x40 || optional + 2 > image.byteLength || dword(pe) !== 0x4550)
    throw new Error('Windows custody inbox addon has an invalid PE header');
  const optionalSize = word(coff + 16);
  const flags = word(coff + 18);
  if (optionalSize < 2 || optional + optionalSize > image.byteLength || (flags & 0x2002) !== 0x2002)
    throw new Error('Windows custody inbox artifact is not a PE dynamic library');
  if (word(coff) !== target.machine || word(optional) !== target.magic)
    throw new Error('Windows custody inbox addon architecture does not match');
}

/** Check the exact reviewed manifest, current authored inputs, and native addon bytes. */
export function verifyWindowsInboxArtifact({ manifest, artifact, expected }) {
  const { architecture, node, manifestSha256, sources } = expected;
  const target = targets.get(architecture);
  if (
    !target ||
    typeof node !== 'string' ||
    !NODE_VERSION.test(node) ||
    typeof manifestSha256 !== 'string' ||
    !SHA256.test(manifestSha256) ||
    !exactKeys(sources, inputNames) ||
    !inputNames.every((name) => sources[name] instanceof Uint8Array)
  )
    throw new Error('Invalid Windows custody inbox artifact selection');
  if (digest(manifest) !== manifestSha256)
    throw new Error('Windows custody inbox manifest digest does not match the selected build');
  let data;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifest));
  } catch (error) {
    throw new Error('Windows custody inbox manifest is invalid', { cause: error });
  }
  if (
    !exactKeys(data, [
      'origin',
      'protocolVersion',
      'architecture',
      'node',
      'artifactSha256',
      'sourceSha256',
    ]) ||
    data.origin !== origin ||
    data.protocolVersion !== 1 ||
    data.architecture !== architecture ||
    data.node !== node
  )
    throw new Error(
      'Windows custody inbox manifest does not match the selected build protocol, Node or architecture'
    );
  if (
    !exactKeys(data.sourceSha256, inputNames) ||
    inputNames.some((name) => data.sourceSha256[name] !== digest(sources[name]))
  )
    throw new Error('Windows custody inbox addon does not match the current authored inputs');
  const sha256 = digest(artifact);
  if (sha256 !== data.artifactSha256)
    throw new Error('Windows custody inbox addon digest does not match the manifest');
  requireWindowsAddon(artifact, target);
  return { architecture, machine: target.machine, sha256 };
}

async function checkDirectory(directory) {
  const stat = await lstat(directory, { bigint: true });
  if (!stat.isDirectory() || (await realpath(directory)) !== directory)
    throw new Error('Windows custody inbox build directory must be canonical');
  const names = await readdir(directory);
  if (names.length !== 2 || !names.includes(manifestName) || !names.includes(binaryName))
    throw new Error(
      'Windows custody inbox build directory must contain only its addon and manifest'
    );
  return stat;
}

/** Snapshot the reviewed source and build inputs named by the inbox addon. */
export async function readWindowsInboxInputs(sourceRoot) {
  const root = await realpath(sourceRoot);
  return Object.fromEntries(
    await Promise.all(
      inputNames.map(async (name) => [name, await checkedBytes(join(root, name), 256 * 1024)])
    )
  );
}

/** The native inbox authored inputs in this installed workspace. */
export function windowsInboxSourceRoot() {
  return fileURLToPath(new URL('../../../native/windows-run-custody/inbox/', import.meta.url));
}

/** Bind a freshly built addon to the exact source bytes the build used. */
export function windowsInboxManifest({ architecture, node, artifact, sources }) {
  const manifest = Buffer.from(
    JSON.stringify(
      {
        origin,
        protocolVersion: 1,
        architecture,
        node,
        artifactSha256: digest(artifact),
        sourceSha256: Object.fromEntries(
          Object.entries(sources).map(([name, bytes]) => [name, digest(bytes)])
        ),
      },
      null,
      2
    ) + '\n'
  );
  const manifestSha256 = digest(manifest);
  verifyWindowsInboxArtifact({
    manifest,
    artifact,
    expected: { architecture, node, manifestSha256, sources },
  });
  return { manifest, manifestSha256 };
}

/** Locate the explicitly reviewed local files without building or loading a native module. */
export async function resolveWindowsInboxArtifact(selection) {
  return verifyPreparedWindowsInbox(selection, windowsInboxSourceRoot());
}

/** Load the locally selected, source-built addon only after verifying it for this process. */
export async function loadWindowsInboxAddon({ directory, manifestSha256 }) {
  const { arch, platform, versions } = process;
  if (platform !== 'win32' || !targets.has(arch))
    throw new Error('Windows custody inbox requires an eligible Windows Node installation');
  const { path } = await resolveWindowsInboxArtifact({
    directory,
    manifestSha256,
    architecture: arch,
    node: versions.node,
  });
  return createRequire(import.meta.url)(path);
}

/** Read a prepared pair against the workspace's authored inputs. */
export async function verifyPreparedWindowsInbox(selection, sourceRoot) {
  const { directory, architecture, node, manifestSha256 } = selection;
  if (typeof directory !== 'string' || !isAbsolute(directory))
    throw new Error('Windows custody inbox build directory must be absolute');
  try {
    const before = await checkDirectory(directory);
    const sources = await readWindowsInboxInputs(sourceRoot);
    const path = join(directory, binaryName);
    const identity = verifyWindowsInboxArtifact({
      manifest: await checkedBytes(join(directory, manifestName), 8 * 1024),
      artifact: await checkedBytes(path, 8 * 1024 * 1024),
      expected: { architecture, node, manifestSha256, sources },
    });
    if (!sameEntry(before, await checkDirectory(directory)))
      throw new Error('Windows custody inbox build directory changed while reading');
    return { path, ...identity };
  } catch (error) {
    if (error?.code === 'ENOENT')
      throw new Error('The prepared Windows custody inbox addon or authored sources are missing', {
        cause: error,
      });
    throw error;
  }
}
