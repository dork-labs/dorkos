/**
 * The half of `electron-run-as-node.integration.test.ts` that runs ON the
 * Electron binary. The test bundles this file, starts it with
 * `ELECTRON_RUN_AS_NODE=1` and hands it one {@link ElectronHostJob} as JSON; it
 * prints one {@link ElectronHostReport} as JSON.
 *
 * The host names no `execPath` and no `electronRunAsNode`, so it forks the
 * child exactly as the desktop app's server does.
 */
import { IsolatedExtensionHost, type IsolatedHostOptions } from '../../isolated-host.js';
import type { ProbeReport } from '../isolation-harness.js';

/** What the test asks for. */
export interface ElectronHostJob {
  options: Omit<IsolatedHostOptions, 'logger' | 'onExit'>;
  /** Probes to call once the child runs: a name, then its arguments. */
  probes: [name: string, ...args: unknown[]][];
}

/** What came back. */
export interface ElectronHostReport {
  /** `null` when the child started; the refusal's code when it did not. */
  refused: string | null;
  /** One report per probe, in order. Empty when the child was refused. */
  reports: ProbeReport[];
}

async function runJob(job: ElectronHostJob): Promise<ElectronHostReport> {
  const quiet = (): void => {};
  const host = new IsolatedExtensionHost({
    ...job.options,
    logger: { info: quiet, warn: quiet, error: quiet },
  });
  try {
    const started = await host.start();
    if (!started.ok) return { refused: started.code, reports: [] };
    const reports: ProbeReport[] = [];
    for (const [name, ...args] of job.probes) {
      reports.push((await host.probe(name, ...args)) as ProbeReport);
    }
    return { refused: null, reports };
  } finally {
    await host.stop();
  }
}

runJob(JSON.parse(process.argv[2]!) as ElectronHostJob).then(
  (report) => process.stdout.write(JSON.stringify(report)),
  (error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  }
);
