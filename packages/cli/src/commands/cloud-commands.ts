/**
 * Pure command logic for `dorkos sign-in` and `dorkos sign-out`
 * (accounts-and-auth P2, task 2.4).
 *
 * These functions orchestrate the headless device-link flow — request a code,
 * show it, poll to approval/denial/expiry, and persist the issued instance key
 * via the config layer — without importing the server device-flow client or the
 * config manager directly. Both the flow client and the config store are
 * injected, so tests exercise the full login/logout/status flows against fakes
 * with no real network and no hanging prompts (non-TTY safe). The token value is
 * never logged.
 *
 * The concrete server client is wired in by `cloud-dispatcher.ts`, which is the
 * only file in this package that reaches into `apps/server`.
 *
 * @module commands/cloud-commands
 */
import { normalizeDeviceName } from '@dorkos/shared/device-name';
import type { ConfigStore } from '../config-commands.js';

/** What a heartbeat reports: what this computer runs, never what it is called. */
interface InstanceReport {
  platform: string;
  dorkosVersion: string;
}

/** This instance's display metadata carried through the device-link flow. */
export interface InstanceDescriptor extends InstanceReport {
  /** The name the person chose, or the default for this kind of computer. Never the host name. */
  name: string;
  /** Whether a person chose `name`, kept locally so a later link may reuse it; never sent. */
  nameChosen?: boolean;
  /**
   * Anonymous per-install telemetry id, included only when the operator opted
   * into linking this install's analytics to their account (DOR-320). Absent
   * otherwise; its presence on the wire is the opt-in signal the cloud reads.
   */
  telemetryInstanceId?: string;
  /**
   * Proof of the instance key this install held before this link request,
   * included only when one is known. Its presence asks the cloud to continue
   * that link, and the apps connected through it, for the same DorkOS account.
   */
  previousLinkProof?: string;
}

/** The `POST /api/auth/device/code` success body (RFC 8628). */
export interface DeviceCodeResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  /** The page with the code filled in; absent when the service sends none. */
  verification_uri_complete?: string;
  expires_in: number;
  interval: number;
}

/** Terminal outcome of the device-token poll loop. */
export type PollResult =
  { status: 'approved'; accessToken: string } | { status: 'denied' } | { status: 'expired' };

/** Outcome of a single heartbeat call. */
export type HeartbeatResult =
  | { ok: true; instanceId: string; lastSeenAt: string }
  | { ok: false; unauthorized: true }
  | { ok: false; unauthorized: false; error: string };

/**
 * The injected device-flow client. The server's `cloud-link-client.ts` functions
 * satisfy this shape structurally (their extra optional `fetchImpl`/`sleep`/`now`
 * params are erased by the narrower signature here).
 */
export interface CloudFlowClient {
  resolveCloudBaseUrl(): string;
  /**
   * The link descriptor. Its name is `name` when given, else `storedName` when
   * a person chose it or it is a plain default and it is not the host name,
   * else the default for this kind of computer.
   */
  buildInstanceDescriptor(opts?: {
    name?: string;
    storedName?: string | null;
    storedNameChosen?: boolean;
    telemetryInstanceId?: string;
  }): InstanceDescriptor;
  buildInstanceReport(): InstanceReport;
  /** Relink proof for an instance key (HMAC-SHA256 over `dorkos-relink-v1`, base64url, no padding). */
  linkProofForKey(instanceKey: string): string;
  requestDeviceCode(opts: {
    baseUrl: string;
    descriptor: InstanceDescriptor;
  }): Promise<DeviceCodeResponse>;
  pollForToken(opts: {
    baseUrl: string;
    deviceCode: string;
    interval: number;
    expiresIn: number;
  }): Promise<PollResult>;
  sendHeartbeat(opts: {
    baseUrl: string;
    accessToken: string;
    report: InstanceReport;
  }): Promise<HeartbeatResult>;
  revokeInstanceKey(opts: { baseUrl: string; accessToken: string }): Promise<boolean>;
}

