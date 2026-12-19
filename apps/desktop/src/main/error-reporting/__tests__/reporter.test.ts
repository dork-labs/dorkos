/**
 * The desktop main process's crash reports (DOR-5012): consent read from the
 * same state the server reads, nothing sent before that state is known, the
 * shared scrubber run over desktop frames, and the dorkos.ai ingest as the only
 * destination. Only the network send is a double; the scrubber, the consent
 * rules and the rate limit are the real shared code.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ExceptionEvent } from '@dorkos/shared/telemetry-events';
import type { SendExceptionEventOptions } from '@dorkos/shared/error-report';
import { checkTelemetryPayload } from '@dorkos/shared/telemetry-registry';

import { desktopErrorReportingAllowed, type DesktopTelemetryConfig } from '../consent';
import { createDesktopErrorReporter, type DesktopErrorReporterDeps } from '../reporter';

const APP_PATH = '/Users/example-user/Applications/DorkOS.app/Contents/Resources/app.asar';

const OPTED_IN: DesktopTelemetryConfig = { telemetry: { errorReporting: true } };

function sendDouble() {
  return vi
    .fn<(event: ExceptionEvent, options?: SendExceptionEventOptions) => Promise<void>>()
    .mockResolvedValue(undefined);
}

function reporter(overrides: Partial<DesktopErrorReporterDeps> = {}) {
  const send = sendDouble();
  const deps: DesktopErrorReporterDeps = {
    version: '1.2.3',
    environment: 'production',
    appPath: APP_PATH,
    os: 'darwin-arm64',
    platform: 'darwin',
    readConfig: () => OPTED_IN,
    readInstanceId: () => 'install-1',
    send,
    ...overrides,
  };
  return { send, reporter: createDesktopErrorReporter(deps) };
}

/** An error thrown from the packaged main bundle, under a user-named home. */
function mainProcessError(): Error {
  const error = new TypeError('could not open /Users/example-user/Projects/secret-client');
  error.stack = [
    'TypeError: could not open /Users/example-user/Projects/secret-client',
    `    at openWindow (${APP_PATH}/out/main/index.js:120:7)`,
    '    at C:\\Users\\example-user\\AppData\\Local\\Programs\\DorkOS\\resources\\app.asar\\out\\main\\index.js:9:3',
    `    at Object.<anonymous> (${APP_PATH}/node_modules/electron-log/src/main.js:4:1)`,
  ].join('\n');
  return error;
}

describe('desktopErrorReportingAllowed (M4: the same state the server reads)', () => {
  it('is on only when telemetry.errorReporting is exactly true', () => {
    expect(desktopErrorReportingAllowed(OPTED_IN, {})).toBe(true);
    expect(desktopErrorReportingAllowed({ telemetry: { errorReporting: false } }, {})).toBe(false);
    expect(desktopErrorReportingAllowed({ telemetry: { errorReporting: 'true' } }, {})).toBe(false);
    expect(desktopErrorReportingAllowed({ telemetry: {} }, {})).toBe(false);
  });

  it('is off with no config file, never a default of its own', () => {
    expect(desktopErrorReportingAllowed(null, {})).toBe(false);
  });

  it('is off when an env kill switch is set', () => {
    expect(desktopErrorReportingAllowed(OPTED_IN, { DO_NOT_TRACK: '1' })).toBe(false);
    expect(desktopErrorReportingAllowed(OPTED_IN, { DORKOS_TELEMETRY_DISABLED: 'true' })).toBe(
      false
    );
  });

  it('M6: is off unless dorkos.ai is where telemetry goes', () => {
    expect(desktopErrorReportingAllowed(OPTED_IN, { DORKOS_TELEMETRY_SINK: 'dorkos' })).toBe(true);
    for (const sink of ['posthog', 'none', 'typo']) {
      expect(desktopErrorReportingAllowed(OPTED_IN, { DORKOS_TELEMETRY_SINK: sink })).toBe(false);
    }
    const dorkosOff = {
      telemetry: { errorReporting: true, destinations: { alsoSendToDorkos: false } },
    };
    expect(desktopErrorReportingAllowed(dorkosOff, {})).toBe(false);
    // The env sink wins over the stored choice, as on the server.
    expect(desktopErrorReportingAllowed(dorkosOff, { DORKOS_TELEMETRY_SINK: 'dorkos' })).toBe(true);
  });
});

