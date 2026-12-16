import { setTimeout as delay } from 'node:timers/promises';

/** Poll the owned subject without mistaking a procfs read race for proven absence. */
export async function waitForNativeExit({
  readStat,
  assertCurrent,
  groupAbsent,
  deadline,
  now = Date.now,
  pause = () => delay(15),
}: {
  readStat(): Promise<unknown>;
  assertCurrent(): Promise<void>;
  groupAbsent(): boolean;
  deadline: number;
  now?: () => number;
  pause?: () => Promise<void>;
}): Promise<void> {
  while (true) {
    let readable = false;
    try {
      await readStat();
      readable = true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') {
        if (groupAbsent()) return;
      } else if (code !== 'ESRCH') throw error;
      // ESRCH can arise after open when the task exits before the procfs read.
      // It is inconclusive: only a later ENOENT and absent group can finish.
    }
    if (readable) await assertCurrent();
    if (now() >= deadline) throw new Error('Stock native exit was not proven before its deadline');
    await pause();
  }
}
