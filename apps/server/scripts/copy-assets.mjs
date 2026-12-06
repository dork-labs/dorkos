/** Stage non-TypeScript assets for the standalone server. */
import { cp } from 'node:fs/promises';
import process from 'node:process';
import { copyGuestPluginArchive } from '../dist/services/computers/backend/guest-plugin-archive.js';

await cp('src/core-extensions', 'dist/core-extensions', { recursive: true });
if (process.platform === 'darwin' && process.arch === 'arm64')
  await copyGuestPluginArchive('../..', 'dist/services/computers/backend');
