/**
 * What a computer keeps to reach its own hub over the session relay (ADR
 * 261015-042933 rules 4 and 5): the pin, and the computer's own signing key.
 *
 * - **The pin**: the hub's https origin, the hub's Ed25519 public key (taken
 *   from the hub itself at link time, never from DorkOS Cloud), this
 *   computer's id as the hub knows it, and the relay secret the hub keeps a
 *   hash of. Written only at this computer by its signed-in owner when the
 *   relay is turned on (B3); read here to dial (B2). A `viewer_open` command
 *   carries no address, so the computer dials only what is pinned here.
 * - **What the link made this computer** (format 3; spec
 *   `space-computer-contract` §4.7, step W2): its role, the path it dials and
 *   the pipe it was linked over, all from the hub's signed link answer, never
 *   chosen here. A format 2 pin reads as a `computer` that dials the hub's
 *   `/api/relay/computer` over `https`, as it always did. Pins are written in
 *   the newest format, which a DorkOS from before it reads as no pin.
 * - **The computer key**: a long-lived Ed25519 key, made on first use, whose
 *   public half the hub pins for this computer. The computer's `finish` is
 *   signed with it, so a stolen relay secret cannot stand in for the computer.
 *
 * Both are files in `<data folder>/session-relay/`, mode `0600`, and nothing
 * else: no config field, no environment variable. The pin also carries the
 * owner's two switches, the level (Chat or Full control) and the pause, so
 * `PATCH /api/config` and the agents' config tool can never reach either. Reads follow symlinks, which
 * matters only to someone who can already write the data folder. Removing the
 * pin turns the relay off at once, with the network up or down (B3's "revoke
 * works offline").
 *
 * **An agent computer's data folder has one home** (`link/folder-home.ts`): a pin
 * for another one is never written, and one found on disk reads as no pin.
 *
 * @module services/core/session-relay/pin-store
 */
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { claimSecretText } from '../../../lib/secret-store/secret-file.js';
import { writeFileAtomic } from '@dorkos/shared/atomic-write';
import { RelayPinnedHubKeySchema } from '@dorkos/shared/session-relay';
import {
  RelayLinkComputerNameSchema,
  SessionRelayLevelSchema,
} from '@dorkos/shared/session-relay-link';
import {
  ComputerRoleSchema,
  LinkedViaSchema,
  RELAY_HUB_DIAL_PATH,
  RelayDialPathSchema,
  homeOriginAllowed,
} from '@dorkos/shared/wire/link';
import { resolveDorkHome } from '../../../lib/dork-home.js';
import { logger } from '../../../lib/logger.js';
import { auditProducer } from '../record-producer/record-producer.js';
import {
  approvalKeysPath,
  readApprovalKeys,
  removeApprovalKeysFile,
} from './approval-key-store.js';
import { approvalUserHandle, passkeyEnrolment } from './passkeys/passkey-enrolment.js';
import { pinnableKey, signingKeyFromPem } from './channel.js';
import { FolderHasHomeError, folderTakesHome, settleFolderHome } from './link/folder-home.js';

/** The folder the relay's files live in, inside the data folder. */
const FOLDER = 'session-relay';
const PIN_FILE = 'pin.json';
const KEY_FILE = 'computer-key.pem';
const FILE_MODE = 0o600;

/**
 * The pin's upkeep rows: the computer's own `tool_use` records, written by the
 * space side with the actor of whoever changed the pin (step C13-4).
 */
const auditPin = auditProducer('relay-pin', (line, data) => logger.warn(line, data));

/**
 * A pin as format 2 wrote it. Format 2 added the level, the pause, the name
 * and the hub owner's account; format 1 was never written by a released build,
 * so a pin in it reads as no pin at all and the owner links again.
 */
