import { setPackageCommandUploadSource } from '../../../lib/uploads/package-command-attachments.js';
import { configManager } from '../../../services/core/config-manager.js';
import { uploadHandler } from '../../../services/core/upload-handler.js';

/** Reuse the server's live upload settings and workspace directory for command files. */
export function wirePackageCommandUploads(): () => void {
  setPackageCommandUploadSource({
    limits: () => configManager.get('uploads'),
    directory: (cwd) => uploadHandler.getUploadDir(cwd),
  });
  return () => setPackageCommandUploadSource(undefined);
}
