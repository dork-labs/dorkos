/**
 * electron-builder unpacks the data update's worker under the name the build
 * emits and the server resolves (one constant, `packages/db`). The YAML is the
 * one place that name is written by hand; a mismatch builds green and only shows
 * in a packaged app, where the worker loads from inside `app.asar` or not at all.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { DATA_UPDATE_WORKER_FILE } from '../../../../packages/db/src/data-update/worker-file.js';

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('data update worker name', () => {
  it('is the file electron-builder unpacks', () => {
    const config = readFileSync(path.join(DESKTOP, 'electron-builder.yml'), 'utf8');
    expect(config).toContain(`'dist/server/${DATA_UPDATE_WORKER_FILE}'`);
  });
});
