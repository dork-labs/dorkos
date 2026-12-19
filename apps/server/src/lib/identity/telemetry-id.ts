/**
 * The anonymous id every usage-data channel sends to dorkos.ai as its
 * `distinctId` (DOR-5010).
 *
 * It lives in `<dorkHome>/telemetry-id`, apart from the install id
 * (`lib/instance-id.ts`). The install id also salts agent ids, owns this
 * computer's connections and names the owner in the audit log, so it must never
 * change. This one can: "Forget this install" in Settings › Privacy & data gives
 * it a new value and asks dorkos.ai to delete what was sent under the old one.
 *
 * The first time it is needed, it is seeded from the install id, so usage data
 * already sent keeps one id. A marker file records that seeding happened, and
 * once it has, a missing id file is replaced by a new random id, never seeded
 * from the install id again: a forgotten id must not come back.
 *
 * @module lib/identity/telemetry-id
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { readInstanceId } from '../instance-id.js';

/** File name (under dorkHome) holding the usage-data id. */
const TELEMETRY_ID_FILENAME = 'telemetry-id';

/** File name (under dorkHome) whose presence says the id was seeded once. */
const TELEMETRY_ID_SEEDED_MARKER = 'telemetry-id.seeded';

/** Called with the new id whenever the usage-data id changes. */
export type TelemetryIdListener = (id: string) => void;

/** How long a forget waits for sends already under way before it asks dorkos.ai to delete. */
const TELEMETRY_SEND_SETTLE_MS = 5_000;

const cache = new Map<string, string>();
const listeners = new Set<TelemetryIdListener>();
const inFlight = new Set<Promise<unknown>>();
let processOnlyId: string | undefined;
// Bumped on every change, so a read that started before one never caches the old id.
let generation = 0;