describe('createDesktopErrorReporter', () => {
  it('M4: holds a crash from before consent is known, and sends nothing first', async () => {
    const { send, reporter: r } = reporter();
    await r.capture(new Error('early'));
    expect(send).not.toHaveBeenCalled();
    await r.start({});
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('M4: drops a held crash when consent, once read, says no', async () => {
    const { send, reporter: r } = reporter();
    await r.capture(new Error('early'));
    await r.start({ DO_NOT_TRACK: '1' });
    await r.capture(new Error('later'));
    expect(send).not.toHaveBeenCalled();
  });

  it('holds only a few crashes before consent is known', async () => {
    const { send, reporter: r } = reporter();
    // Each from its own place, so the rate limit cannot be what stops them.
    for (let i = 0; i < 50; i++) {
      const error = new Error('early');
      error.stack = `Error: early\n    at f${i} (${APP_PATH}/out/main/f${i}.js:1:1)`;
      await r.capture(error);
    }
    await r.start({});
    expect(send).toHaveBeenCalledTimes(5);
  });

  it('reads the setting again before every report', async () => {
    let config: DesktopTelemetryConfig = OPTED_IN;
    const { send, reporter: r } = reporter({ readConfig: () => config });
    await r.start({});
    config = { telemetry: { errorReporting: false } };
    await r.capture(new Error('after turning it off'));
    expect(send).not.toHaveBeenCalled();
  });

  it('sends a $exception with channel desktop and the release tag, never the message', async () => {
    const { send, reporter: r } = reporter();
    await r.start({});
    await r.capture(mainProcessError());
    const [event] = send.mock.calls[0]!;
    expect(event.event).toBe('$exception');
    expect(event.properties.surface).toBe('desktop');
    expect(event.properties.release).toBe('dorkos@1.2.3');
    expect(event.properties.$exception_list[0]!.value).toBe('');
    expect(JSON.stringify(event)).not.toContain('could not open');
  });

  it('names the install: its operating system and the desktop kind (DOR-5731)', async () => {
    for (const [platform, installOs] of [
      ['win32', 'win32'],
      ['freebsd', 'other'],
    ] as const) {
      const { send, reporter: r } = reporter({
        platform,
        readInstanceId: () => '11111111-1111-4111-8111-111111111111',
      });
      await r.start({});
      await r.capture(new Error('boom'));
      const [event] = send.mock.calls[0]!;
      expect(event).toMatchObject({ installOs, installChannel: 'desktop' });
      expect(checkTelemetryPayload('$exception', event)).not.toBeNull();
    }
  });

  it('M5: strips user-named paths from desktop frames, Mac and Windows', async () => {
    const { send, reporter: r } = reporter();
    await r.start({});
    await r.capture(mainProcessError());
    const [event] = send.mock.calls[0]!;
    const body = JSON.stringify(event);
    expect(body).not.toContain('example-user');
    expect(body).not.toContain('secret-client');
    expect(body).not.toContain('Users');
    const files = event.properties.$exception_list[0]!.stacktrace.frames.map((f) => f.filename);
    expect(files).toEqual([
      'out/main/index.js',
      'index.js',
      'node_modules/electron-log/src/main.js',
    ]);
  });

  it('M6: sends to the default ingest, never an endpoint of its own', async () => {
    const { send, reporter: r } = reporter();
    await r.start({});
    await r.capture(new Error('boom'));
    const options = send.mock.calls[0]![1];
    expect(options?.endpoint).toBeUndefined();
  });

  it('prints instead of sending when DORKOS_TELEMETRY_DEBUG is on', async () => {
    const { send, reporter: r } = reporter();
    await r.start({ DORKOS_TELEMETRY_DEBUG: '1' });
    await r.capture(new Error('boom'));
    expect(send.mock.calls[0]![1]?.debug).toBe(true);
  });

  it('sends the same crash only up to the per-signature limit', async () => {
    const { send, reporter: r } = reporter();
    await r.start({});
    const loop = mainProcessError();
    for (let i = 0; i < 20; i++) await r.capture(loop);
    expect(send).toHaveBeenCalledTimes(5);
  });

  it('never throws, even when reading the setting fails', async () => {
    const { send, reporter: r } = reporter({
      readConfig: () => {
        throw new Error('unreadable');
      },
    });
    await r.start({});
    await expect(r.capture(new Error('boom'))).resolves.toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });
});