const RelayPinV2Schema = z.strictObject({
  /** The store's own format, so a later release can read an older pin. */
  v: z.literal(2),
  /** This computer's id as its hub knows it. */
  computerId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[\w.:-]+$/),
  /** The hub's origin: https, a host, an optional port, nothing else. */
  hubOrigin: z
    .string()
    .max(256)
    .refine(isHttpsOrigin, 'the hub origin must be a bare https origin'),
  /** The hub's Ed25519 public key, raw 32 bytes base64url. */
  hubKey: RelayPinnedHubKeySchema,
  /** The relay secret this computer presents on the dial; the hub keeps a hash. */
  relaySecret: z
    .string()
    .length(43)
    .regex(/^[A-Za-z0-9_-]+$/),
  /** When the owner pinned it (ISO 8601). */
  pinnedAt: z.string().datetime(),
  /** The name this computer linked with, as the hub shows it. */
  computerName: RelayLinkComputerNameSchema,
  /**
   * What the web may do here. Only the owner at this computer raises it. The
   * relay serves both alike today: every relayed turn is held to Chat.
   */
  level: SessionRelayLevelSchema.default('chat'),
  /** The owner's away switch: a paused pin is never dialed. */
  paused: z.boolean().default(false),
  /** The issuer of the hub owner's account, when the hub named one. */
  issuer: z.string().min(1).max(512).optional(),
  /** The hub owner's account id at `issuer`, when named. */
  accountId: z.string().min(1).max(128).optional(),
});

/**
 * What a link to a hub without roles makes a computer: a `computer` dialing
 * the hub's `/api/relay/computer` over `https`. Two things read as it, and
 * mean the same: a format 2 pin, and a v1 link answer (a hub from before v2).
 */
export const RELAY_HUB_COMPUTER_LINK = {
  v: 3,
  role: 'computer',
  dialPath: RELAY_HUB_DIAL_PATH,
  linkedVia: 'https',
} as const;

/** A pin, as stored (format 3): format 2's fields and what the link made this computer. */
export const RelayPinSchema = RelayPinV2Schema.extend({
  v: z.literal(3),
  /** What the hub's signed answer linked this computer as. */
  role: ComputerRoleSchema,
  /** The path this computer dials on `hubOrigin`, from the signed answer. */
  dialPath: RelayDialPathSchema,
  /** The pipe it was linked over, from the signed answer. */
  linkedVia: LinkedViaSchema,
  /**
   * Present when the hub answered the link in v1 (a hub from before v2), so
   * the role and path are v1's only reading, not signed. Absent for a v2
   * answer. Only a `computer` ever links over v1.
   */
  linkedOver: z.literal('v1').optional(),
  /**
   * The home's origin. As format 2's (a bare https origin), or, only as the
   * signed answer's pipe allows (`homeOriginAllowed`, step W6), plain http to
   * this computer's own loopback for an SSH forward or to the VM's host
   * address: checked on the whole pin below.
   */
  hubOrigin: z.string().max(256),
})
  .refine((pin) => pin.linkedOver === undefined || pin.role === 'computer', {
    message: 'only a computer links over v1',
    path: ['linkedOver'],
  })
  .refine((pin) => homeOriginAllowed(pin.hubOrigin, pin), {
    message: 'the home origin is not one this pin’s signed pipe allows',
    path: ['hubOrigin'],
  });

/** See {@link RelayPinSchema}. */
export type RelayPin = z.infer<typeof RelayPinSchema>;

/**
 * Which home a pin names, and which of its computers this is, as one key: a
 * re-key changes only the pin's secret, so it keeps this the same (C12).
 *
 * @param pin - The pin.
 */
export function homeKeyOf(pin: Pick<RelayPin, 'hubOrigin' | 'hubKey' | 'computerId'>): string {
  return `${pin.hubOrigin}\n${pin.hubKey}\n${pin.computerId}`;
}

/** A stored pin of either format, read as format 3. */
const StoredPinSchema = z.union([
  RelayPinSchema,
  // Every format 2 pin was linked by a v1 answer.
  RelayPinV2Schema.transform((old): RelayPin => ({
    ...old,
    ...RELAY_HUB_COMPUTER_LINK,
    linkedOver: 'v1',
  })),
]);

/** A pin as a writer hands it over: the level and the pause may be left to their defaults. */
export type RelayPinInput = z.input<typeof RelayPinSchema>;

/** Whether a string is exactly an https origin: scheme, host, optional port. */
function isHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value;
  } catch {
    return false;
  }
}

function folder(dorkHome: string): string {
  return path.join(dorkHome, FOLDER);
}

/** Data folders whose foreign pin was already logged by this process. */
const toldForeign = new Set<string>();

