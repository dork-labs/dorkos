import path from 'node:path';
import type { ServerLaunchSpec } from './types.js';

/** Mount point of the eval sandbox inside the container. */
export const CONTAINER_SANDBOX_ROOT = '/eval';

/** Bounded boot diagnostics retained for the eval caller. */
export const LOG_TAIL_BYTES = 8_192;

const memoryGiB = 4;
const coreCount = 2;

/** Shared limits for the Engine and CLI launch paths and their namespace relays. */
export const CONTAINER_LIMITS = {
  memory: `${memoryGiB}g`,
  memoryBytes: memoryGiB * 2 ** 30,
  cpus: String(coreCount),
  nanoCpus: coreCount * 1_000_000_000,
  pidsLimit: 512,
} as const;

/** Project only the admitted environment and translate sandbox paths for the container. */
export function dockerServerInputs(spec: ServerLaunchSpec) {
  const sandboxRoot = path.dirname(spec.dorkHome);
  const environment = {
    ...spec.env,
    DORK_HOME: `${CONTAINER_SANDBOX_ROOT}/${path.basename(spec.dorkHome)}`,
    DORKOS_BOUNDARY: CONTAINER_SANDBOX_ROOT,
    DORKOS_PORT: String(spec.port),
    // Only loopback exists in the eval container. The namespace relay dials it.
    DORKOS_HOST: '0.0.0.0',
    DORKOS_ALLOW_INSECURE_BIND: 'true',
  };
  return {
    sandboxRoot,
    env: Object.entries(environment).map(([name, value]) => `${name}=${value}`),
  };
}
