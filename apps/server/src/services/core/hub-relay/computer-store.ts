/**
 * What a hub knows about each computer it serves over the session relay (ADR
 * 261015-042933 rules 4 and 5, spec `everything-is-a-space` step B1): the
 * computer's id, a hash of its relay secret, and the Ed25519 public key the
 * computer's `finish` must be signed with.
 *
 * The secret itself is never kept here, only its SHA-256, so reading this file
 * is not enough to dial in as a computer; and the pinned key means a stolen
 * secret is not enough either. Records are written only by the linking flow
 * (step B3, through `linkComputer` in this folder's `index.ts`, which also
 * closes a replaced computer's live connection); nothing reachable over the
 * relay writes here.
 *
 * **What each computer is** (`role`) is the home's own record, from the link
 * code it redeemed (spec `space-computer-contract` §4.2, step W2); nothing a
 * computer sends sets it. A record written before roles (format 1) reads as a
 * `computer` linked over `https`. Records are always written in the newest
 * format, which a DorkOS from before it reads as no computers: it fails closed.
 *
 * One owner-only (`0600`) JSON file in an owner-only (`0700`) folder,
 * `<data folder>/hub-relay/computers.json`, written atomically. The parsed list
 * is kept in memory until this process writes the file or its modification
 * time or size changes, so a dial does not re-read it. A file that does not parse reads as no computers, so a
 * damaged file refuses every dial rather than admitting one.
 *
 * @module services/core/hub-relay/computer-store
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { withFileLock } from '@dorkos/shared/atomic-write';
import { RelayPinnedHubKeySchema } from '@dorkos/shared/session-relay';
import { HostRefSchema } from '@dorkos/shared/space-computers';
import { ComputerRoleSchema, LinkedViaSchema } from '@dorkos/shared/wire/link';
import { resolveDorkHome } from '../../../lib/dork-home.js';
import { logger } from '../../../lib/logger.js';

const FOLDER = 'hub-relay';
const FILE = 'computers.json';
const FILE_MODE = 0o600;
const FOLDER_MODE = 0o700;

/** Most computers one hub serves. Linking one more is refused. */
export const HUB_RELAY_MAX_COMPUTERS = 32;

/** Base64url of exactly 32 bytes, unpadded: a SHA-256 or a raw Ed25519 key. */
const Base64url32Schema = z
  .string()
  .length(43)
  .regex(/^[A-Za-z0-9_-]+$/);

/** A linked computer's record as format 1 wrote it, before roles. */
const LinkedComputerV1Schema = z.strictObject({
  /** The record's own format, so a later release can read an older one. */
  v: z.literal(1),
  /** The computer's id, as its `hello` names it. */
  computerId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[\w.:-]+$/),
  /** SHA-256 of the computer's relay secret, base64url. Never the secret. */
  secretHash: Base64url32Schema,
  /** The computer's Ed25519 public key, raw 32 bytes base64url (`pinnableKey`). */
  computerKey: RelayPinnedHubKeySchema,
  /**
   * The name the computer linked with, as its owner sees it. Optional, so a
   * record written before names were kept still reads.
   */
  computerName: z.string().min(1).max(64).optional(),
  /** When it was linked (ISO 8601). */
  linkedAt: z.string().datetime(),
});

/** One linked computer, as stored (format 2). */
export const LinkedComputerSchema = LinkedComputerV1Schema.extend({
  v: z.literal(2),
  /** What it is, from the link code it redeemed; never from what it sent. */
  role: ComputerRoleSchema,
  /** The pipe it was linked over, from the link code. Only `https` before step W6. */
  linkedVia: LinkedViaSchema,
  /**
   * The id of its computer record, exactly `dork:host:` and a ULID the home
   * minted (step W5, `services/space-computers/`). Only an agent computer has
   * one: a Mac linked for the chat operations has no record.
   */
  hostId: HostRefSchema.optional(),
  /**
   * Set when the hub signed everyone out (`hub/hub-sessions-end.ts`): the
   * secret no longer opens a connection, and the computer must re-key with a
   * request signed by its pinned key ({@link rekeyLinkedComputer}).
   */
  rekeyNeeded: z.literal(true).optional(),
}).refine((row) => row.hostId === undefined || row.role === 'agent-computer', {
  message: 'only an agent computer has a record',
  path: ['hostId'],
});

/** See {@link LinkedComputerSchema}. */
export type LinkedComputer = z.infer<typeof LinkedComputerSchema>;

/** Fields only format 2 has; a format 1 record holding one is not upgraded. */
const V2_ONLY = ['role', 'linkedVia', 'hostId', 'rekeyNeeded'];

/**
 * A stored record of either format, read as format 2: a format 1 record is a
 * `computer` linked over `https`. Upgraded before the strict check, so a
 * failure still names the field that failed.
 */
