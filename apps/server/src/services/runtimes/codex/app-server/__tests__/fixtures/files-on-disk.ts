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

/** The files that hold any of `words`. Stop whatever writes them first: a file that has gone throws. */
export function filesHolding(files: string[], words: string[]): string[] {
  return files.filter((file) => {
    const text = fs.readFileSync(file).toString('latin1');
    return words.some((word) => text.includes(word));
  });
}
