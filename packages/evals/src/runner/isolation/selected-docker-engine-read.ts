import { netnsRelayCommand, type OpenNetnsChannel } from './netns-proxy.js';
import type {
  DockerContainerState,
  DockerContainerTarget,
  DockerDaemonPin,
  DockerMutationResult,
  DockerOwnedCreate,
  SelectedDockerConnection,
  SelectedDockerTransport,
} from './selected-docker-custody.js';
import {
  asRecord,
  attachEngineRelay,
  confirmDaemon,
  readDaemonId,
  readEngine,
  readEngineBody,
  unavailable,
  withSelectedEngine,
  type DockerEngineAgent,
  type DockerEngineDial,
  type EngineBody,
  type EngineReply,
} from './selected-docker-engine-wire.js';
import { relayChannel } from './selected-docker-relay-channel.js';

const FULL_ID = /^[0-9a-f]{64}$/u;
const OWNED_NAME = /^dorkos-eval-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;
const OWNER_LABELS = ['dorkos-eval', 'dorkos-eval-run', 'dorkos-eval-scope'];
const MAX_INSPECT_BYTES = 1024 * 1024;
const MAX_WAIT_BYTES = 4_096;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const FRAME_HEADER_BYTES = 8;

function lifecycle(fields: Record<string, unknown>): DockerContainerState['state'] {
  const { Status, Running, Paused, Restarting, Dead } = fields;
  if (
    typeof Running !== 'boolean' ||
    typeof Paused !== 'boolean' ||
    typeof Restarting !== 'boolean' ||
    typeof Dead !== 'boolean' ||
    typeof Status !== 'string'
  ) {
    throw unavailable();
  }
  if (Restarting || Status === 'restarting') return 'restarting';
  if (Paused || Dead) return 'transitioning';
  if (Status === 'running' && Running) return 'running';
  if (Status === 'created' && !Running) return 'created';
  if (Status === 'exited' && !Running) return 'stopped';
  return 'transitioning';
}

function readContainerState(
  reply: EngineReply,
  target: DockerContainerTarget,
  key: string
): DockerContainerState | null {
  // A disconnected relay can end a response without confirming its boundary.
  // Require the same framing for a stopped container and an exact 404 as for wait.
  if (!reply.framed) throw unavailable();
  const object = asRecord(reply.data);
  if (reply.status === 404 && object?.message === 'No such container: ' + key) return null;
  if (reply.status !== 200 || !object) throw unavailable();
  const { Id, Name } = object;
  const state = asRecord(object.State);
  const labelSource = asRecord(asRecord(object.Config)?.Labels);
  if (
    typeof Id !== 'string' ||
    !FULL_ID.test(Id) ||
    typeof Name !== 'string' ||
    !Name.startsWith('/') ||
    !OWNED_NAME.test(Name.slice(1)) ||
    ('id' in target ? Id !== key : Name !== '/' + key) ||
    !state ||
    !labelSource
  ) {
    throw unavailable();
  }
  const labels: Record<string, string> = {};
  for (const key of OWNER_LABELS) {
    const value = labelSource[key];
    if (typeof value === 'string') labels[key] = value;
  }
  return { id: Id, name: Name.slice(1), labels, state: lifecycle(state) };
}

function containerKey(target: DockerContainerTarget): string {
  const key = 'id' in target ? target.id : target.name;
  const validKey = 'id' in target ? FULL_ID.test(key) : OWNED_NAME.test(key);
  if (!validKey) throw new Error('Docker inspection requires an exact custody target.');
  return key;
}

async function inspectContainer(
  agent: DockerEngineAgent,
  target: DockerContainerTarget,
  key: string,
  signal: AbortSignal
): Promise<DockerContainerState | null> {
  const reply = await readEngine(agent, '/containers/' + key + '/json', MAX_INSPECT_BYTES, signal);
  return readContainerState(reply, target, key);
}

/** Engine create parameters built by an admitted eval caller. Custody assigns the name and labels. */
export type LocalDockerWorkload = Readonly<{ Image: string } & Record<string, unknown>>;

function containerAction(id: string, action: string) {
  if (!FULL_ID.test(id)) throw unavailable();
  return '/containers/' + id + action;
}

