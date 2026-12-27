import { app } from 'electron';
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import log from 'electron-log';
import { splitPath } from './probe';

/**
 * The last PATH the login shell gave, kept for a launch where it is slow to
 * answer.
 *
 * This decides which programs run, so it is read with suspicion: only from the
 * app's own data folder, only a plain file this user owns and nobody else can
 * write, only for the same shell, and only absolute folders. Anything else
 * counts as nothing saved. No other variable is kept here, the telemetry
 * switches least of all.
 *
 * @module main/login-shell/saved-path
 */

const FILE_NAME = 'login-shell-path.json';

/** Readable and writable by this user only. */
const FILE_MODE = 0o600;

/** The permission bits that let somebody else write the file. */
const WRITABLE_BY_OTHERS = 0o022;

/** Far more than any real PATH; a bigger file is not one this app wrote. */
const MAX_FILE_BYTES = 64 * 1024;

/**
 * How the file is opened: never through a link, and never waiting on something
 * that is not a plain file.
 */
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

function savedPathFile(): string {
  return path.join(app.getPath('userData'), FILE_NAME);
}

/** Whether a PATH entry is a folder worth keeping: absolute, and on one line. */
function isPlainFolder(entry: string): boolean {
  return path.isAbsolute(entry) && !/[\0\r\n]/.test(entry);
}

/**
 * Keep the PATH the shell just gave. A failure is only logged: the next launch
 * then has nothing new saved.
 *
 * @param shell - The shell that answered.
 * @param value - Its PATH.
 */
export function savePath(shell: string, value: string): void {
  const file = savedPathFile();
  const draft = `${file}.${process.pid}.tmp`;
  const folders = splitPath(value).filter(isPlainFolder);
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    rmSync(draft, { force: true });
    // `wx`: a new file, never one (or a link) somebody left in its place.
    writeFileSync(draft, JSON.stringify({ shell, path: folders.join(':') }), {
      mode: FILE_MODE,
      flag: 'wx',
    });
    renameSync(draft, file);
  } catch (err) {
    log.warn('[server] Could not save the login shell PATH for the next launch.', err);
  }
}

/**
 * Read the file, if it is one this app could have written. The checks are on
 * the file that was opened, so nobody can swap it between check and read.
 */
function readOwnFile(file: string): string {
  const fd = openSync(file, READ_FLAGS);
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile()) throw new Error('it is not a plain file');
    if (stats.uid !== process.getuid?.()) throw new Error('somebody else owns it');
    if ((stats.mode & WRITABLE_BY_OTHERS) !== 0) throw new Error('others can write it');
    if (stats.size > MAX_FILE_BYTES) throw new Error('it is too big');
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

/**
 * The PATH this shell gave last time, or `null` when there is none to trust.
 *
 * @param shell - The shell in use now.
 */
export function readSavedPath(shell: string): string | null {
  try {
    const saved = JSON.parse(readOwnFile(savedPathFile())) as { shell?: unknown; path?: unknown };
    if (saved.shell !== shell) throw new Error('it is from another shell');
    if (typeof saved.path !== 'string') throw new Error('it holds no PATH');
    const folders = splitPath(saved.path);
    if (folders.length === 0 || !folders.every(isPlainFolder)) {
      throw new Error('it lists something that is not a folder');
    }
    return folders.join(':');
  } catch (err) {
    // No file is a first launch, not a problem.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      log.warn('[server] Ignored the saved login shell PATH.', err);
    }
    return null;
  }
}