const StoredComputerSchema = z.preprocess((stored) => {
  if (typeof stored !== 'object' || stored === null) return stored;
  const old = stored as Record<string, unknown>;
  if (old.v !== 1 || V2_ONLY.some((field) => field in old)) return stored;
  return { ...old, v: 2, role: 'computer', linkedVia: 'https' };
}, LinkedComputerSchema);

const FileSchema = z.array(StoredComputerSchema).max(HUB_RELAY_MAX_COMPUTERS);

/** What the linking flow hands {@link linkComputer}. */
export type LinkComputerInput = Pick<
  LinkedComputer,
  'computerId' | 'secretHash' | 'computerKey' | 'computerName' | 'role' | 'linkedVia' | 'hostId'
>;

function filePath(dorkHome: string): string {
  return path.join(dorkHome, FOLDER, FILE);
}

/** The parsed list per data folder (`null`: the file did not parse), with the file stamp it was read at. */
const cache = new Map<string, { stamp: string; computers: LinkedComputer[] | null }>();

/** Make the folder owner-only, whether it is new or already there. */
function ensureFolder(dorkHome: string): void {
  const dir = path.join(dorkHome, FOLDER);
  fs.mkdirSync(dir, { recursive: true, mode: FOLDER_MODE });
  fs.chmodSync(dir, FOLDER_MODE);
}

/**
 * Which part of the file failed to parse, naming a record by its position and
 * never quoting a value, so the log carries no id, hash or key.
 */
function describeFailure(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'unknown';
  if (issue.path.length === 0) {
    return issue.code === 'too_big' ? 'too many computers' : 'not a list of computers';
  }
  const field = issue.path[1];
  return `computer ${String(issue.path[0])}${field === undefined ? '' : ` (${String(field)})`}`;
}

/**
 * The hash a hub keeps of a relay secret: SHA-256, base64url. The secret is
 * 32 random bytes, so a plain hash is enough; nothing to stretch.
 *
 * @param secret - The relay secret as the computer presents it.
 */
export function relaySecretHash(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('base64url');
}

/**
 * Every computer this hub serves, or none when the file is missing or does
 * not parse.
 *
 * @param dorkHome - The data folder; defaults to the live one.
 */
export function readLinkedComputers(dorkHome: string = resolveDorkHome()): LinkedComputer[] {
  const read = readLinkedComputersChecked(dorkHome);
  return read.ok ? read.rows : [];
}

/** What {@link readLinkedComputersChecked} found. */
export type CheckedLinkedComputers =
  /** The file is missing (no computers), or it parsed. */
  | { ok: true; rows: LinkedComputer[] }
  /** The file is there and does not parse. */
  | { ok: false };

/**
 * Every computer this hub serves, telling a missing file (no computers) from
 * one that is there and does not parse. The channel reads either as no
 * computers; a repair of the computer records must not, or it would take an
 * unreadable file for every computer gone.
 *
 * @param dorkHome - The data folder; defaults to the live one.
 */
export function readLinkedComputersChecked(
  dorkHome: string = resolveDorkHome()
): CheckedLinkedComputers {
  const file = filePath(dorkHome);
  let stamp: string;
  try {
    const stat = fs.statSync(file);
    stamp = `${stat.mtimeMs}:${stat.size}`;
  } catch {
    cache.delete(dorkHome);
    return { ok: true, rows: [] };
  }
  const cached = cache.get(dorkHome);
  const computers = cached?.stamp === stamp ? cached.computers : parseFile(file);
  if (cached?.stamp !== stamp) cache.set(dorkHome, { stamp, computers });
  return computers === null ? { ok: false } : { ok: true, rows: [...computers] };
}

/** Read and check the file; anything wrong is `null`. */
function parseFile(file: string): LinkedComputer[] | null {
  let json: unknown;
  try {
    json = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    logger.warn('[HubRelay] The linked computers could not be read, so none can connect', {
      failed: 'not JSON',
    });
    return null;
  }
  const parsed = FileSchema.safeParse(json);
  if (parsed.success) return parsed.data;
  logger.warn('[HubRelay] The linked computers could not be read, so none can connect', {
    failed: describeFailure(parsed.error),
  });
  return null;
}

/** Write the list, owner-only, and drop the cached copy. */
async function writeList(
  dorkHome: string,
  write: (data: string, options: { mode: number }) => Promise<void>,
  computers: LinkedComputer[]
): Promise<void> {
  ensureFolder(dorkHome);
  try {
    await write(JSON.stringify(computers), { mode: FILE_MODE });
  } finally {
    cache.delete(dorkHome);
  }
}

/**
 * Thrown when the store will not take one more computer: the hub is full, or
 * the relay secret already belongs to another computer. Nothing is written.
 */