async function readTrimmed(filePath: string): Promise<string | undefined> {
  try {
    return (await fs.readFile(filePath, 'utf8')).trim() || undefined;
  } catch {
    return undefined;
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/** Write the id through a temp file, so a reader never sees half of one. */
async function writeId(dorkHome: string, id: string): Promise<void> {
  const filePath = path.join(dorkHome, TELEMETRY_ID_FILENAME);
  const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  await fs.mkdir(dorkHome, { recursive: true });
  try {
    await fs.writeFile(tmp, id, 'utf8');
    await fs.rename(tmp, filePath);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

function setCurrent(dorkHome: string, id: string): void {
  generation += 1;
  cache.set(dorkHome, id);
  for (const listener of listeners) {
    try {
      listener(id);
    } catch {
      // A listener's failure must not stop the others from dropping old-id work.
    }
  }
}

/**
 * Read the usage-data id, making it on first use: seeded from the install id
 * the first time, a new random id if the file later goes missing.
 *
 * @param dorkHome - The resolved dorkHome path.
 * @returns The id every usage-data channel sends as its `distinctId`.
 */
export async function getOrCreateTelemetryId(dorkHome: string): Promise<string> {
  const cached = cache.get(dorkHome);
  if (cached) return cached;
  const started = generation;
  const found = await readTrimmed(path.join(dorkHome, TELEMETRY_ID_FILENAME));
  // A change landed while this read was on disk: the change's id is the one in use.
  if (generation !== started) return cache.get(dorkHome) ?? getOrCreateTelemetryId(dorkHome);
  if (found) {
    cache.set(dorkHome, found);
    return found;
  }
  const marker = path.join(dorkHome, TELEMETRY_ID_SEEDED_MARKER);
  const seeded = await exists(marker);
  const id = (!seeded && (await readInstanceId(dorkHome))) || randomUUID();
  try {
    await writeId(dorkHome, id);
    if (!seeded) await fs.writeFile(marker, '', 'utf8');
  } catch {
    // Not writable: an id for this run only, so nothing forgotten is reused.
    return (processOnlyId ??= randomUUID());
  }
  if (generation !== started) return cache.get(dorkHome) ?? id;
  cache.set(dorkHome, id);
  return id;
}

/**
 * Track one send that carries the usage-data id, so a forget can wait for it.
 *
 * @param send - The send under way.
 * @returns The same send.
 */
export function trackTelemetrySend<T>(send: Promise<T>): Promise<T> {
  inFlight.add(send);
  void send.then(
    () => inFlight.delete(send),
    () => inFlight.delete(send)
  );
  return send;
}

/** Wait for every tracked send, at most {@link TELEMETRY_SEND_SETTLE_MS}. */
async function settleTelemetrySends(): Promise<void> {
  if (inFlight.size === 0) return;
  let timer: NodeJS.Timeout | undefined;
  const cap = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, TELEMETRY_SEND_SETTLE_MS);
  });
  await Promise.race([Promise.allSettled([...inFlight]), cap]);
  clearTimeout(timer);
}

/**
 * Give this install a new usage-data id, written before anything else is sent.
 * Every listener hears the new id, so work queued under the old one is dropped,
 * and a send already under way with the old id is waited for: the old id's last
 * data reaches dorkos.ai before the forget does, never after it.
 *
 * The desktop shell and the CLI read the id file on their own. A crash report
 * they send while a forget waits for dorkos.ai carries the new id; if the forget
 * is then refused and the old id restored, that report sits under an id nothing
 * uses again. The window is the forget's one request.
 *
 * @param dorkHome - The resolved dorkHome path.
 * @returns The id that was in use, and the one now in use.
 */
export async function rotateTelemetryId(
  dorkHome: string
): Promise<{ previous: string; current: string }> {
  const previous = await getOrCreateTelemetryId(dorkHome);
  const current = randomUUID();
  await writeId(dorkHome, current);
  await fs.writeFile(path.join(dorkHome, TELEMETRY_ID_SEEDED_MARKER), '', 'utf8');
  setCurrent(dorkHome, current);
  await settleTelemetrySends();
  return { previous, current };
}

/**
 * Put a previous usage-data id back: a forget that dorkos.ai did not accept
 * changes nothing.
 *
 * @param dorkHome - The resolved dorkHome path.
 * @param id - The id to restore.
 */
export async function restoreTelemetryId(dorkHome: string, id: string): Promise<void> {
  await writeId(dorkHome, id);
  setCurrent(dorkHome, id);
}

/** File name (under dorkHome) naming the last usage-data id handed to an account link. */
const TELEMETRY_ID_LINKED_MARKER = 'telemetry-id.linked';

/**
 * Record that this id went into an account link's descriptor: once the link
 * completes, dorkos.ai merges it into the account's person, so only deleting the
 * account removes its data, and "Forget this install" stays off for it. Written
 * when the descriptor is built; a reader counts it only on a computer that has
 * completed a link at some point (see `forget-install.ts`).
 *
 * @param dorkHome - The resolved dorkHome path.
 * @param id - The id the link descriptor carried.
 */
export async function markTelemetryIdLinked(dorkHome: string, id: string): Promise<void> {
  await fs.mkdir(dorkHome, { recursive: true });
  await fs.writeFile(path.join(dorkHome, TELEMETRY_ID_LINKED_MARKER), id, 'utf8');
  // This link carries the id: a yes held back for the next link lifts once it
  // completes ({@link releaseAccountLinkHoldOnLink}), never at its start, so a
  // link started and then cancelled keeps the hold.
  const held = path.join(dorkHome, ACCOUNT_LINK_HELD_MARKER);
  if (await exists(held)) await fs.writeFile(held, HOLD_PENDING, 'utf8');
}

/** File name (under dorkHome) holding a turned-on account link back until the next link. */
const ACCOUNT_LINK_HELD_MARKER = 'telemetry-id.link-held';

/** The hold's content once a link that carries the id has started: it lifts when that link completes. */
const HOLD_PENDING = 'pending';

/**
 * Hold usage events back from joining the account until the next account link
 * (DOR-5723). The owner's door writes it when it turns the account link on: the
 * yes only records the choice, so a computer already linked must not start
 * joining events to the account before a link runs again. A link that
 * carries the id marks it pending ({@link markTelemetryIdLinked}), and only
 * that link completing removes it ({@link releaseAccountLinkHoldOnLink}).
 *
 * @param dorkHome - The resolved dorkHome path.
 */
export async function holdAccountLinkUntilNextLink(dorkHome: string): Promise<void> {
  await fs.mkdir(dorkHome, { recursive: true });
  await fs.writeFile(path.join(dorkHome, ACCOUNT_LINK_HELD_MARKER), 'held', 'utf8');
}

/**
 * Whether a turned-on account link still waits for the next link
 * ({@link holdAccountLinkUntilNextLink}).
 *
 * @param dorkHome - The resolved dorkHome path.
 */
export async function accountLinkHeldUntilNextLink(dorkHome: string): Promise<boolean> {
  return exists(path.join(dorkHome, ACCOUNT_LINK_HELD_MARKER));
}

/**
 * Put a pending hold back to held when a link starts that carries no id: only
 * a completed link that sent the id may lift it, so a pending mark left by a
 * cancelled one is not spent by a later link that sent none.
 *
 * @param dorkHome - The resolved dorkHome path.
 */
export async function rearmAccountLinkHold(dorkHome: string): Promise<void> {
  const held = path.join(dorkHome, ACCOUNT_LINK_HELD_MARKER);
  if (await exists(held)) await fs.writeFile(held, 'held', 'utf8');
}

/**
 * Lift the hold once a link completes, the new key saved, but only when that
 * link carried the id (the hold is pending). A yes given after the link
 * started, or a link that sent no id, keeps it.
 *
 * @param dorkHome - The resolved dorkHome path.
 */
export async function releaseAccountLinkHoldOnLink(dorkHome: string): Promise<void> {
  const held = path.join(dorkHome, ACCOUNT_LINK_HELD_MARKER);
  if ((await readTrimmed(held)) === HOLD_PENDING) await fs.rm(held, { force: true });
}

/**
 * Whether the usage-data id in use now was ever handed to an account link.
 *
 * @param dorkHome - The resolved dorkHome path.
 */
export async function telemetryIdWasLinked(dorkHome: string): Promise<boolean> {
  return telemetryIdLinkedAs(dorkHome, await getOrCreateTelemetryId(dorkHome));
}

/**
 * Whether exactly `id` was the usage-data id handed to an account link. The
 * usage reporter asks it for the id it is about to send: a computer linked
 * while usage was off sent no id, so its events must not join a person.
 *
 * @param dorkHome - The resolved dorkHome path.
 * @param id - The id to compare with the one the last link descriptor carried.
 */
export async function telemetryIdLinkedAs(dorkHome: string, id: string): Promise<boolean> {
  const linked = await readTrimmed(path.join(dorkHome, TELEMETRY_ID_LINKED_MARKER));
  return linked !== undefined && linked === id;
}

/**
 * Whether the usage-data id in use now is still the install id it was seeded
 * from: before this id existed, a link descriptor carried the install id, so a
 * computer linked then may have had this very id merged into an account.
 *
 * @param dorkHome - The resolved dorkHome path.
 */
export async function telemetryIdIsSeededInstallId(dorkHome: string): Promise<boolean> {
  const installId = await readInstanceId(dorkHome);
  return installId !== undefined && installId === (await getOrCreateTelemetryId(dorkHome));
}

/**
 * Hear every change of the usage-data id, to drop work queued under the old one.
 *
 * @param listener - Called with the new id.
 * @returns A function that stops listening.
 */
export function onTelemetryIdChange(listener: TelemetryIdListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Forget every cached id and listener. For tests only.
 *
 * @internal Exported for testing.
 */
export function resetTelemetryIdForTests(): void {
  cache.clear();
  listeners.clear();
  inFlight.clear();
  processOnlyId = undefined;
}
