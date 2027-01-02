import { useEffect, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { X, File as FileIcon, AlertCircle } from 'lucide-react';
import { cn } from '@/layers/shared/lib';
import { Spinner, TOUCH_HIT_AREA } from '@/layers/shared/ui';
import type { PendingFile } from '../model/pending-file';

/** Check if a File is an image by MIME type. */
function isImageFile(file: File): boolean {
  return file.type.startsWith('image/');
}

/** Fallback reason for a failed upload that carried no message. */
const GENERIC_UPLOAD_ERROR = 'This file didn’t upload';

interface ComposerAttachmentsProps {
  files: PendingFile[];
  onRemove: (id: string) => void;
  /** Put a failed file back in line for the next send. Omit to hide the retry. */
  onRetry?: (id: string) => void;
  /**
   * Stop the upload in flight. Takes no id because there is only ever one
   * request: every queued file goes up in a single batch, so any uploading
   * chip's control ends the same one. Omit where the host cannot cancel.
   */
  onCancel?: () => void;
}

/**
 * Horizontal bar of file chips showing pending uploads with status indicators.
 *
 * A failed upload states its reason on the chip and offers a retry. It used to
 * render a bare red icon with no words, so a person had no way to know the
 * attachment never arrived — and the send went out without it (DOR-480).
 *
 * While a chip is uploading its X cancels the request instead of removing the
 * row. Removing the row was the honest-looking option and the wrong one: the
 * chip vanished while the bytes kept flowing (DOR-494).
 *
 * A chip never grows past the bar: its words give way first. On a phone the
 * reason sits under the name and wraps, because there is no hover to read a
 * cut-off one.
 */
export function ComposerAttachments({
  files,
  onRemove,
  onRetry,
  onCancel,
}: ComposerAttachmentsProps) {
  // Which images are on the bar, as a value that changes only when they do. The
  // array's identity cannot serve: every upload progress tick rebuilds it
  // (`prev.map(...)` in use-file-upload), so a memo keyed on it minted a fresh
  // URL for the same bytes and revoked the one the <img> was still pointing at,
  // many times a second, per image.
  //
  // Ids are enough because a `PendingFile` never swaps the `File` it was created
  // with — a retry rewrites `status` and clears `error`, and progress rewrites
  // `progress`; both carry `f.file` through untouched.
  const imageIds = files
    .filter((f) => isImageFile(f.file))
    .map((f) => f.id)
    .join(' ');

  const thumbnailUrls = useMemo(() => {
    const urls = new Map<string, string>();
    for (const f of files) {
      if (isImageFile(f.file)) urls.set(f.id, URL.createObjectURL(f.file));
    }
    return urls;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `imageIds` IS the identity of the images in `files`; depending on the array itself is the bug above
  }, [imageIds]);

  // Revoke a generation of URLs once the set of images has moved on, or the bar
  // has gone away.
  useEffect(() => {
    return () => {
      for (const url of thumbnailUrls.values()) URL.revokeObjectURL(url);
    };
  }, [thumbnailUrls]);

  return (
    <div className="flex flex-wrap gap-1.5 px-1 pb-1.5 max-md:gap-2">
      <AnimatePresence>
        {files.map((file) => {
          const thumbUrl = thumbnailUrls.get(file.id);
          const failed = file.status === 'error';
          const cancelable = file.status === 'uploading' && onCancel !== undefined;

          return (
            <motion.div
              key={file.id}
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              transition={{ duration: 0.15 }}
              className={cn(
                'flex max-w-full min-w-0 items-center gap-1 rounded-md px-2 py-1 text-xs max-md:min-h-9',
                failed ? 'bg-destructive/10 border-destructive/40 border' : 'bg-muted'
              )}
            >
              {file.status === 'uploading' ? (
                <Spinner size="xs" className="text-muted-foreground" />
              ) : failed ? (
                <AlertCircle className="text-destructive size-(--size-icon-xs) shrink-0" />
              ) : thumbUrl ? (
                <img src={thumbUrl} alt="" className="size-5 shrink-0 rounded object-cover" />
              ) : (
                <FileIcon className="text-muted-foreground size-(--size-icon-xs)" />
              )}

              <span className="flex min-w-0 flex-col md:flex-row md:items-center md:gap-1">
                <span className={cn('truncate md:max-w-32', !failed && 'max-md:max-w-32')}>
                  {file.file.name}
                </span>
                {failed && (
                  <span
                    className="text-destructive max-md:line-clamp-4 max-md:break-words md:max-w-44 md:truncate"
                    title={file.error ?? GENERIC_UPLOAD_ERROR}
                  >
                    {file.error ?? GENERIC_UPLOAD_ERROR}
                  </span>
                )}
              </span>

              {file.status === 'uploading' && (
                <span className="text-muted-foreground tabular-nums">{file.progress}%</span>
              )}

              {failed && onRetry && (
                <button
                  type="button"
                  onClick={() => onRetry(file.id)}
                  className={cn(
                    TOUCH_HIT_AREA,
                    'focus-ring text-foreground ml-0.5 shrink-0 rounded-sm font-medium underline decoration-dotted underline-offset-2'
                  )}
                  aria-label={`Try uploading ${file.file.name} again`}
                >
                  Try again
                </button>
              )}

              <button
                type="button"
                onClick={cancelable ? onCancel : () => onRemove(file.id)}
                // The wider phone gap keeps this 44px tap area off "Try again".
                className={cn(
                  TOUCH_HIT_AREA,
                  'focus-ring text-muted-foreground hover:text-foreground -mr-0.5 ml-0.5 shrink-0 rounded-sm p-0.5',
                  failed && onRetry && 'max-md:ml-2'
                )}
                aria-label={
                  cancelable ? `Cancel upload of ${file.file.name}` : `Remove ${file.file.name}`
                }
              >
                <X className="size-3 max-md:size-5" />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
