/**
 * How the main process hands a running server what the login shell said, when
 * the shell answered after the server had started (`main/shell-path.ts`).
 *
 * @module shared/login-shell-env
 */

/** The message, main process to server child. */
export interface LoginShellEnvMessage {
  type: 'login-shell-env';
  /** Each variable's value, or `null` for one to unset. */
  env: Record<string, string | null>;
}

/**
 * Put a message's variables into `env`, so the next program the server starts
 * gets them. The server read its own telemetry switches when it started and
 * keeps them until it next starts: a late answer never starts it sending.
 *
 * @param message - What the main process sent.
 * @param env - The server's `process.env`.
 */
export function applyLoginShellEnv(message: LoginShellEnvMessage, env: NodeJS.ProcessEnv): void {
  for (const [name, value] of Object.entries(message.env)) {
    if (value === null) delete env[name];
    else env[name] = value;
  }
}