/** Command output routed to the console (injectable for tests). */
export interface CommandIO {
  log(message: string): void;
  error(message: string): void;
}

/** The runtime context the sign-in and sign-out functions operate on. */
export interface CloudCommandDeps {
  client: CloudFlowClient;
  configStore: ConfigStore;
  io: CommandIO;
  /** Opens a URL in the user's browser; defaulted to a no-op when omitted. */
  openUrl?: (url: string) => void;
  /** Whether a TTY is attached; controls whether the browser is auto-opened. */
  isTty?: boolean;
  /**
   * Resolve the anonymous telemetry instance id to carry in the link descriptor
   * (the analytics-merge opt-in, DOR-320). Returns `undefined` when the operator
   * has not opted in or an env kill switch is set. Omitted in tests that don't
   * exercise the opt-in (the descriptor then carries no id).
   */
  resolveTelemetryInstanceId?: () => Promise<string | undefined>;
  /**
   * Runs once the new key is saved, with the usage-data id this link's
   * descriptor carried, if any: marks it linked and lifts a held account-link
   * yes (DOR-5723, DOR-5745). Omitted in tests that don't exercise it.
   */
  onLinked?: (telemetryInstanceId: string | undefined) => Promise<void>;
  /**
   * What the account should call this computer (`dorkos sign-in --name`).
   * When omitted, the name it was last linked under, else the default for its
   * kind (`Mac 4F2`); never the host name. A name with nothing in it is
   * refused, as the server refuses it.
   */
  deviceName?: string;
}

/**
 * `dorkos sign-in` — run the device flow directly against the cloud (no
 * running server needed), print the user code + verification URL, poll to a
 * terminal state, and persist the issued instance key.
 *
 * @param deps - Injected flow client, config store, IO, and TTY/browser hooks.
 * @returns Process exit code (`0` linked, `1` denied/expired or a blank `--name`).
 */
export async function runCloudLogin(deps: CloudCommandDeps): Promise<number> {
  const { client, configStore, io } = deps;
  if (deps.deviceName !== undefined && normalizeDeviceName(deps.deviceName) === null) {
    io.error('Give this computer a name.');
    return 1;
  }
  const openUrl = deps.openUrl ?? (() => {});
  const isTty = deps.isTty ?? false;

  const heldToken = configStore.getDot('cloud.instanceToken') as string | null;
  if (heldToken) {
    io.log('This computer is already signed in. Signing in again replaces that.');
  }
  // The key held right now wins (re-linking while linked); otherwise the proof
  // kept from the last logout or unlink. Absent from older configs = none.
  const previousLinkProof = heldToken
    ? client.linkProofForKey(heldToken)
    : ((configStore.getDot('cloud.previousLinkProof') as string | null | undefined) ?? null);

  const baseUrl = client.resolveCloudBaseUrl();
  // Resolve the analytics-merge opt-in before building the descriptor: the id is
  // included only when the operator opted in (and no env kill switch is set).
  const telemetryInstanceId = deps.resolveTelemetryInstanceId
    ? await deps.resolveTelemetryInstanceId()
    : undefined;
  const descriptor: InstanceDescriptor = {
    ...client.buildInstanceDescriptor({
      name: deps.deviceName,
      // Linking again keeps the name the account knows this computer by.
      storedName: configStore.getDot('cloud.instanceName') as string | null,
      storedNameChosen: configStore.getDot('cloud.instanceNameChosen') === true,
      telemetryInstanceId,
    }),
    ...(previousLinkProof ? { previousLinkProof } : {}),
  };
  const codes = await client.requestDeviceCode({ baseUrl, descriptor });

  io.log('');
  io.log('  To sign in to your DorkOS account, open this address and enter the code:');
  io.log(`    ${codes.verification_uri}`);
  io.log('');
  io.log(`    Code:  ${codes.user_code}`);
  io.log('');

  // Open the pre-filled URL for convenience, but only with a TTY. The URL is
  // always printed above, so headless environments are never blocked.
  if (isTty) openUrl(codes.verification_uri_complete ?? codes.verification_uri);

  io.log('  Waiting for approval...');
  const result = await client.pollForToken({
    baseUrl,
    deviceCode: codes.device_code,
    interval: codes.interval,
    expiresIn: codes.expires_in,
  });

  if (result.status === 'denied') {
    io.error('The sign-in was denied.');
    return 1;
  }
  if (result.status === 'expired') {
    io.error('The code expired before it was approved. Run `dorkos sign-in` to try again.');
    return 1;
  }

  // Persist the scoped instance key via the config layer (sensitive-field path).
  configStore.setDot('cloud.instanceToken', result.accessToken);
  configStore.setDot('cloud.instanceName', descriptor.name);
  configStore.setDot('cloud.instanceNameChosen', descriptor.nameChosen === true);
  // The new link has consumed the previous key's proof.
  configStore.setDot('cloud.previousLinkProof', null);
  // The key is saved, so the link worked; a failed release only keeps events anonymous.
  await deps.onLinked?.(telemetryInstanceId).catch(() => undefined);

  // Best-effort registration heartbeat so the instance appears in the account
  // registry immediately. A failure here never undoes the successful link — the
  // server will retry on its next startup/interval.
  const beat = await client.sendHeartbeat({
    baseUrl,
    accessToken: result.accessToken,
    report: client.buildInstanceReport(),
  });
  if (!beat.ok) {
    io.log('Your account has not confirmed this computer yet. DorkOS tries again by itself.');
  }

  io.log(`Signed in to your DorkOS account. It calls this computer "${descriptor.name}".`);
  return 0;
}

