import process from 'node:process';
import { resolveWindowsCustodyArtifact } from './artifact.mjs';
import { WINDOWS_CUSTODY_INPUTS, WINDOWS_CUSTODY_PROTOCOL } from './build-inputs.mjs';

/** Verify the prebuilt guardian against the runner's digest and this checkout's inputs. */
export async function resolvePreparedWindowsGuardian(manifestSha256) {
  if (process.platform !== 'win32') throw new Error('Windows custody requires a Windows host');
  const artifact = await resolveWindowsCustodyArtifact({
    architecture: process.arch,
    protocolVersion: WINDOWS_CUSTODY_PROTOCOL,
    sourceFiles: WINDOWS_CUSTODY_INPUTS,
    manifestSha256,
  });
  return artifact.path;
}
