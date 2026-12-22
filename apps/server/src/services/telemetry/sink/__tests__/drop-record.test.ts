/**
 * The local drop record (DOR-5655): every payload the registry check refuses
 * is counted in the data directory, by name only, and a broken record never
 * breaks a sender.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { TELEMETRY_DROPS_FILENAME } from '@dorkos/shared/telemetry-drop-record';
import { checkTelemetryPayload, setTelemetryDropListener } from '@dorkos/shared/telemetry-registry';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { recordTelemetryDropsIn } from '../drop-record.js';

let dorkHome: string;

beforeEach(() => {
  dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'telemetry-drops-'));
  recordTelemetryDropsIn(dorkHome);
});

afterEach(() => {
  setTelemetryDropListener(null);
  fs.rmSync(dorkHome, { recursive: true, force: true });
});

function record(): unknown {
  return JSON.parse(fs.readFileSync(path.join(dorkHome, TELEMETRY_DROPS_FILENAME), 'utf8'));
}

describe('the telemetry drop record', () => {
  it('counts each refused payload by name, and never what it held', () => {
    checkTelemetryPayload('heartbeat_sent', { instanceId: 'not-a-uuid', secret: 'hunter2' });
    checkTelemetryPayload('heartbeat_sent', {});
    checkTelemetryPayload('package_installed', {});

    const saved = record() as { since: string; counts: Record<string, number> };
    expect(saved.counts).toEqual({ heartbeat_sent: 2, package_installed: 1 });
    expect(Number.isNaN(Date.parse(saved.since))).toBe(false);
    expect(JSON.stringify(saved)).not.toContain('hunter2');
  });

  it.each([
    ['not JSON', 'not json'],
    [
      'a name with control characters',
      JSON.stringify({ since: '2026-12-18T00:00:00.000Z', counts: { '\u001b[2Jx': 1 } }),
    ],
  ])('starts over from %s and still refuses the payload', (_label, text) => {
    fs.writeFileSync(path.join(dorkHome, TELEMETRY_DROPS_FILENAME), text);

    expect(checkTelemetryPayload('heartbeat_sent', {})).toBeNull();
    expect((record() as { counts: unknown }).counts).toEqual({ heartbeat_sent: 1 });
  });

  it('a record that cannot be written does not break the sender', () => {
    fs.rmSync(dorkHome, { recursive: true, force: true });

    expect(checkTelemetryPayload('heartbeat_sent', {})).toBeNull();
  });
});
