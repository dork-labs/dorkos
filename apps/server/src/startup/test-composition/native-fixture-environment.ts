import { realpathSync, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';

/** Require the same loopback-only environment for a native test and its server entry. */
export function assertNativeFixtureLoopback(fixture: string): void {
  const addresses = Object.values(networkInterfaces()).flatMap((entries) => entries ?? []);
  if (!addresses.some(({ internal }) => internal) || addresses.some(({ internal }) => !internal)) {
    throw new Error(`Run the ${fixture} with only a loopback network interface.`);
  }
}

/** Check the exact canonical directory is private to this test process's user. */
export function isPrivateFixtureDirectory(path: string): boolean {
  const stat = statSync(path);
  return (
    realpathSync(path) === path &&
    stat.isDirectory() &&
    stat.uid === process.getuid?.() &&
    (stat.mode & 0o777) === 0o700
  );
}