export class LinkedComputerRefusedError extends Error {
  /**
   * Refuse the link, saying why.
   *
   * @param message - Why, never naming an id, hash or key.
   */
  constructor(message: string) {
    super(message);
    this.name = 'LinkedComputerRefusedError';
  }
}

/**
 * Thrown when the linked computers' file is there and does not parse. Nothing
 * is written over it: a link would otherwise replace every computer in it
 * with one.
 */
export class LinkedComputersUnreadableError extends Error {
  constructor() {
    super('The linked computers could not be read');
    this.name = 'LinkedComputersUnreadableError';
  }
}

/**
 * Thrown when a link would change what an already linked computer is: its
 * role. Nothing is written and no connection is closed; the owner removes the
 * computer first, then links it again.
 */
export class LinkedComputerRoleMismatchError extends Error {
  constructor() {
    super('That computer is already linked as something else');
    this.name = 'LinkedComputerRoleMismatchError';
  }
}

/**
 * Thrown when a link names a computer id already linked under another key.
 * Nothing is written and no connection is closed: a fresh link code is not
 * enough to take over a computer the hub already serves.
 */
export class LinkedComputerKeyMismatchError extends Error {
  constructor() {
    super('That computer id is already linked under another key');
    this.name = 'LinkedComputerKeyMismatchError';
  }
}

/**
 * Thrown when the link code a link was made with was voided while the link
 * was in flight (the hub signed everyone out). Nothing is written.
 */
export class LinkCodeVoidedError extends Error {
  constructor() {
    super('That link code no longer works');
    this.name = 'LinkCodeVoidedError';
  }
}

/**
 * Store a computer's record, or replace the record of one already linked under
 * the same id and the same key (a relink, which rotates its secret). Mints
 * nothing: the caller (step B3) made the secret and hands over only its hash.
 * Refuses a 33rd computer, a secret hash another computer has, an id already
 * linked under another key ({@link LinkedComputerKeyMismatchError}), and a
 * relink as another role ({@link LinkedComputerRoleMismatchError}), and any
 * write while the file is there and does not parse
 * ({@link LinkedComputersUnreadableError}).
 * Closes no connection: B3 calls `linkComputer` from this folder's
 * `index.ts`, which does.
 *
 * @param input - The computer's id, secret hash, public key, and its role and pipe from the code.
 * @param dorkHome - The data folder; defaults to the live one.
 * @param codeStillGood - Whether the code it was linked with still counts,
 *   checked under the lock ({@link LinkCodeVoidedError}).
 * @returns The stored record, and whether it replaced one.
 */
export async function storeLinkedComputer(
  input: LinkComputerInput,
  dorkHome: string = resolveDorkHome(),
  codeStillGood: () => boolean = () => true
): Promise<{ record: LinkedComputer; replaced: boolean }> {
  const record = LinkedComputerSchema.parse({
    v: 2,
    ...input,
    linkedAt: new Date().toISOString(),
  });
  return withFileLock(filePath(dorkHome), async (write) => {
    if (!codeStillGood()) throw new LinkCodeVoidedError();
    const read = readLinkedComputersChecked(dorkHome);
    if (!read.ok) throw new LinkedComputersUnreadableError();
    const all = read.rows;
    const existing = all.find((c) => c.computerId === record.computerId);
    if (existing && existing.computerKey !== record.computerKey) {
      throw new LinkedComputerKeyMismatchError();
    }
    if (existing && existing.role !== record.role) throw new LinkedComputerRoleMismatchError();
    const others = all.filter((c) => c.computerId !== record.computerId);
    if (others.some((c) => c.secretHash === record.secretHash)) {
      throw new LinkedComputerRefusedError('That relay secret already belongs to another computer');
    }
    if (others.length >= HUB_RELAY_MAX_COMPUTERS) {
      throw new LinkedComputerRefusedError(
        `A hub serves at most ${HUB_RELAY_MAX_COMPUTERS} computers`
      );
    }
    await writeList(dorkHome, write, [...others, record]);
    return { record, replaced: others.length !== all.length };
  });
}

/**
 * Forget a computer: its secret no longer opens a connection. The caller also
 * closes any connection it has open (`dropComputerConnection`).
 *
 * @param computerId - The computer to forget.
 * @param dorkHome - The data folder; defaults to the live one.
 * @returns Whether it was linked.
 */
export async function unlinkComputer(
  computerId: string,
  dorkHome: string = resolveDorkHome()
): Promise<boolean> {
  return withFileLock(filePath(dorkHome), async (write) => {
    const all = readLinkedComputers(dorkHome);
    const kept = all.filter((c) => c.computerId !== computerId);
    if (kept.length === all.length) return false;
    await writeList(dorkHome, write, kept);
    return true;
  });
}

