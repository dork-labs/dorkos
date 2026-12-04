import { useCallback } from 'react';
import { useFileUpload } from '@/layers/features/chat';

/** Upload the selected files and keep their instructions tied to the outgoing turn. */
export function useSessionUploads(cwd: string | null) {
  const fileUpload = useFileUpload();

  const fileTransformContent = useCallback(
    async (
      content: string,
      commandFiles?: (filenames: string[], accepted: () => void) => void
    ): Promise<string> => {
      let result = content;

      if (fileUpload.hasPendingFiles) {
        const savedPaths = await fileUpload.uploadAndGetPaths();
        const relativePaths = cwd
          ? savedPaths.map((p) => (p.startsWith(cwd) ? p.slice(cwd.length).replace(/^\//, '') : p))
          : savedPaths;

        if (relativePaths.length > 0) {
          const fileList = relativePaths.map((p) => `- ${p}`).join('\n');
          const note = 'Please read the following uploaded file(s):\n' + fileList;
          const consumed = () => {
            for (const file of fileUpload.pendingFiles) fileUpload.removeFile(file.id);
          };
          if (commandFiles)
            commandFiles(
              savedPaths.map((path) => path.split(/[\\/]/u).at(-1)!),
              consumed
            );
          else {
            result = note + '\n\n' + result;
            consumed();
          }
        }
      }

      return result;
    },
    [fileUpload, cwd]
  );

  return { fileUpload, fileTransformContent };
}
