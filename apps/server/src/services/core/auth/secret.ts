/**
 * Better Auth signing-secret resolution — the single source of truth for the
 * secret that signs DorkOS session cookies.
 *
 * Better Auth signs every session with a secret. When none is provided it falls
 * back to a hardcoded development secret and, in production, refuses to sign —
 * turning the first sign-in into a 500 (DOR-242). Historically the secret was
 * read straight from the environment by the `better-auth` library, so a fresh
 * install that followed the documented `dorkos auth enable` path had login
 * silently broken until an operator hand-set `BETTER_AUTH_SECRET`.
 *
 * {@link resolveBetterAuthSecret} closes that gap: it always returns a usable
 * secret, in this precedence order:
 *
 *   1. **`BETTER_AUTH_SECRET` from the environment** — an explicit operator
 *      override always wins (read directly from `process.env`; see
 *      {@link readEnvSecret} for why it is not routed through `env.ts`).
 *   2. **A persisted secret file** under the dork home — read if it exists, so
 *      the secret is stable across restarts (rotating it would invalidate every
 *      live session).
 *   3. **A freshly generated secret** — 32 random bytes, hex-encoded, written to
 *      the persisted file with `0600` permissions and returned. This is the
 *      zero-config path a fresh install lands on. The file is created
 *      exclusively (`lib/secret-store/secret-file`), so two first boots at once
 *      settle on one secret instead of overwriting each other's.
 *
 * The secret value is never logged; only its file path is.
 *
 * @module services/core/auth/secret
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { claimSecretText } from '../../../lib/secret-store/secret-file.js';
import { withSecretFileLock } from '../../../lib/secret-store/secret-lock.js';
import { projectAuthSecretDigest } from '../../../lib/process/project-env-store.js';
import { logger } from '../../../lib/logger.js';

/**
 * File name of the persisted signing secret under the dork home. A sibling of
 * `config.json` and `dork.db`, kept out of the user-visible config file on
 * purpose: `config.json` is meant to be read and hand-edited, and the
 * accounts-and-auth migration deliberately removed the old root `sessionSecret`
 * from it. A dedicated `0600` file keeps the secret off that surface.
 */
export const SECRET_FILE_NAME = 'better-auth-secret';

/**
 * Evidence that the sign-in key in use before this boot was the one the
 * project `.env` file held, so sessions signed with it no longer verify
 * (DOR-5481). Written only where that is known: when a stored key equal to
 * the file's is replaced, and when a key is first made while the file named
 * one (an older DorkOS then signed with the file's value and stored none).
 * {@link noticeProjectSecretRetired} reads it once and removes it.
 */
export const PROJECT_SECRET_RETIRED_MARK = 'better-auth-secret.project-env-retired';

/** Owner-only file mode for the persisted secret (`rw-------`). */
const SECRET_FILE_MODE = 0o600;

/** Number of random bytes generated for a new secret (256 bits). */
const SECRET_BYTES = 32;

/**
 * Read a non-empty environment override for the signing secret, if present.
 *
 * Read from `process.env` directly, deliberately NOT via the server's parsed
 * `env`: this module is a shared seam that the CLI bundle imports too (the
 * `dorkos auth enable` path resolves the same secret), and `env.ts` is a
 * server-boot concern — it snapshots the environment once at import and exits
 * the process on a failed parse, neither of which this resolver should drag
 * into the CLI. The var is declared in `env.ts`, so it is documented and listed,
 * but read here; this is the same carve-out `routes/tunnel.ts` uses for
 * `NGROK_AUTHTOKEN`. Whitespace-only values are treated as unset.
 */
function readEnvSecret(): string | undefined {
  // eslint-disable-next-line no-restricted-syntax -- reading an env override, not a homedir path
  const fromEnv = process.env.BETTER_AUTH_SECRET?.trim();
  return fromEnv ? fromEnv : undefined;
}

/**
 * Resolve the Better Auth signing secret for this instance.
 *
 * Never throws for the missing-secret case — it generates and persists one
 * instead, so the server always boots with a working secret. Precedence:
 * environment override → persisted file → freshly generated + persisted.
 *
 * @param dorkHome - The resolved DorkOS data directory (from `resolveDorkHome`).
 *   The persisted secret lives at `<dorkHome>/better-auth-secret`.
 * @returns The signing secret (hex string, or the operator's env value).
 * @throws If the secret file exists but is blank or unreadable. It is never
 *   overwritten: minting over it would invalidate every session signed with
 *   whatever it holds, so a boot that stops with the message beats one that
 *   silently signs out everybody.
 */
export function resolveBetterAuthSecret(dorkHome: string): string {
  const fromEnv = readEnvSecret();
  if (fromEnv) return fromEnv;

  const secretPath = path.join(dorkHome, SECRET_FILE_NAME);
  // The same lock `dorkos auth` takes (it resolves through here), so a check
  // and a replacement never interleave with another process's.
  return withSecretFileLock(secretPath, () => resolvePersisted(secretPath));
}

