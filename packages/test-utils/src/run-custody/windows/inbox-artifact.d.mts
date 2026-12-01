type Architecture = 'x64' | 'arm64' | 'ia32';
type Selection = {
  readonly architecture: Architecture;
  readonly node: string;
  readonly manifestSha256: string;
};
type Artifact = {
  readonly architecture: Architecture;
  readonly machine: number;
  readonly sha256: string;
};

/** Check an inbox addon and independently selected build manifest. */
export function verifyWindowsInboxArtifact(input: {
  readonly manifest: Uint8Array;
  readonly artifact: Uint8Array;
  readonly expected: Selection & { readonly sources: Readonly<Record<string, Uint8Array>> };
}): Artifact;

/** Locate the verified native file without loading it. */
export function resolveWindowsInboxArtifact(
  selection: Selection & { readonly directory: string }
): Promise<Artifact & { readonly path: string }>;