/**
 * `dorkos sign-out` — best-effort server-side revoke, then clear the local
 * cloud config fields, keeping only a proof of the dropped key.
 *
 * @param deps - Injected flow client, config store, and IO.
 * @returns Process exit code (`0`).
 */
export async function runCloudLogout(deps: CloudCommandDeps): Promise<number> {
  const { client, configStore, io } = deps;
  const token = configStore.getDot('cloud.instanceToken') as string | null;
  if (!token) {
    io.log('This computer is not signed in to a DorkOS account.');
    return 0;
  }
  await client.revokeInstanceKey({ baseUrl: client.resolveCloudBaseUrl(), accessToken: token });
  // Keep a one-way proof of the dropped key (written before the key is
  // cleared) so the next `dorkos sign-in` can ask to continue this link.
  configStore.setDot('cloud.previousLinkProof', client.linkProofForKey(token));
  configStore.setDot('cloud.instanceToken', null);
  // The name stays, so the next `dorkos sign-in` continues under it.
  configStore.setDot('cloud.linkedAccountLabel', null);
  io.log('Signed this computer out of your DorkOS account.');
  return 0;
}

/**
 * `dorkos sign-in --status` — print the account's label and this computer's
 * name, or a "not signed in" notice. Reads config only; no network.
 *
 * @param deps - Config store and IO.
 * @returns Process exit code (`0`).
 */
export function runCloudStatus(deps: Pick<CloudCommandDeps, 'configStore' | 'io'>): number {
  const { configStore, io } = deps;
  const token = configStore.getDot('cloud.instanceToken') as string | null;
  if (!token) {
    io.log('Not signed in. Run `dorkos sign-in` to sign in to your DorkOS account.');
    return 0;
  }
  const name = (configStore.getDot('cloud.instanceName') as string | null) ?? 'this computer';
  const label = (configStore.getDot('cloud.linkedAccountLabel') as string | null) ?? null;
  io.log(label === null ? 'Signed in to your DorkOS account' : `Signed in as ${label}`);
  io.log(`  Computer: ${name}`);
  return 0;
}
