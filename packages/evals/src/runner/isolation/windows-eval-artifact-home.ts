import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { ServerBootCleanupError } from '../eval-server.js';
import type { LaunchedServer } from './types.js';

/** Own a fresh artifact cache separately from the launched server's normal runtime cache. */
export async function withWindowsEvalArtifactHome(
  dorkHome: string,
  boot: (artifactHome: string) => Promise<LaunchedServer>
): Promise<LaunchedServer> {
  const parent = await realpath(dorkHome);
  const home = await mkdtemp(join(parent, '.eval-owner-'));
  const identity = await lstat(home, { bigint: true });
  if (!identity.isDirectory() || (await realpath(home)) !== home)
    throw new ServerBootCleanupError(
      'Eval owner home is not physical',
      `Artifacts retained at ${home}`
    );
  async function remove() {
    const current = await lstat(home, { bigint: true });
    if (
      !current.isDirectory() ||
      (await realpath(home)) !== home ||
      (['dev', 'ino', 'birthtimeNs', 'uid', 'mode'] as const).some(
        (key) => current[key] !== identity[key]
      )
    )
      throw new Error(`Eval owner artifact home changed; retained ${home}`);
    await rm(home, { recursive: true });
  }
  let server: LaunchedServer;
  try {
    server = await boot(home);
  } catch (error) {
    if (error instanceof ServerBootCleanupError) {
      error.message += `\nEval owner artifacts retained at ${home}`;
      throw error;
    }
    try {
      await remove();
    } catch (cleanupError) {
      throw new ServerBootCleanupError(error, cleanupError);
    }
    throw error;
  }
  let disposal: Promise<void> | undefined;
  return {
    ...server,
    kill: (options) =>
      (disposal ??= (async () => {
        try {
          await server.kill(options);
        } catch (error) {
          throw new Error(`Eval owner artifacts retained at ${home}`, { cause: error });
        }
        await remove();
      })()),
  };
}
