import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

/** A system Node executable and the npm entry installed alongside that exact executable. */
interface WindowsNpm {
  node: string;
  cli: string;
}

async function installedPair(candidate: string | null): Promise<WindowsNpm | null> {
  if (
    !candidate ||
    !path.isAbsolute(candidate) ||
    path.basename(candidate).toLowerCase() !== 'node.exe'
  ) {
    return null;
  }
  try {
    // Resolve the installation directory junction once so switching Node versions
    // after discovery cannot pair one installation's executable with another's CLI.
    const node = await realpath(candidate);
    if (path.basename(node).toLowerCase() !== 'node.exe') return null;
    const cli = path.join(path.dirname(node), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    const [nodeInfo, cliInfo, cliTarget] = await Promise.all([
      stat(node),
      stat(cli),
      realpath(cli),
    ]);
    if (!nodeInfo.isFile() || !cliInfo.isFile() || path.relative(cli, cliTarget) !== '')
      return null;
    return { node, cli };
  } catch {
    return null;
  }
}

/**
 * Find npm from a native Node host or the first complete Node installation on the
 * provisioning PATH. An Electron host passes null. The whole search shares one
 * deadline, including directory junctions or PATH entries on a stalled drive.
 */
export async function resolveWindowsNpm(
  hostNode: string | null,
  environment: NodeJS.ProcessEnv,
  timeoutMs = 2_000
): Promise<WindowsNpm | null> {
  const pathKey = Object.keys(environment).find((name) => name.toUpperCase() === 'PATH');
  const directories = (environment[pathKey ?? 'PATH'] ?? '').split(path.delimiter);
  const candidates = new Set([hostNode]);
  for (const entry of directories) {
    const directory = entry.replace(/^"(.*)"$/, '$1');
    // Empty/relative entries would make choosing a system program depend on the current workspace.
    if (!path.isAbsolute(directory)) continue;
    if (path.sep === '\\' && path.parse(directory).root.length === 1) continue;
    candidates.add(path.join(directory, 'node.exe'));
  }
  const finished = new AbortController();
  async function find() {
    for (const candidate of candidates) {
      if (finished.signal.aborted) return null;
      const pair = await installedPair(candidate);
      if (pair) return pair;
    }
    return null;
  }
  try {
    return await Promise.race([
      find(),
      delay(timeoutMs, null, { signal: finished.signal, ref: false }),
    ]);
  } finally {
    finished.abort();
  }
}