async function createOwnedContainer(
  agent: DockerEngineAgent,
  { name, labels, workload }: DockerOwnedCreate<LocalDockerWorkload>,
  signal: AbortSignal,
  platform?: string
): Promise<DockerMutationResult<string>> {
  if (!OWNED_NAME.test(name)) throw unavailable();
  const body = Buffer.from(JSON.stringify({ ...workload, Labels: labels }));
  const query = new URLSearchParams({ name, ...(platform ? { platform } : {}) });
  const reply = await readEngine(agent, '/containers/create?' + query, MAX_WAIT_BYTES, signal, {
    method: 'POST',
    body,
  });
  const data = asRecord(reply.data);
  if (
    reply.framed &&
    reply.status === 404 &&
    data?.message === 'No such image: ' + workload.Image
  ) {
    return { kind: 'not-applied', reason: 'image-missing' };
  }
  const id = data?.Id;
  return reply.status === 201 && reply.framed && typeof id === 'string' && FULL_ID.test(id)
    ? { kind: 'applied', value: id }
    : { kind: 'unknown' };
}

async function mutateContainer(
  agent: DockerEngineAgent,
  path: string,
  method: 'POST' | 'DELETE',
  signal: AbortSignal
): Promise<number | undefined> {
  return (await readEngineBody(agent, path, MAX_WAIT_BYTES, signal, { method })).status;
}

function bindConnection(
  channel: Awaited<ReturnType<DockerEngineDial>>,
  daemonIdentity: string,
  platform?: string
): SelectedDockerConnection<LocalDockerWorkload> {
  const { agent, close, endpointIdentity } = channel;
  return {
    endpointIdentity,
    daemonIdentity,
    create: (input, signal) => createOwnedContainer(agent, input, signal, platform),
    inspect: async (target, signal) =>
      inspectContainer(agent, target, containerKey(target), signal),
    async start(id, signal) {
      const status = await mutateContainer(agent, containerAction(id, '/start'), 'POST', signal);
      return status === 204 ? { kind: 'applied', value: undefined } : { kind: 'unknown' };
    },
    async stop(id, graceMs, signal) {
      const grace = String(Math.max(0, Math.ceil(graceMs / 1_000)));
      const target = containerAction(id, '/stop?t=' + grace);
      const status = await mutateContainer(agent, target, 'POST', signal);
      if (status !== 204 && status !== 304) throw unavailable();
    },
    async remove(id, signal) {
      const status = await mutateContainer(
        agent,
        containerAction(id, '?force=true'),
        'DELETE',
        signal
      );
      if (status !== 204) throw unavailable();
    },
    close,
  };
}

/** Pin the selected daemon before acquisition and prove both identities on every reopen. */
export async function selectDockerCustody(
  openEngine: DockerEngineDial,
  signal: AbortSignal,
  platform?: string
): Promise<{ pin: DockerDaemonPin; transport: SelectedDockerTransport<LocalDockerWorkload> }> {
  async function dial(owner: AbortSignal) {
    const channel = await openEngine(owner);
    try {
      const daemonIdentity = await readDaemonId(channel.agent, owner);
      owner.throwIfAborted();
      return { channel, daemonIdentity };
    } catch (error) {
      channel.close();
      await channel.closed;
      throw error;
    }
  }
  const initial = await dial(signal);
  const pin: DockerDaemonPin = Object.freeze({
    endpointIdentity: initial.channel.endpointIdentity,
    daemonIdentity: initial.daemonIdentity,
  });
  initial.channel.close();
  await initial.channel.closed;
  return {
    pin,
    transport: {
      async open(owner) {
        const { channel, daemonIdentity } = await dial(owner);
        if (
          channel.endpointIdentity !== pin.endpointIdentity ||
          daemonIdentity !== pin.daemonIdentity
        ) {
          channel.close();
          await channel.closed;
          throw unavailable();
        }
        return bindConnection(channel, daemonIdentity, platform);
      },
    },
  };
}

function decodeEngineOutput({ status, mediaType, framed, bytes }: EngineBody) {
  if (
    status !== 200 ||
    !framed ||
    (mediaType !== 'application/vnd.docker.raw-stream' &&
      mediaType !== 'application/vnd.docker.multiplexed-stream')
  )
    throw unavailable();
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  for (let offset = 0; offset < bytes.length;) {
    const start = offset + FRAME_HEADER_BYTES;
    if (start > bytes.length || bytes.readUIntBE(offset + 1, 3) !== 0) throw unavailable();
    const stream = bytes[offset];
    const end = start + bytes.readUInt32BE(offset + 4);
    if ((stream !== 1 && stream !== 2) || end > bytes.length) throw unavailable();
    if (start !== end) (stream === 1 ? stdout : stderr).push(bytes.subarray(start, end));
    offset = end;
  }
  return { stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) };
}

type OwnedWorkload = Pick<DockerContainerState, 'id' | 'name' | 'labels'>;

