/** Lists files left on disk and finds the ones that hold given words. */
import fs from 'node:fs';
import path from 'node:path';

/** Every regular file under `dir`, at any depth. */
export function filesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(full);
    return entry.isFile() ? [full] : [];
  });
}

/**
 * The files that hold any of `words`. SQLite deletes its own side files when a
 * write ends, so one can be gone by the time it is read; gone, it holds
 * nothing. Any other missing file still throws.
 */
export function filesHolding(files: string[], words: string[]): string[] {
  return files.filter((file) => {
    let text: string;
    try {
      text = fs.readFileSync(file).toString('latin1');
    } catch (error) {
      const gone = (error as NodeJS.ErrnoException).code === 'ENOENT';
      if (gone && /\.sqlite-(journal|wal|shm)$/.test(file)) return false;
      throw error;
    }
    return words.some((word) => text.includes(word));
  });
}
