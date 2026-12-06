import path from 'node:path';
import { resolveCanonicalPath } from '../../lib/boundary.js';
import {
  creditsCodexHome,
  machineDefaultCodexHome,
  resolveCodexHome,
} from '../../services/runtimes/codex/codex-home.js';
import { CODEX_CAPABILITIES } from '../../services/runtimes/codex/runtime-constants.js';
import { setupObserver } from './setup-observation.js';

// The project config is setup. Other files under .codex can be runtime state.
const SETUP = { directories: ['.agents'], files: ['.codex/config.toml'] } as const;

function contains(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

async function distinctFromAccounts(home: string): Promise<boolean> {
  const accounts = new Set([resolveCodexHome(), machineDefaultCodexHome(), creditsCodexHome()]);
  const roots = await Promise.all([...accounts].map(resolveCanonicalPath));
  return ['.agents', '.codex'].every((part) => {
    const folder = path.join(home, part);
    return roots.every((root) => !contains(root, folder) && !contains(folder, root));
  });
}

/** Observe project setup only when it is separate from every Codex account Home. */
export const watchCodexSetup = setupObserver(
  'Codex',
  CODEX_CAPABILITIES,
  SETUP,
  distinctFromAccounts
);
