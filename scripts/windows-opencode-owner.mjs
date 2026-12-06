/** Build inputs shared by Windows Desktop and the Windows CLI release producer. */
import { Buffer } from 'node:buffer';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkedBytes } from '../packages/test-utils/src/run-custody/windows/artifact-files.mjs';
import {
  prepareWindowsCustodyManifest,
  readWindowsCustodySources,
  WINDOWS_CUSTODY_SDK,
  WINDOWS_CUSTODY_SOURCES,
  WINDOWS_CUSTODY_TARGETS,
  windowsCustodySha256,
} from '../packages/test-utils/src/run-custody/windows/build-inputs.mjs';

const sourceRoot = fileURLToPath(
  new URL('../packages/test-utils/native/windows-run-custody/', import.meta.url)
);

/** Windows architectures with a managed OpenCode package. */
export const windowsOwnerArchitectures = Object.freeze(['x64', 'arm64']);

/** Read the reviewed native sources from this checkout. */
export function readWindowsOwnerSources() {
  return readWindowsCustodySources(sourceRoot);
}

/** File names alongside the production server entry. */
export function windowsOwnerFileNames(architecture) {
  if (!windowsOwnerArchitectures.includes(architecture))
    throw new Error('Unsupported Windows OpenCode owner architecture');
  const stem = 'opencode-owner-win32-' + architecture;
  return { image: stem + '.exe', receipt: stem + '.json' };
}

/** Encode the canonical production receipt from the verified build inputs. */
export function windowsOwnerReceipt({ architecture, compiler, artifact, sources }) {
  windowsOwnerFileNames(architecture);
  const { manifest } = prepareWindowsCustodyManifest({
    architecture,
    compiler,
    sdk: WINDOWS_CUSTODY_SDK,
    artifact,
    sources,
  });
  const { origin: sourceOrigin, ...facts } = JSON.parse(manifest);
  return Buffer.from(
    JSON.stringify({
      origin: 'dorkos/opencode-owner',
      sourceOrigin,
      ...facts,
      artifactBytes: artifact.length,
    }) + '\n'
  );
}

/** Compile the production owner from this checkout into a disposable directory. */
export async function buildWindowsOpenCodeOwner({ architecture, scratchRoot }) {
  const names = windowsOwnerFileNames(architecture);
  const target = WINDOWS_CUSTODY_TARGETS.find((item) => item.architecture === architecture);
  const { discoverWindowsCustodyToolchain, compileWindowsCustodyConsole } =
    await import('../packages/test-utils/src/run-custody/windows/build.mjs');
  const tools = await discoverWindowsCustodyToolchain();
  const sources = await readWindowsOwnerSources();
  const scratch = await mkdtemp(join(scratchRoot, '.opencode-owner-'));
  try {
    for (const [name, bytes] of Object.entries(sources))
      await writeFile(join(scratch, name), bytes, { flag: 'wx' });
    const { compiler } = await compileWindowsCustodyConsole(
      tools,
      target,
      scratch,
      WINDOWS_CUSTODY_SOURCES,
      names.image
    );
    const current = await readWindowsOwnerSources();
    if (Object.entries(sources).some(([name, bytes]) => !bytes.equals(current[name])))
      throw new Error('OpenCode owner source changed while packaging');

    const artifact = await checkedBytes(join(scratch, names.image), 8 * 1024 * 1024);
    const receipt = windowsOwnerReceipt({ architecture, compiler, artifact, sources });
    return {
      artifact,
      receipt,
      names,
      artifactSha256: windowsCustodySha256(artifact),
      receiptSha256: windowsCustodySha256(receipt),
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
