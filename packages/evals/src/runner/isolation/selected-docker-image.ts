import type { DockerDaemonPin } from './selected-docker-custody.js';
import type { SelectedDockerEndpoint } from './selected-docker-endpoint.js';
import {
  asRecord,
  confirmDaemon,
  localDockerEngineDial,
  pinDockerCliApiVersion,
  pinnedDockerCliEngineDial,
  readDaemonId,
  readEngine,
  withSelectedEngine,
  type DockerCliEnginePlan,
  type DockerEngineDial,
} from './selected-docker-engine-wire.js';

const PROBE_MS = 10_000;
const MAX_REPLY_BYTES = 1024 * 1024;
const IMAGE_ID = /^sha256:[a-f0-9]{64}$/u;

/** One exact cached image and the daemon on which it was observed. */
export interface SelectedDockerImage {
  readonly imageId: string;
  readonly pin: DockerDaemonPin;
  /** The negotiated CLI plan to reuse for launches after the availability probe. */
  readonly cliPlan?: DockerCliEnginePlan;
}

type SelectedImageVerdict =
  | { kind: 'available'; selected: SelectedDockerImage }
  | { kind: 'unavailable'; reason: 'daemon' | 'image' | 'unconfirmed' };

function observedImage(value: unknown): string | undefined {
  const id = asRecord(value)?.Id;
  return typeof id === 'string' && IMAGE_ID.test(id) ? id : undefined;
}

/** Verify a local image without pulling and retain the daemon and immutable image identity. */
export function probeSelectedDockerImage(
  endpoint: SelectedDockerEndpoint,
  image: string,
  owner: AbortSignal
): Promise<SelectedImageVerdict> {
  return probeDockerImage(localDockerEngineDial(endpoint), image, owner);
}

/** Negotiate and prove the selected CLI Engine, then verify its cached image. */
export async function probeSelectedDockerCliImage(
  plan: DockerCliEnginePlan,
  image: string,
  owner: AbortSignal
): Promise<SelectedImageVerdict> {
  // Negotiation and the raw version check share the original version-probe budget.
  const versionSignal = AbortSignal.any([owner, AbortSignal.timeout(PROBE_MS)]);
  try {
    const cliPlan = await pinDockerCliApiVersion(plan, versionSignal);
    const verdict = await probeDockerImage(
      pinnedDockerCliEngineDial(cliPlan),
      image,
      owner,
      versionSignal
    );
    return verdict.kind === 'available'
      ? { kind: 'available', selected: { ...verdict.selected, cliPlan } }
      : verdict;
  } catch {
    owner.throwIfAborted();
    return { kind: 'unavailable', reason: 'daemon' };
  }
}

async function probeDockerImage(
  dial: DockerEngineDial,
  image: string,
  owner: AbortSignal,
  versionSignal = AbortSignal.any([owner, AbortSignal.timeout(PROBE_MS)])
): Promise<SelectedImageVerdict> {
  if (!/^[a-zA-Z0-9_.:/@-]+$/u.test(image)) return { kind: 'unavailable', reason: 'unconfirmed' };
  async function probe<T>(
    read: (channel: Awaited<ReturnType<DockerEngineDial>>, signal: AbortSignal) => Promise<T>,
    signal = AbortSignal.any([owner, AbortSignal.timeout(PROBE_MS)])
  ) {
    try {
      return await withSelectedEngine(dial, signal, (channel) => read(channel, signal));
    } catch {
      owner.throwIfAborted();
      return undefined;
    }
  }

  const pin = await probe(async ({ agent, endpointIdentity }, signal) => {
    const version = await readEngine(agent, '/version', MAX_REPLY_BYTES, signal);
    if (version.status !== 200 || typeof asRecord(version.data)?.Version !== 'string') return;
    const daemonIdentity = await readDaemonId(agent, signal);
    return Object.freeze({ endpointIdentity, daemonIdentity });
  }, versionSignal);
  if (!pin) return { kind: 'unavailable', reason: 'daemon' };
  const admitted = pin;

  async function localImage(path: string) {
    return probe(async ({ agent, endpointIdentity }, signal) => {
      if (endpointIdentity !== admitted.endpointIdentity) return;
      await confirmDaemon(agent, admitted.daemonIdentity, signal);
      return readEngine(agent, path, MAX_REPLY_BYTES, signal);
    });
  }

  const inspected = await localImage('/images/' + encodeURIComponent(image) + '/json');
  if (inspected?.status === 200 && inspected.framed) {
    const imageId = observedImage(inspected.data);
    if (imageId) return { kind: 'available', selected: { imageId, pin } };
  }
  const filters = new URLSearchParams({ filters: JSON.stringify({ reference: [image] }) });
  const listed = await localImage('/images/json?' + filters);
  if (listed?.status === 200 && listed.framed && Array.isArray(listed.data)) {
    const imageId = listed.data.length === 1 ? observedImage(listed.data[0]) : undefined;
    if (imageId) return { kind: 'available', selected: { imageId, pin } };
    if (listed.data.length === 0 && inspected?.status === 404)
      return { kind: 'unavailable', reason: 'image' };
  }
  return { kind: 'unavailable', reason: 'unconfirmed' };
}
