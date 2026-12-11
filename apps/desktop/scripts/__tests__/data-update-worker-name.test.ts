/**
 * The desktop build emits the data update's worker under the name the server
 * looks for, and unpacks that same file. A mismatch builds green and only shows
 * in a packaged app: the update falls back to the server's main thread, sends
 * no heartbeats, and the shell stops a long one after a minute.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { DATA_UPDATE_WORKER_FILE } from '../build-server-entry';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

/** Read a repo file. */
function read(relative: string): string {
  return readFileSync(path.join(ROOT, relative), 'utf8');
}

describe('data update worker name', () => {
  it('is the name packages/db resolves, and the file electron-builder unpacks', () => {
    const serverName = read('packages/db/src/data-update/run.ts').match(
      /export const DATA_UPDATE_WORKER_FILE = '([^']+)'/
    )?.[1];

    expect(serverName).toBeDefined();
    expect(DATA_UPDATE_WORKER_FILE).toBe(serverName);
    expect(read('apps/desktop/electron-builder.yml')).toContain(
      `'dist/server/${DATA_UPDATE_WORKER_FILE}'`
    );
  });
});