/**
 * Whether a pin on disk may be used: a person's own computer may change hubs, an agent
 * computer's folder keeps its first home. One that cannot be told is not used.
 */
function ofThisFolder(pin: RelayPin, dorkHome: string): boolean {
  if (pin.role !== 'agent-computer') return true;
  try {
    if (settleFolderHome(dorkHome, pin.hubKey)) return true;
  } catch (error) {
    logger.warn(
      '[SessionRelay] Could not check whose data folder this is, so the relay stays off',
      {
        error: (error as Error).name,
      }
    );
    return false;
  }
  if (!toldForeign.has(dorkHome)) {
    toldForeign.add(dorkHome);
    logger.warn(
      '[SessionRelay] This data folder belongs to another DorkOS, so its link is not used. To link to the new one, start DorkOS with a new, empty data folder.'
    );
  }
  return false;
}

/**
 * The pin, or `null` when there is none or it cannot be read. A pin that does
 * not parse is never dialed: the relay stays off and the owner re-links. Nor
 * is an agent computer's pin for a home that is not its data folder's.
 *
 * @param dorkHome - The data folder; defaults to the live one.
 */
export function readRelayPin(dorkHome: string = resolveDorkHome()): RelayPin | null {
  let text: string;
  try {
    text = fs.readFileSync(path.join(folder(dorkHome), PIN_FILE), 'utf8');
  } catch {
    return null;
  }
  try {
    const parsed = StoredPinSchema.safeParse(JSON.parse(text));
    if (parsed.success) return ofThisFolder(parsed.data, dorkHome) ? parsed.data : null;
  } catch {
    // Falls through to the warning below.
  }
  logger.warn('[SessionRelay] The relay pin could not be read, so the relay stays off');
  return null;
}

/**
 * Save the pin. Only the owner's own turn-on at this computer may call this
 * (B3), and the re-key after the pinned hub signed everyone out, which
 * changes only the relay secret (`dialer/relay-rekey.ts`); nothing reachable over
 * the relay, a tunnel or Cloud does.
 *
 * @param pin - The pin to keep.
 * @param dorkHome - The data folder; defaults to the live one.
 * @throws {@link FolderHasHomeError} when the data folder is an agent computer's for another home.
 */
export async function writeRelayPin(
  pin: RelayPinInput,
  dorkHome: string = resolveDorkHome()
): Promise<void> {
  const checked = RelayPinSchema.parse(pin);
  const before = readRelayPin(dorkHome);
  // For any role: what an agent computer's folder holds goes to its own home only.
  if (!folderTakesHome(dorkHome, checked.hubKey)) throw new FolderHasHomeError();
  await writeFileAtomic(path.join(folder(dorkHome), PIN_FILE), JSON.stringify(checked), {
    mode: FILE_MODE,
  });
  // Settled only once the pin is saved, so a link that failed ties the folder to nobody.
  if (checked.role === 'agent-computer' && !settleFolderHome(dorkHome, checked.hubKey)) {
    throw new FolderHasHomeError();
  }
  // A new link (another computer id or account) starts its passkeys afresh.
  if (
    !before ||
    before.computerId !== checked.computerId ||
    before.accountId !== checked.accountId
  ) {
    passkeyEnrolment().cancel();
    if (before) dropStaleApprovalKeys(checked, dorkHome);
    else dropOrphanApprovalKeys(dorkHome);
  }
}

/**
 * With no pin before this one, any keys file was written after an Unlink (a
 * passkey finishing as the link went), so it belongs to no link: remove it,
 * readable or not. Audited.
 */
function dropOrphanApprovalKeys(dorkHome: string): void {
  if (!fs.existsSync(approvalKeysPath(dorkHome))) return;
  removeApprovalKeysFile(dorkHome);
  auditPin({
    action: 'relay.passkey.removed-stale',
    operation: 'remove',
    outcome: 'ok',
    target: { type: 'session-relay', id: 'this-computer' },
    summary: 'Removed approvals passkeys left from before this computer was linked',
  });
}

/**
 * Remove approvals passkeys made for another link: a keys file whose user
 * handle is not this pin's (or any, when this pin names no account). Audited.
 * A damaged file is left for the owner to remove in Settings.
 */