/**
 * Write the id of an agent computer's record into its row (step W5): what the
 * record's writer does when a row has no valid record, after it made one.
 * Writes nothing for a computer that is not linked, or not an agent computer.
 *
 * @param computerId - The computer, by its channel id.
 * @param hostId - The record's reference, `dork:host:<ULID>`.
 * @param dorkHome - The data folder; defaults to the live one.
 * @returns Whether a row was written.
 */
export async function setLinkedComputerHostId(
  computerId: string,
  hostId: string,
  dorkHome: string = resolveDorkHome()
): Promise<boolean> {
  return withFileLock(filePath(dorkHome), async (write) => {
    const all = readLinkedComputers(dorkHome);
    const row = all.find((c) => c.computerId === computerId);
    if (!row || row.role !== 'agent-computer') return false;
    const updated = LinkedComputerSchema.parse({ ...row, hostId });
    await writeList(
      dorkHome,
      write,
      all.map((c) => (c === row ? updated : c))
    );
    return true;
  });
}

/** What {@link endRelaySecrets} did. */
export interface EndedRelaySecrets {
  /** Computers kept, whose secret no longer works until they re-key. */
  rekeyNeeded: string[];
  /** Computers linked at or after the exposure began, now forgotten. */
  dropped: string[];
}

/**
 * Stop every linked computer's relay secret working, for "sign everyone out"
 * (`hub/hub-sessions-end.ts`). A computer linked at or after `since` is
 * forgotten, and its owner links it again. Every other computer is marked to re-key with its pinned key. With
 * no `since`, the exposure may have started at any time, so every computer is
 * forgotten. Safe to run twice. Refuses, writing nothing, while the file is
 * there and does not parse. Closes no connection; the caller does.
 *
 * @param since - When the exposure may have started, or `null` for unknown.
 * @param dorkHome - The data folder; defaults to the live one.
 */
export async function endRelaySecrets(
  since: Date | null,
  dorkHome: string = resolveDorkHome()
): Promise<EndedRelaySecrets> {
  return withFileLock(filePath(dorkHome), async (write) => {
    const read = readLinkedComputersChecked(dorkHome);
    if (!read.ok) throw new LinkedComputersUnreadableError();
    // A link still in flight is refused where it is written (its code is void).
    const linkedBefore = (row: LinkedComputer) =>
      since !== null && new Date(row.linkedAt).getTime() < since.getTime();
    const kept = read.rows
      .filter(linkedBefore)
      .map((row) => LinkedComputerSchema.parse({ ...row, rekeyNeeded: true }));
    const dropped = read.rows.filter((row) => !linkedBefore(row)).map((row) => row.computerId);
    if (read.rows.length > 0) await writeList(dorkHome, write, kept);
    return { rekeyNeeded: kept.map((row) => row.computerId), dropped };
  });
}

/**
 * Give a marked computer the relay secret it picked, by hash, once its signed
 * re-key checked out (`computer-rekey.ts`). The same hash again answers `true`;
 * an unlinked or unmarked computer, or another computer's hash, `false`.
 *
 * @param computerId - The computer re-keying.
 * @param secretHash - SHA-256 of its new relay secret ({@link relaySecretHash}).
 * @param dorkHome - The data folder; defaults to the live one.
 */
export async function rekeyLinkedComputer(
  computerId: string,
  secretHash: string,
  dorkHome: string = resolveDorkHome()
): Promise<boolean> {
  return withFileLock(filePath(dorkHome), async (write) => {
    const read = readLinkedComputersChecked(dorkHome);
    if (!read.ok) return false;
    const row = read.rows.find((c) => c.computerId === computerId);
    // The same re-key again, its answer lost: already done.
    if (row && !row.rekeyNeeded && row.secretHash === secretHash) return true;
    if (!row?.rekeyNeeded) return false;
    if (read.rows.some((c) => c.secretHash === secretHash)) return false;
    const { rekeyNeeded: _done, ...rest } = row;
    const updated = LinkedComputerSchema.parse({ ...rest, secretHash });
    await writeList(
      dorkHome,
      write,
      read.rows.map((c) => (c === row ? updated : c))
    );
    return true;
  });
}

/**
 * The linked computer a relay secret belongs to, or `null`. Compares hashes in
 * constant time and always walks the whole list, so how long it takes says
 * nothing about which computer, or how much of a hash, matched.
 *
 * @param secret - The secret from the dial's `Authorization` header.
 * @param dorkHome - The data folder; defaults to the live one.
 */
export function findComputerBySecret(
  secret: string,
  dorkHome: string = resolveDorkHome()
): LinkedComputer | null {
  const offered = Buffer.from(relaySecretHash(secret), 'base64url');
  let found: LinkedComputer | null = null;
  for (const computer of readLinkedComputers(dorkHome)) {
    const stored = Buffer.from(computer.secretHash, 'base64url');
    if (stored.length === offered.length && timingSafeEqual(stored, offered) && !found) {
      found = computer;
    }
  }
  return found;
}
