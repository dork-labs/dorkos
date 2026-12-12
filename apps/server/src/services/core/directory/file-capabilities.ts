/**
 * The file browser's doors on `/api/files`, as one capability domain (DOR-4978):
 * reading a text file (`file-read-capabilities.ts`), the save
 * (`file-save-capability.ts`), the changes to a folder
 * (`file-entry-capabilities.ts`) and the two lists (`file-list-capabilities.ts`).
 * The media bytes stay a hand route in `routes/files.ts`.
 *
 * @module services/core/directory/file-capabilities
 */
import type { CapabilityDomain } from '../capabilities/capability-definition.js';
import {
  filesCopyCapability,
  filesCreateCapability,
  filesDeleteCapability,
  filesRenameCapability,
  filesRevealCapability,
} from './file-entry-capabilities.js';
import { filesListCapability, filesListTreeCapability } from './file-list-capabilities.js';
import { filesReadTextCapability } from './file-read-capabilities.js';
import { filesSaveCapability } from './file-save-capability.js';

/** The file browser; on every server, since every chat has a folder. The save says so itself until boot hands it the writer. */
export const filesDomain: CapabilityDomain = {
  name: 'files',
  capabilities: [
    filesListCapability,
    filesListTreeCapability,
    filesReadTextCapability,
    filesSaveCapability,
    filesCreateCapability,
    filesDeleteCapability,
    filesRenameCapability,
    filesCopyCapability,
    filesRevealCapability,
  ],
};