function dropStaleApprovalKeys(pin: RelayPin, dorkHome: string): void {
  const keys = readApprovalKeys(dorkHome);
  if (!keys) return;
  const handle = pin.accountId ? approvalUserHandle(pin.accountId, pin.computerId) : null;
  if (keys.userHandle === handle) return;
  fs.rmSync(approvalKeysPath(dorkHome), { force: true });
  auditPin({
    action: 'relay.passkey.removed-stale',
    operation: 'remove',
    outcome: 'ok',
    target: { type: 'session-relay', id: 'this-computer' },
    summary: `Removed ${keys.keys.length} approvals passkey(s) made for another hub account`,
  });
}

/** The tail of the queue every pin change waits in. */
let pinQueue: Promise<unknown> = Promise.resolve();

/**
 * Run one change to the pin after every change before it has finished, so
 * two can never interleave: a resume racing an unlink cannot bring the pin
 * back, and two links cannot both pass "not linked yet". Every writer of the
 * pin (link, level, pause, resume, unlink) goes through here, and checks the
 * pin again inside `change`, never before it.
 *
 * @param change - The change; it reads the pin itself.
 * @returns What `change` returned.
 */
export function withRelayPinLock<T>(change: () => T | Promise<T>): Promise<T> {
  const run = pinQueue.then(change, change);
  // The queue goes on whatever this change came to.
  pinQueue = run.catch(() => undefined);
  return run;
}

/**
 * Change the owner's switches on the pin there is, atomically as a whole file.
 *
 * @param patch - The level, the pause, or both.
 * @param dorkHome - The data folder; defaults to the live one.
 * @returns The pin as now stored, or `null` when there is none to change.
 */
export async function updateRelayPin(
  patch: Partial<Pick<RelayPin, 'level' | 'paused'>>,
  dorkHome: string = resolveDorkHome()
): Promise<RelayPin | null> {
  const pin = readRelayPin(dorkHome);
  if (!pin) return null;
  const next = RelayPinSchema.parse({ ...pin, ...patch });
  await writeRelayPin(next, dorkHome);
  return next;
}

/**
 * Forget the pin: the relay is off from this moment, whether or not the
 * network is up. The approvals passkeys go with it, so a hub linked later
 * never inherits them, and so does any passkey being added. The computer key stays, so linking again keeps its
 * identity.
 * The caller passes the live dialer's close (`closeSessionRelay`), so an open
 * connection ends at once as well; the dialer also rechecks the pin on every
 * viewer report.
 *
 * @param dorkHome - The data folder; defaults to the live one.
 * @param onCleared - Called once the pin is gone, to close an open connection.
 */
export function clearRelayPin(
  dorkHome: string = resolveDorkHome(),
  onCleared: () => void = () => undefined
): void {
  fs.rmSync(path.join(folder(dorkHome), PIN_FILE), { force: true });
  removeApprovalKeysFile(dorkHome);
  // A passkey being added now could only land for a link that is gone.
  passkeyEnrolment().cancel();
  // An open connection ends now too, not only the next dial.
  onCleared();
}

/** The key, read once per data folder per process. */
const keyCache = new Map<string, KeyObject>();

/**
 * This computer's long-lived Ed25519 signing key, made on first use. Two
 * processes reaching a fresh folder together settle on one key.
 *
 * @param dorkHome - The data folder; defaults to the live one.
 */
export function computerSigningKey(dorkHome: string = resolveDorkHome()): KeyObject {
  const cached = keyCache.get(dorkHome);
  if (cached) return cached;
  const file = path.join(folder(dorkHome), KEY_FILE);
  let pem: string;
  try {
    pem = fs.readFileSync(file, 'utf8');
  } catch {
    // None yet: mint one, and settle on whichever another process wrote first.
    const { privateKey } = generateKeyPairSync('ed25519');
    const minted = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    pem = claimSecretText(file, minted, FILE_MODE).value;
  }
  const key = signingKeyFromPem(pem);
  keyCache.set(dorkHome, key);
  return key;
}

/**
 * This computer's public key, as its hub pins it at link time.
 *
 * @param dorkHome - The data folder; defaults to the live one.
 */
export function computerPublicKey(dorkHome: string = resolveDorkHome()): string {
  return pinnableKey(computerSigningKey(dorkHome));
}
