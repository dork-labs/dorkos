/** Verified release handoff and local Windows builds of the OpenCode owner for the CLI. */
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { checkedBytes } from '../../../test-utils/src/run-custody/windows/artifact-files.mjs';
import { windowsCustodySha256 } from '../../../test-utils/src/run-custody/windows/build-inputs.mjs';
import {
  buildWindowsOpenCodeOwner,
  readWindowsOwnerSources,
  windowsOwnerArchitectures,
  windowsOwnerFileNames,
  windowsOwnerReceipt,
} from '../../../../scripts/windows-opencode-owner.mjs';

/** Name of the externally attested handoff manifest. */
export const windowsOwnerManifestName = 'windows-owner-handoff.json';
const sha256 = /^[a-f0-9]{64}$/;
const imageLimit = 8 * 1024 * 1024;
const manifestLimit = 8192;

/** Read the manifest bytes used by the release attestation check. */
export function readWindowsOwnerHandoffManifest(path) {
  return checkedBytes(path, manifestLimit);
}

async function stageOwner(directory, architecture, { artifact, receipt, receiptSha256 }) {
  const names = windowsOwnerFileNames(architecture);
  await writeFile(join(directory, names.image), artifact, { flag: 'wx' });
  await writeFile(join(directory, names.receipt), receipt, { flag: 'wx' });
  return receiptSha256;
}

/** Produce both supported architecture pairs and the manifest that binds their receipts. */
export async function exportWindowsOwnerArtifact(directory) {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('The Windows CLI owner producer requires a Windows x64 host');
  const parent = await realpath(dirname(directory));
  const output = join(parent, basename(directory));
  await mkdir(output);
  try {
    const pins = {};
    for (const architecture of windowsOwnerArchitectures) {
      const built = await buildWindowsOpenCodeOwner({ architecture, scratchRoot: parent });
      pins[architecture] = await stageOwner(output, architecture, built);
    }
    const manifest = JSON.stringify({ version: 1, receipts: pins }) + '\n';
    await writeFile(join(output, windowsOwnerManifestName), manifest, { flag: 'wx' });
    return windowsCustodySha256(manifest);
  } catch (error) {
    await rm(output, { recursive: true, force: true });
    throw error;
  }
}

/** Read both architecture pairs against the external pin and the current source. */
async function readWindowsOwnerArtifact({ directory, manifestSha256 }) {
  if (typeof manifestSha256 !== 'string' || !sha256.test(manifestSha256))
    throw new Error('An independent Windows CLI owner handoff digest is required');
  const root = await realpath(directory);
  const manifest = await readWindowsOwnerHandoffManifest(join(root, windowsOwnerManifestName));
  if (windowsCustodySha256(manifest) !== manifestSha256)
    throw new Error('Windows CLI owner handoff differs from the producer manifest');

  const { version, receipts } = JSON.parse(manifest);
  if (
    version !== 1 ||
    !receipts ||
    Object.keys(receipts).length !== windowsOwnerArchitectures.length ||
    windowsOwnerArchitectures.some(
      (architecture) =>
        typeof receipts[architecture] !== 'string' || !sha256.test(receipts[architecture])
    )
  )
    throw new Error('Windows CLI owner handoff needs exactly the two architecture receipts');

  const sources = await readWindowsOwnerSources();
  return Promise.all(
    windowsOwnerArchitectures.map(async (architecture) => {
      const names = windowsOwnerFileNames(architecture);
      const files = await Promise.all([
        checkedBytes(join(root, names.image), imageLimit),
        checkedBytes(join(root, names.receipt), manifestLimit),
      ]);
      const [artifact, receipt] = files;
      const receiptSha256 = receipts[architecture];
      if (windowsCustodySha256(receipt) !== receiptSha256)
        throw new Error('Windows CLI owner receipt differs from the handoff');
      const { compiler } = JSON.parse(receipt);
      const expected = windowsOwnerReceipt({ architecture, compiler, artifact, sources });
      if (!receipt.equals(expected))
        throw new Error('Windows CLI owner files differ from the same-source production build');
      return { architecture, artifact, receipt, receiptSha256 };
    })
  );
}

/** Stage only verified files, returning the receipt pins for the CLI server bundle. */
export async function importWindowsOwnerArtifact({ directory, manifestSha256, serverDirectory }) {
  const owners = await readWindowsOwnerArtifact({ directory, manifestSha256 });
  await mkdir(serverDirectory, { recursive: true });
  const pins = {};
  for (const owner of owners)
    pins[owner.architecture] = await stageOwner(serverDirectory, owner.architecture, owner);
  return pins;
}

/** Bind both release images, or build for the local Windows host when no handoff was supplied. */
export async function windowsOwnerBuildDefines(
  serverDirectory,
  { platform = process.platform, arch = process.arch, build = buildWindowsOpenCodeOwner } = {}
) {
  const directory = process.env.DORKOS_WINDOWS_OWNER_ARTIFACT_DIRECTORY;
  const manifestSha256 = process.env.DORKOS_WINDOWS_OWNER_ARTIFACT_SHA256;
  let pins;
  if (directory !== undefined || manifestSha256 !== undefined) {
    if (!directory || !manifestSha256)
      throw new Error(
        'The Windows OpenCode release artifact requires both its directory and manifest hash'
      );
    pins = await importWindowsOwnerArtifact({ directory, manifestSha256, serverDirectory });
  } else {
    if (platform !== 'win32' || !windowsOwnerArchitectures.includes(arch)) return {};
    await mkdir(serverDirectory, { recursive: true });
    const built = await build({ architecture: arch, scratchRoot: serverDirectory });
    pins = { [arch]: await stageOwner(serverDirectory, arch, built) };
  }
  return { __OPENCODE_OWNER_RECEIPTS__: JSON.stringify(pins) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw new Error('Expected a Windows CLI owner handoff directory');
  process.stdout.write((await exportWindowsOwnerArtifact(resolve(process.argv[2]))) + '\n');
}
