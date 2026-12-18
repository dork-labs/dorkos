/**
 * Tests for the server error-reporter (DOR-318). Covers the consent gate, that a
 * live reporter hands a scrubbed `$exception` event to the telemetry dispatcher
 * (a double here; the dispatcher has its own tests), the fatal-path flush, and —
 * the security-critical one — that `captureClientError` re-scrubs a HOSTILE
 * client payload server-side.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

vi.mock('../../../../lib/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  registerServerErrorReporting,
  isServerErrorReportingEnabled,
  captureServerError,
  captureClientError,
  flushServerError,
} from '../error-reporter.js';
import type { DeliverTelemetry } from '../../sink/telemetry-kinds.js';

/** A dispatcher double that accepts everything. */
function deliverDouble() {
  return vi.fn<DeliverTelemetry>().mockResolvedValue(undefined);
}

/** What the first delivery handed on, as JSON. */
function handedOn(deliver: ReturnType<typeof deliverDouble>): string {
  const [kind, events] = deliver.mock.calls[0];
  expect(kind).toBe('events');
  return JSON.stringify(events);
}

function makeDorkHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'srv-err-'));
}

function baseOptions(deliver: DeliverTelemetry) {
  return {
    isConsentLive: () => true,
    version: '0.46.0',
    environment: 'production',
    cwd: '/srv/dorkos',
    dorkHome: makeDorkHome(),
    deliver,
  };
}

afterEach(() => {
  // Tear down the module singleton so tests don't leak state into each other.
  registerServerErrorReporting({
    consent: false,
    isConsentLive: () => false,
    version: '0',
    environment: 'test',
    cwd: '/',
    dorkHome: '/',
  });
  vi.clearAllMocks();
});

describe('registerServerErrorReporting — consent gate', () => {
  it('is disabled when consent is false', () => {
    registerServerErrorReporting({ ...baseOptions(deliverDouble()), consent: false });
    expect(isServerErrorReportingEnabled()).toBe(false);
  });

  it('is enabled when consent is true', () => {
    registerServerErrorReporting({ ...baseOptions(deliverDouble()), consent: true });
    expect(isServerErrorReportingEnabled()).toBe(true);
  });
});

describe('captureServerError', () => {
  it('is a silent no-op when reporting is off', async () => {
    const deliver = deliverDouble();
    registerServerErrorReporting({ ...baseOptions(deliver), consent: false });
    await captureServerError(new Error('boom'));
    expect(deliver).not.toHaveBeenCalled();
  });

  it('hands on a scrubbed $exception event and never leaks', async () => {
    const deliver = deliverDouble();
    registerServerErrorReporting({ ...baseOptions(deliver), consent: true });

    await captureServerError(new Error('boom at /Users/alice/x with sk-abcdefgh12345678'));

    expect(deliver).toHaveBeenCalledTimes(1);
    const body = handedOn(deliver);
    expect(body).not.toContain('alice');
    expect(body).not.toContain('sk-abcdefgh12345678');
    expect(body).toContain('"event":"$exception"');
    expect(body).toContain('"surface":"server"');
    expect(body).toContain('dorkos@0.46.0');
  });

  it('sends the same crash only up to the per-signature limit (DOR-5012)', async () => {
    const deliver = deliverDouble();
    registerServerErrorReporting({ ...baseOptions(deliver), consent: true });
    const loop = new Error('boom');
    for (let i = 0; i < 20; i++) await captureServerError(loop);
    expect(deliver).toHaveBeenCalledTimes(5);
  });
});

describe('captureClientError — server-side re-scrub of a hostile payload', () => {
  it('strips absolute paths and tokens the client tried to smuggle in', async () => {
    const deliver = deliverDouble();
    registerServerErrorReporting({ ...baseOptions(deliver), consent: true });

    // A hostile client crafts a payload full of PII. The server must NOT trust
    // it — it rebuilds and scrubs before anything leaves.
    await captureClientError({
      name: 'Err_/Users/alice',
      message: 'user said hello; token sk-abcdef0123456789ABCDEF',
      stack: [
        'Error: boom',
        '    at h (/Users/alice/secret-client/apps/client/src/x.ts:5:9)',
        '    at C:\\Users\\alice\\dev\\y.ts:3:2',
      ].join('\n'),
    });

    expect(deliver).toHaveBeenCalledTimes(1);
    const body = handedOn(deliver);
    expect(body).not.toContain('alice');
    expect(body).not.toContain('secret-client');
    expect(body).not.toContain('sk-abcdef0123456789ABCDEF');
    expect(body).not.toContain('user said hello'); // raw message never sent
    expect(body).not.toContain('C:\\Users');
    // Reported under the client surface.
    expect(body).toContain('"surface":"client"');
  });

  it('is a no-op when reporting is off (route still accepts, drops here)', async () => {
    const deliver = deliverDouble();
    registerServerErrorReporting({ ...baseOptions(deliver), consent: false });
    await captureClientError({ name: 'X', message: 'y', stack: 'Error: y' });
    expect(deliver).not.toHaveBeenCalled();
  });
});

describe('flushServerError (fatal path)', () => {
  let deliver: ReturnType<typeof deliverDouble>;

  beforeEach(() => {
    deliver = deliverDouble();
  });

  it('is a no-op that resolves when reporting is off', async () => {
    registerServerErrorReporting({ ...baseOptions(deliver), consent: false });
    await expect(flushServerError(new Error('boom'))).resolves.toBeUndefined();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('attempts the send before resolving, so the report is not dropped on exit', async () => {
    registerServerErrorReporting({ ...baseOptions(deliver), consent: true });
    await flushServerError(new Error('boom'));
    expect(deliver).toHaveBeenCalledTimes(1);
  });
});
