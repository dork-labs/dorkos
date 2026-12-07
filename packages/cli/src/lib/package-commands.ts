/**
 * Small pieces every marketplace package command shares: how `--project` is
 * sent, how a path is echoed back in a hint, how a server older than the CLI
 * is explained, and how a server with the marketplace off is recognised.
 *
 * @module lib/package-commands
 */
import path from 'node:path';
import { MARKETPLACE_OFF_CODES } from '@dorkos/shared/constants';
import { ApiError } from './api-client.js';

/**
 * The message for a server that does not have a route this CLI calls: it was
 * started before this CLI was installed or upgraded.
 */
export const OLDER_SERVER_MESSAGE =
  'Error: the running DorkOS is older than this CLI and cannot do this yet. ' +
  'Restart DorkOS, then try again.';

/** Every code the server's marketplace stand-in answers with. */
const MARKETPLACE_OFF: ReadonlySet<string> = new Set(Object.values(MARKETPLACE_OFF_CODES));

/**
 * Whether an error means the marketplace is not running on that server
 * (DOR-4777): Relay is off, or something it needs failed to start. Its
 * message is then one sentence saying which, and the whole marketplace is
 * off, so a caller that would print it per package prints it once instead.
 * Most callers need nothing: the sentence is the error's message, and a 503
 * is never {@link isOlderServer}.
 *
 * @param err - The thrown value.
 * @returns True for the stand-in's answer.
 */
export function isMarketplaceOff(err: unknown): boolean {
  return err instanceof ApiError && err.code !== undefined && MARKETPLACE_OFF.has(err.code);
}

/**
 * Resolve a `--project` value against the caller's working directory.
 *
 * The server resolves a relative path against ITS working directory, which for
 * the desktop app, or a DorkOS started in another folder, is not the terminal's.
 * So `--project .` would name the wrong project, or one outside the boundary.
 * Sending the absolute path means the project the person is standing in.
 *
 * @param value - The flag's value as typed, or `undefined` when it was not given.
 * @returns The absolute path, or `undefined`.
 */
export function resolveProjectFlag(value: unknown): string | undefined {
  return typeof value === 'string' ? path.resolve(process.cwd(), value) : undefined;
}

/**
 * A value as it can be pasted back into a POSIX shell: bare when it holds only
 * characters no shell treats specially, otherwise single-quoted, with each
 * single quote written as `'\''`.
 *
 * @param value - The value to quote, typically a path.
 * @returns The shell word.
 */
export function shellWord(value: string): string {
  return /^[A-Za-z0-9_./,:@%+=-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * The `dorkos marketplace unlink` line for a dev link, with `--project` when
 * it is a project's: without it the command looks in the global slot and
 * finds nothing to unlink.
 *
 * @param name - The package name.
 * @param projectPath - The project, for a project dev link.
 * @returns The command line, shell-quoted.
 */
export function unlinkCommand(name: string, projectPath?: string): string {
  return [
    'dorkos marketplace unlink',
    shellWord(name),
    ...(projectPath ? ['--project', shellWord(projectPath)] : []),
  ].join(' ');
}

/**
 * Whether an error means the server does not have the route at all — a DorkOS
 * started before this CLI. The app's catch-all answers such a request 404 with
 * `code: 'not_found'`; a 404 with no code (a server from before DOR-4979, whose
 * body the CLI no longer reads) is read the same way. A 404
 * carrying any other code is a route's own answer and is not this. Because a
 * code-less 404 counts, call it only for routes that have no 404 of their own
 * (`GET /updates`, `POST /updates` without `names`).
 *
 * @param err - The thrown value.
 * @returns True for an unknown-route 404.
 */
export function isOlderServer(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    err.status === 404 &&
    (err.code === undefined || err.code === 'not_found')
  );
}
