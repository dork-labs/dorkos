/** Time an owned sidecar has to stop normally before escalation. */
export const SIDECAR_SHUTDOWN_GRACE_MS = 3_000;

/** Time the server gives retirement to finish and confirm that the group is gone. */
export const SIDECAR_JOIN_MS = 5_000;

/** @internal Exported for tests — lifecycle timing and backoff constants. */
export const SIDECAR_TIMING = {
  /** How long a booting sidecar may take to print its ready line. */
  startupTimeoutMs: 15_000,
  /** Grace window between SIGTERM and SIGKILL at shutdown. */
  shutdownGraceMs: SIDECAR_SHUTDOWN_GRACE_MS,
  /** First crash-restart delay; doubles per consecutive attempt. */
  restartBaseDelayMs: 500,
  /** Ceiling on the exponential restart delay. */
  restartMaxDelayMs: 8_000,
  /** Consecutive restart attempts before giving up until the next explicit use. */
  maxRestartAttempts: 6,
  /** Uptime after which a crash is considered fresh (resets the backoff ladder). */
  backoffResetUptimeMs: 30_000,
} as const;
