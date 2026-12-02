import type { Buffer } from 'node:buffer';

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

/** The record operations available on a verified, test-only Windows inbox addon. */
export interface WindowsInboxAddon {
  create(path: string): object;
  open(path: string): object;
  verify(lease: object, path: string): void;
  close(lease: object): void;
  removeEmpty(lease: object): void;
  writeRecord(
    lease: object,
    kind: 'request' | 'cancel' | 'reply',
    id: string,
    bytes: Buffer
  ): Promise<void>;
  claimRecord(lease: object, kind: 'request' | 'cancel', id: string): Promise<Buffer | undefined>;
  readReply(lease: object, id: string): Promise<Buffer | undefined>;
  replaceReadyReply(lease: object, id: string, expected: Buffer, bytes: Buffer): Promise<void>;
  removeReply(lease: object, id: string): Promise<void>;
}

/** Load the reviewed addon for the current Windows Node and architecture. */
export function loadWindowsInboxAddon(selection: {
  readonly directory: string;
  readonly manifestSha256: string;
}): Promise<WindowsInboxAddon>;
