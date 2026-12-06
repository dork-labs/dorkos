import { createHash } from 'node:crypto';
import path from 'node:path';
import { readPackageFileBytesWithin } from '@dorkos/shared/bounded-read';
import { type PackageCommandAttachment, type SendMessageRequest } from '@dorkos/shared/schemas';

type Uploads = NonNullable<
  Extract<NonNullable<SendMessageRequest['packageCommand']>, { kind: 'selected' }>['attachments']
>;

interface UploadSource {
  limits(): { maxFiles: number; maxFileSize: number };
  directory(cwd: string): string;
}

let source: UploadSource | undefined;

/** Wire the ordinary upload store for package commands at server startup. */
export function setPackageCommandUploadSource(uploads: UploadSource | undefined): void {
  source = uploads;
}

/** Resolve only the generated uploads in the chat's own workspace. */
export async function verifyPackageCommandAttachments(
  cwd: string | undefined,
  uploads: Uploads
): Promise<{ attachments: PackageCommandAttachment[]; note: string } | undefined> {
  const uploadsSource = source;
  if (!cwd || !path.isAbsolute(cwd) || !uploadsSource) return;
  const { maxFiles, maxFileSize } = uploadsSource.limits();
  if (
    uploads.length > maxFiles ||
    new Set(uploads.map((file) => file.filename)).size !== uploads.length
  )
    return;
  const folder = path.relative(cwd, uploadsSource.directory(cwd));
  const verified: PackageCommandAttachment[] = [];
  try {
    for (const file of uploads) {
      const bytes = await readPackageFileBytesWithin(
        cwd,
        path.join(folder, file.filename),
        maxFileSize,
        'The upload'
      );
      const digest = createHash('sha256').update(bytes).digest('hex');
      if (file.digest !== undefined && file.digest !== digest) return;
      verified.push({ filename: file.filename, digest });
    }
    return {
      attachments: verified,
      note:
        'Please read the following uploaded file(s):\n' +
        verified.map(({ filename }) => '- ' + path.join(folder, filename)).join('\n'),
    };
  } catch {
    return;
  }
}
