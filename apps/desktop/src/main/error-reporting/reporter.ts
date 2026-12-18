import { randomUUID } from 'node:crypto';
import { buildExceptionEvent, type SendExceptionEventOptions } from '@dorkos/shared/error-report';
import { createErrorRateLimiter } from '@dorkos/shared/error-rate-limit';
import { isTelemetryDebugEnabled, type TelemetryEnv } from '@dorkos/shared/telemetry-consent';
import type { ExceptionEvent } from '@dorkos/shared/telemetry-events';

import { desktopErrorReportingAllowed, type DesktopTelemetryConfig } from './consent';

/** How many crashes are kept while consent is not yet known. */
const MAX_HELD = 5;

/** What the reporter needs from the app; passed in so it runs without Electron. */
export interface DesktopErrorReporterDeps {
  /** The app version, e.g. `0.155.0`; the release is `dorkos@<version>`. */
  version: string;
  /** `production` for a packaged app, `development` otherwise. */
  environment: string;
  /** The app's own folder (`app.getAppPath()`), so its frames become relative. */
  appPath: string;
  /** OS tag, e.g. `darwin-arm64`. */
  os: string;
  /** Read `config.json` now; called before every report. */
  readConfig: () => DesktopTelemetryConfig | null;
  /** The install's anonymous id, if the server has made one. Never creates it. */
  readInstanceId: () => string | undefined;
  /** Send one event to the dorkos.ai ingest (`sendExceptionEvent`). */
  send: (event: ExceptionEvent, options?: SendExceptionEventOptions) => Promise<void>;
}

/** The desktop main process's crash reporter. */
export interface DesktopErrorReporter {
  /**
   * Report one error. Before {@link DesktopErrorReporter.start} it is only
   * held in memory. Never throws.
   *
   * @param error - The thrown value.
   */
  capture(error: unknown): Promise<void>;
  /**
   * Consent can be read now: send what was held if consent says yes, drop it
   * if not, and report from here on. Safe to call again; the env is replaced.
   *
   * @param env - The environment the server child gets.
   */
  start(env: TelemetryEnv): Promise<void>;
}

/**
 * Make the desktop main process's crash reporter (DOR-5012).
 *
 * Every report goes through the shared scrubber and builder
 * (`buildExceptionEvent`: no message, scrubbed frames) as surface `desktop`,
 * then the shared per-signature rate limit, then `send`. Consent is read
 * before every report (see `consent.ts`); until the environment the server
 * gets is known, a crash is held in memory, a few at most, and never sent.
 *
 * @param deps - App facts and the reads and send it needs.
 */
export function createDesktopErrorReporter(deps: DesktopErrorReporterDeps): DesktopErrorReporter {
  let env: TelemetryEnv | null = null;
  const held: unknown[] = [];
  const limiter = createErrorRateLimiter();
  // Used only when the server has not made the install id yet. Written
  // nowhere: that file also salts agent ids, so only the server makes it.
  let runOnlyId: string | undefined;

  async function report(error: unknown, resolved: TelemetryEnv): Promise<void> {
    try {
      if (!desktopErrorReportingAllowed(deps.readConfig(), resolved)) return;
      const event = buildExceptionEvent({
        error,
        release: `dorkos@${deps.version}`,
        environment: deps.environment,
        surface: 'desktop',
        os: deps.os,
        cwd: deps.appPath,
        distinctId: deps.readInstanceId() ?? (runOnlyId ??= randomUUID()),
        dorkosVersion: deps.version,
      });
      if (!limiter.allow(event)) return;
      await deps.send(event, { debug: isTelemetryDebugEnabled(resolved) });
    } catch {
      // A crash report must never become a crash of its own.
    }
  }

  return {
    async capture(error) {
      if (env === null) {
        if (held.length < MAX_HELD) held.push(error);
        return;
      }
      await report(error, env);
    },
    async start(resolved) {
      env = resolved;
      const waiting = held.splice(0);
      for (const error of waiting) await report(error, resolved);
    },
  };
}
