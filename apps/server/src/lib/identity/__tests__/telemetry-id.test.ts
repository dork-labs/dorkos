/**
 * The usage-data id (DOR-5010), on a real temp data folder: seeded once from
 * the install id, never seeded again once forgotten, and changed or put back
 * only through rotate and restore, which every listener hears.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { INSTANCE_ID_FILENAME } from '../../instance-id.js';
import {
  getOrCreateTelemetryId,
  onTelemetryIdChange,
  resetTelemetryIdForTests,
  restoreTelemetryId,
  rotateTelemetryId,
} from '../telemetry-id.js';

const INSTALL_ID = '11111111-2222-4333-8444-555555555555';
// File names are part of the on-disk contract, so the test spells them out.
const TELEMETRY_ID_FILENAME = 'telemetry-id';
const TELEMETRY_ID_SEEDED_MARKER = 'telemetry-id.seeded';

let dorkHome: string;

function readFile(name: string): string {
  return fs.readFileSync(path.join(dorkHome, name), 'utf8').trim();
}

beforeEach(() => {
  resetTelemetryIdForTests();
  dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'telemetry-id-'));
  fs.writeFileSync(path.join(dorkHome, INSTANCE_ID_FILENAME), INSTALL_ID);
});

afterEach(() => {
  fs.rmSync(dorkHome, { recursive: true, force: true });
});

describe('getOrCreateTelemetryId', () => {
  it('seeds from the install id on first use and records that it did', async () => {
    expect(await getOrCreateTelemetryId(dorkHome)).toBe(INSTALL_ID);
    expect(readFile(TELEMETRY_ID_FILENAME)).toBe(INSTALL_ID);
    expect(fs.existsSync(path.join(dorkHome, TELEMETRY_ID_SEEDED_MARKER))).toBe(true);
  });

  it('stays the same across calls and across a restart', async () => {
    const first = await getOrCreateTelemetryId(dorkHome);
    expect(await getOrCreateTelemetryId(dorkHome)).toBe(first);
    resetTelemetryIdForTests();
    expect(await getOrCreateTelemetryId(dorkHome)).toBe(first);
  });

  it('once seeded, a missing id file gets a new random id, never the install id again', async () => {
    await getOrCreateTelemetryId(dorkHome);
    fs.rmSync(path.join(dorkHome, TELEMETRY_ID_FILENAME));
    resetTelemetryIdForTests();

    const id = await getOrCreateTelemetryId(dorkHome);
    expect(id).not.toBe(INSTALL_ID);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(readFile(TELEMETRY_ID_FILENAME)).toBe(id);
    expect(readFile(INSTANCE_ID_FILENAME)).toBe(INSTALL_ID);
  });

  it('an unwritable data folder gets one id for this run only, not the install id', async () => {
    const blocker = path.join(dorkHome, 'not-a-folder');
    fs.writeFileSync(blocker, '');
    const unwritable = path.join(blocker, 'home');

    const id = await getOrCreateTelemetryId(unwritable);
    expect(id).not.toBe(INSTALL_ID);
    expect(await getOrCreateTelemetryId(unwritable)).toBe(id);
  });
});

describe('rotateTelemetryId and restoreTelemetryId', () => {
  it('rotate writes a new id, reports both, and every listener hears it', async () => {
    const heard = vi.fn();
    onTelemetryIdChange(heard);

    const { previous, current } = await rotateTelemetryId(dorkHome);

    expect(previous).toBe(INSTALL_ID);
    expect(current).not.toBe(previous);
    expect(readFile(TELEMETRY_ID_FILENAME)).toBe(current);
    expect(await getOrCreateTelemetryId(dorkHome)).toBe(current);
    expect(heard).toHaveBeenCalledWith(current);
    // The install id itself never changes.
    expect(readFile(INSTANCE_ID_FILENAME)).toBe(INSTALL_ID);
  });

  it('restore puts the previous id back and every listener hears it', async () => {
    const { previous } = await rotateTelemetryId(dorkHome);
    const heard = vi.fn();
    onTelemetryIdChange(heard);

    await restoreTelemetryId(dorkHome, previous);

    expect(readFile(TELEMETRY_ID_FILENAME)).toBe(previous);
    expect(await getOrCreateTelemetryId(dorkHome)).toBe(previous);
    expect(heard).toHaveBeenCalledWith(previous);
  });

  it('a listener that stopped listening hears nothing, and one that throws stops no other', async () => {
    const stopped = vi.fn();
    const after = vi.fn();
    onTelemetryIdChange(() => {
      throw new Error('listener failed');
    });
    const stop = onTelemetryIdChange(stopped);
    onTelemetryIdChange(after);
    stop();

    await rotateTelemetryId(dorkHome);

    expect(stopped).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledTimes(1);
  });
});