function resolvePersisted(secretPath: string): string {
  let persisted = '';
  try {
    persisted = fs.readFileSync(secretPath, 'utf8').trim();
    if (persisted) repairSecretPermissions(secretPath);
  } catch (err) {
    // ENOENT is the expected first-boot case; anything else (e.g. EACCES) is
    // worth surfacing before we overwrite, but is still recoverable by
    // regenerating below.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('[Auth] Could not read the persisted signing secret; generating a new one', {
        path: secretPath,
        error: (err as Error).message,
      });
    }
  }
  if (persisted) {
    // Outside the read's catch: a failed replacement must stop the boot, never
    // fall back to the stored value.
    return equalsProjectSecret(persisted) ? replaceStoredSecret(secretPath) : persisted;
  }

  // Claim the file rather than just writing it. Two processes reaching a fresh
  // data directory together — a server plus a CLI command, a dev server plus
  // the dogfood app — can both read nothing here and both mint; a plain write
  // would leave the loser signing sessions with a secret no longer on disk, and
  // every cookie it signed would stop verifying (DOR-712).
  const claimed = claimSecretText(
    secretPath,
    randomBytes(SECRET_BYTES).toString('hex'),
    SECRET_FILE_MODE
  );
  if (claimed.minted) {
    logger.info('[Auth] Generated a persistent session-signing secret', { path: secretPath });
    if (projectAuthSecretDigest()) {
      // Only the notice depends on this mark; a failed write must not stop the boot.
      try {
        markProjectSecretRetired(secretPath);
      } catch {
        logger.warn('[Auth] Could not record that the project .env sign-in key was retired');
      }
    }
  }
  return claimed.value;
}

/**
 * Whether a stored secret is byte-equal to the session secret the project
 * `.env` file gave (copied in, or kept by an older boot). Compares digests in
 * constant time; neither value is held or logged.
 */
function equalsProjectSecret(stored: string): boolean {
  const digest = projectAuthSecretDigest();
  if (!digest) return false;
  const expected = Buffer.from(digest, 'hex');
  const actual = createHash('sha256').update(stored).digest();
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/**
 * Replace a stored secret equal to the project `.env` file's: that value may
 * be shared with the project, and the file can no longer change how DorkOS
 * signs you in. Runs under the secret's lock, and only while the stored value
 * still equals it, so it happens once. A failed write stops the boot with a
 * message naming the file, never a value.
 *
 * @param secretPath - The persisted secret's path.
 * @returns The new secret.
 */
function replaceStoredSecret(secretPath: string): string {
  const fresh = randomBytes(SECRET_BYTES).toString('hex');
  const temp = `${secretPath}.${process.pid}.tmp`;
  try {
    // The mark goes first, so a replacement cut short never signs people out silently.
    markProjectSecretRetired(secretPath);
    fs.writeFileSync(temp, fresh, { mode: SECRET_FILE_MODE });
    fs.renameSync(temp, secretPath);
  } catch (err) {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // Not ours to clear (a folder in the way): the error below still names the file.
    }
    throw new Error(
      `DorkOS could not replace its sign-in key at ${secretPath} ` +
        `(${(err as NodeJS.ErrnoException).code ?? 'write failed'}). Check that the folder is writable, then start DorkOS again.`,
      { cause: err }
    );
  }
  logger.info(
    '[Auth] Made a new sign-in key: the stored one matched the project .env file, which can no ' +
      'longer change how DorkOS signs you in.'
  );
  return fresh;
}

/**
 * Write {@link PROJECT_SECRET_RETIRED_MARK} beside the secret. Holds no value,
 * only the time.
 *
 * @param secretPath - The persisted secret's path.
 */
function markProjectSecretRetired(secretPath: string): void {
  fs.writeFileSync(
    path.join(path.dirname(secretPath), PROJECT_SECRET_RETIRED_MARK),
    `${new Date().toISOString()}\n`,
    { mode: SECRET_FILE_MODE }
  );
}

/**
 * Say once, plainly, that everyone signed in before is signed out, only on
 * evidence that the sign-in key they signed in with was the project `.env`
 * file's ({@link PROJECT_SECRET_RETIRED_MARK}) and only when someone had
 * signed in. Call after {@link resolveBetterAuthSecret}, which writes the
 * mark. The mark is removed either way, so a later boot says nothing; a fresh
 * install, with no sessions yet, hears only the CLI's line that the name was
 * ignored.
 *
 * @param dorkHome - The DorkOS data directory.
 * @param hadSessions - Whether anyone had signed in before this boot.
 */
export function noticeProjectSecretRetired(dorkHome: string, hadSessions: boolean): void {
  const mark = path.join(dorkHome, PROJECT_SECRET_RETIRED_MARK);
  if (!fs.existsSync(mark)) return;
  fs.rmSync(mark, { force: true });
  if (!hadSessions) return;
  logger.warn(
    '[Auth] Everyone signed in before is signed out: the project .env file can no longer ' +
      'change how DorkOS signs you in. Sign in again.'
  );
}

/**
 * Ensure a persisted secret file is owner-only on read.
 *
 * The secret is written `0600`, but a file restored from a lax-permission
 * backup, synced from a dotfiles repo, or left by an older build under a loose
 * umask can end up group- or world-readable — which silently leaks the
 * session-signing key. Rather than reject (that would lock the owner out of
 * their own instance), we repair the mode back to `0600` and warn. On Windows,
 * where POSIX mode bits do not apply, this is a no-op.
 *
 * @param secretPath - Absolute path to the persisted secret file.
 */
function repairSecretPermissions(secretPath: string): void {
  if (process.platform === 'win32') return;
  try {
    const mode = fs.statSync(secretPath).mode & 0o777;
    if ((mode & 0o077) !== 0) {
      fs.chmodSync(secretPath, SECRET_FILE_MODE);
      logger.warn(
        '[Auth] Session-signing secret file was readable by other users; tightened it to owner-only (0600)',
        { path: secretPath, previousMode: mode.toString(8) }
      );
    }
  } catch (err) {
    // A stat/chmod failure must never block sign-in; the secret already read.
    logger.warn('[Auth] Could not verify permissions on the signing secret file', {
      path: secretPath,
      error: (err as Error).message,
    });
  }
}