function copyOwnedWorkload(expected: OwnedWorkload): OwnedWorkload {
  const { id, name, labels } = expected;
  if (
    !FULL_ID.test(id) ||
    !OWNED_NAME.test(name) ||
    labels['dorkos-eval'] !== '1' ||
    !labels['dorkos-eval-run'] ||
    !labels['dorkos-eval-scope']
  )
    throw new Error('Docker workload observation requires exact custody identity.');
  return { id, name, labels: { ...labels } };
}

async function observeOwnedContainer(
  agent: DockerEngineAgent,
  expected: OwnedWorkload,
  signal: AbortSignal
) {
  const { id, name, labels } = expected;
  const reply = await readEngine(agent, '/containers/' + id + '/json', MAX_INSPECT_BYTES, signal);
  const state = readContainerState(reply, { id }, id);
  if (
    state === null ||
    state.name !== name ||
    OWNER_LABELS.some((key) => state.labels[key] !== labels[key])
  )
    throw unavailable();
  return { state: state.state, tty: asRecord(asRecord(reply.data)?.Config)?.Tty };
}

/** Open only a loopback relay inside the verified owned eval container on the pinned daemon. */
export function selectedDockerNetnsChannel(
  openEngine: DockerEngineDial,
  pin: DockerDaemonPin,
  expected: OwnedWorkload
): OpenNetnsChannel {
  const owned = copyOwnedWorkload(expected);
  const { endpointIdentity, daemonIdentity } = pin;
  return async (id, port, signal) => {
    if (id !== owned.id) throw unavailable();
    const command = netnsRelayCommand(port);
    const engine = await openEngine(signal);
    try {
      if (engine.endpointIdentity !== endpointIdentity) throw unavailable();
      await confirmDaemon(engine.agent, daemonIdentity, signal);
      if ((await observeOwnedContainer(engine.agent, owned, signal)).state !== 'running')
        throw unavailable();
      const body = Buffer.from(
        JSON.stringify({
          AttachStdin: true,
          AttachStdout: true,
          AttachStderr: true,
          Tty: false,
          Cmd: command,
        })
      );
      const exec = await readEngine(
        engine.agent,
        '/containers/' + id + '/exec',
        MAX_WAIT_BYTES,
        signal,
        { method: 'POST', body }
      );
      const execId = asRecord(exec.data)?.Id;
      if (exec.status !== 201 || !exec.framed || typeof execId !== 'string') throw unavailable();
      const attached = await attachEngineRelay(engine.agent, execId, signal);
      return relayChannel(attached, signal, engine.close);
    } catch (error) {
      engine.close();
      await engine.closed;
      throw error;
    }
  };
}

/** Bind independent wait and output observations to a previously acquired workload. */
export function selectedDockerWorkloadObservation(
  openEngine: DockerEngineDial,
  pin: DockerDaemonPin,
  expected: OwnedWorkload
) {
  const owned = copyOwnedWorkload(expected);
  const container = '/containers/' + owned.id;

  function observe<T>(
    signal: AbortSignal,
    read: (agent: DockerEngineAgent, tty: unknown) => Promise<T>
  ) {
    return withSelectedEngine(openEngine, signal, async ({ agent, endpointIdentity }) => {
      if (endpointIdentity !== pin.endpointIdentity) throw unavailable();
      await confirmDaemon(agent, pin.daemonIdentity, signal);
      const { state, tty } = await observeOwnedContainer(agent, owned, signal);
      if (state !== 'running' && state !== 'stopped') throw unavailable();
      return read(agent, tty);
    });
  }

  return {
    wait(signal: AbortSignal): Promise<number> {
      return observe(signal, async (agent) => {
        const reply = await readEngine(
          agent,
          container + '/wait?condition=not-running',
          MAX_WAIT_BYTES,
          signal,
          { method: 'POST' }
        );
        const result = asRecord(reply.data);
        const code = result?.StatusCode;
        if (
          reply.status !== 200 ||
          !reply.framed ||
          typeof code !== 'number' ||
          !Number.isSafeInteger(code) ||
          code < 0 ||
          result?.Error != null
        )
          throw unavailable();
        return code;
      });
    },
    readOutput(signal: AbortSignal) {
      return observe(signal, async (agent, tty) => {
        if (tty !== false) throw unavailable();
        const reply = await readEngineBody(
          agent,
          container + '/logs?stdout=1&stderr=1&follow=1&tail=200',
          MAX_OUTPUT_BYTES,
          signal
        );
        return decodeEngineOutput(reply);
      });
    },
  };
}
