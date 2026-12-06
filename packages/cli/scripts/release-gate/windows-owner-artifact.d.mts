/** Name of the externally attested handoff manifest. */
export const windowsOwnerManifestName: string;

/** Read the manifest bytes used by the release attestation check. */
export function readWindowsOwnerHandoffManifest(path: string): Promise<Buffer>;

/** Stage both verified owner pairs and return the build-time receipt pins. */
export function importWindowsOwnerArtifact(input: {
  directory: string;
  manifestSha256: string;
  serverDirectory: string;
}): Promise<Record<'x64' | 'arm64', string>>;

/** Bind both release images, or build for the local Windows host when no handoff was supplied. */
export function windowsOwnerBuildDefines(
  serverDirectory: string,
  host?: {
    platform: NodeJS.Platform;
    arch: NodeJS.Architecture;
    build: (input: { architecture: 'x64' | 'arm64'; scratchRoot: string }) => Promise<{
      artifact: Buffer;
      receipt: Buffer;
      receiptSha256: string;
    }>;
  }
): Promise<Record<string, string>>;
