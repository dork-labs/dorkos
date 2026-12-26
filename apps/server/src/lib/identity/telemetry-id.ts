/**
 * The anonymous id every usage-data channel sends to dorkos.ai as its
 * `distinctId` (DOR-5010).
 *
 * It lives in `<dorkHome>/telemetry-id`, apart from the install id
 * (`lib/instance-id.ts`). The install id also salts agent ids, owns this
 * computer's connections and names the owner in the audit log, so it must never
 * change. This one can: "Forget this install" in Settings › Privacy & data gives
 * it a new value and asks for what was sent under the old one to be deleted.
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

/**
 * File name (under dorkHome) holding a new id a forget got ready but doesn't use
 * yet. Never read back: if the app stops partway, the old id is still the one in
 * use, and the next forget overwrites this.
 */
const TELEMETRY_ID_STAGED_FILENAME = 'telemetry-id.next';

/** Called with the new id whenever the usage-data id changes. */
export type TelemetryIdListener = (id: string) => void;

/** How long a forget waits for sends already under way before it asks dorkos.ai to delete. */
const TELEMETRY_SEND_SETTLE_MS = 5_000;

const cache = new Map<string, string>();
const listeners = new Set<TelemetryIdListener>();
const inFlight = new Set<Promise<unknown>>();
// Ids a forget replaced: no send may start under one again.
const retired = new Set<string>();
// While set, sends wait: a forget is asking whether the id may change.
let sendsHeld: Promise<void> | null = null;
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

/** Write a file under dorkHome through a temp file, so a reader never sees half of it. */
async function writeAtomic(dorkHome: string, name: string, text: string): Promise<void> {
  const filePath = path.join(dorkHome, name);
  const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  await fs.mkdir(dorkHome, { recursive: true });
  try {
    await fs.writeFile(tmp, text, 'utf8');
    await fs.rename(tmp, filePath);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

/** Write the id through a temp file, so a reader never sees half of one. */
function writeId(dorkHome: string, id: string): Promise<void> {
  return writeAtomic(dorkHome, TELEMETRY_ID_FILENAME, id);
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
function trackTelemetrySend<T>(send: Promise<T>): Promise<T> {
  inFlight.add(send);
  void send.then(
    () => inFlight.delete(send),
    () => inFlight.delete(send)
  );
  return send;
}

/** Wait until no forget holds sends back. Read live consent after it, not before. */
export async function telemetrySendsOpen(): Promise<void> {
  while (sendsHeld) await sendsHeld;
}

/**
 * Start one send that carries the usage-data id: at once, or once a forget
 * holding sends back has its answer. If that forget replaced the id, the send
 * is dropped instead, so nothing leaves under a forgotten id.
 *
 * @param id - The usage-data id the payload carries.
 * @param send - Starts the send.
 */
export async function sendUnderTelemetryId(id: string, send: () => Promise<void>): Promise<void> {
  // Not `telemetrySendsOpen()`: no gap may open between the last check and the send.
  while (sendsHeld) await sendsHeld;
  if (retired.has(id)) return;
  await trackTelemetrySend(send());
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
  retired.add(previous);
  setCurrent(dorkHome, current);
  await settleTelemetrySends();
  return { previous, current };
}

/** A new usage-data id, on disk but not in use yet ({@link stageTelemetryIdChange}). */
export interface StagedTelemetryIdChange {
  /** The id in use until {@link commit}. */
  readonly previous: string;
  /** Put the new id in use: work queued under the old one is dropped, and sends start again. */
  commit(): Promise<void>;
  /** Keep the old id: sends start again, and nothing queued is lost. */
  cancel(): Promise<void>;
}

/**
 * Get a new usage-data id ready without using it yet, for a forget that may
 * only change the id once it is accepted (DOR-5797). Until the caller commits
 * or cancels, every usage-data send waits; ones already under way are waited for
 * first. Feedback a person sends doesn't wait: a forget never deletes it.
 * The new id is written to disk here, so a full disk fails before anyone is
 * asked to delete anything.
 *
 * The desktop shell and the CLI send crash reports on their own and don't
 * wait: one sent before the commit carries the old id.
 *
 * @param dorkHome - The resolved dorkHome path.
 */
export async function stageTelemetryIdChange(dorkHome: string): Promise<StagedTelemetryIdChange> {
  const previous = await getOrCreateTelemetryId(dorkHome);
  const current = randomUUID();
  const idPath = path.join(dorkHome, TELEMETRY_ID_FILENAME);
  const staged = path.join(dorkHome, TELEMETRY_ID_STAGED_FILENAME);
  try {
    await fs.writeFile(staged, current, 'utf8');
    await fs.writeFile(path.join(dorkHome, TELEMETRY_ID_SEEDED_MARKER), '', 'utf8');
  } catch (err) {
    await fs.rm(staged, { force: true }).catch(() => {});
    throw err;
  }
  let release!: () => void;
  sendsHeld = new Promise((resolve) => {
    release = () => {
      sendsHeld = null;
      resolve();
    };
  });
  await settleTelemetrySends();
  return {
    previous,
    async commit() {
      try {
        await fs.rename(staged, idPath);
      } catch {
        // The old id must not come back at the next start: with no file, a new one is made.
        await fs.rm(idPath, { force: true }).catch(() => {});
      }
      retired.add(previous);
      setCurrent(dorkHome, current);
      release();
    },
    async cancel() {
      release();
      await fs.rm(staged, { force: true }).catch(() => {});
    },
  };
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
  retired.delete(id);
  setCurrent(dorkHome, id);
}

/** File name (under dorkHome) naming the usage-data id the last completed account link carried. */
const TELEMETRY_ID_LINKED_MARKER = 'telemetry-id.linked';

/** File name (under dorkHome) listing, one per line, every id a link descriptor ever carried. */
const TELEMETRY_ID_SENT_MARKER = 'telemetry-id.sent';

/** Every id a link descriptor carried, completed or not. */
async function sentIds(dorkHome: string): Promise<Set<string>> {
  const text = await readTrimmed(path.join(dorkHome, TELEMETRY_ID_SENT_MARKER));
  return new Set(
    text
      ?.split('\n')
      .map((line) => line.trim())
      .filter(Boolean) ?? []
  );
}

/** Add an id to the list of ids a link descriptor carried. */
async function addSentId(dorkHome: string, id: string): Promise<void> {
  const ids = await sentIds(dorkHome);
  if (ids.has(id)) return;
  ids.add(id);
  await writeAtomic(dorkHome, TELEMETRY_ID_SENT_MARKER, [...ids].join('\n'));
}

/**
 * Record that this id went into a completed account link: dorkos.ai merged it
 * into the account's person, so this install's usage events may join it. A
 * link writes it only when its key is saved ({@link completeAccountLink}).
 *
 * @param dorkHome - The resolved dorkHome path.
 * @param id - The id the completed link carried.
 */
async function markTelemetryIdLinked(dorkHome: string, id: string): Promise<void> {
  await addSentId(dorkHome, id);
  await writeAtomic(dorkHome, TELEMETRY_ID_LINKED_MARKER, id);
}

/**
 * Note that the link starting now carries this id in its descriptor. Events
 * don't count it as linked yet: the linked marker and the hold's release both
 * wait for that link's key to be saved ({@link completeAccountLink}), so a link
 * started and then cancelled leaves events anonymous and the hold in place.
 * "Forget this install" counts it at once: dorkos.ai may merge the id on
 * approval even when the key never arrives here (see `forget-install.ts`).
 *
 * @param dorkHome - The resolved dorkHome path.
 * @param id - The id the link descriptor carries.
 */
export async function noteLinkCarriesTelemetryId(dorkHome: string, id: string): Promise<void> {
  await addSentId(dorkHome, id);
  if (await accountLinkHeldUntilNextLink(dorkHome)) {
    await writeAtomic(dorkHome, ACCOUNT_LINK_HELD_MARKER, HOLD_PENDING);
  }
}

/**
 * Note that the link starting now carries no id: a pending hold goes back to
 * held, so no link's completion lifts it until one that carries the id starts.
 *
 * @param dorkHome - The resolved dorkHome path.
 */
export async function noteLinkCarriesNoTelemetryId(dorkHome: string): Promise<void> {
  if (await accountLinkHeldUntilNextLink(dorkHome)) {
    await writeAtomic(dorkHome, ACCOUNT_LINK_HELD_MARKER, 'held');
  }
}

/**
 * Finish a link once its new key is saved, with the id that link's own
 * descriptor carried. With an id, it becomes the linked id
 * ({@link markTelemetryIdLinked}) and a hold pending on it lifts
 * ({@link releaseAccountLinkHoldOnLink}). With none, the new account got no id,
 * so an older link's marker stops counting; its id stays on the sent list, so
 * "Forget this install" never asks dorkos.ai about it. Server and CLI both call it at the
 * key save.
 *
 * @param dorkHome - The resolved dorkHome path.
 * @param id - The id the completed link's descriptor carried, if any.
 */
export async function completeAccountLink(dorkHome: string, id: string | undefined): Promise<void> {
  if (id) {
    await markTelemetryIdLinked(dorkHome, id);
    await releaseAccountLinkHoldOnLink(dorkHome);
    return;
  }
  const marker = path.join(dorkHome, TELEMETRY_ID_LINKED_MARKER);
  const previous = await readTrimmed(marker);
  if (previous) await addSentId(dorkHome, previous);
  await fs.rm(marker, { force: true });
}

/** File name (under dorkHome) holding a turned-on account link back until the next link. */
const ACCOUNT_LINK_HELD_MARKER = 'telemetry-id.link-held';

/** The hold's content once a link that carries the id has started: it lifts when that link completes. */
const HOLD_PENDING = 'pending';

/**
 * Hold usage events back from joining the account until the next account link
 * (DOR-5723). A forget on a linked computer writes it for the new id (DOR-5797),
 * and the owner's door writes it when it turns the account link on: the
 * yes only records the choice, so a computer already linked must not start
 * joining events to the account before a link runs again. A link that
 * carries the id marks it pending ({@link noteLinkCarriesTelemetryId}), and only
 * that link completing removes it ({@link completeAccountLink}).
 *
 * @param dorkHome - The resolved dorkHome path.
 */
export async function holdAccountLinkUntilNextLink(dorkHome: string): Promise<void> {
  await writeAtomic(dorkHome, ACCOUNT_LINK_HELD_MARKER, 'held');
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
 * Lift the hold once a link completes, the new key saved, but only when that
 * link carried the id (the hold is pending). A yes given after the link
 * started, or a link that sent no id, keeps it.
 *
 * @param dorkHome - The resolved dorkHome path.
 */
async function releaseAccountLinkHoldOnLink(dorkHome: string): Promise<void> {
  const held = path.join(dorkHome, ACCOUNT_LINK_HELD_MARKER);
  if ((await readTrimmed(held)) === HOLD_PENDING) await fs.rm(held, { force: true });
}

/**
 * Whether the usage-data id in use now was ever handed to an account link,
 * completed or not: "Forget this install" asks the account about it, never
 * dorkos.ai, which may have merged it into an account.
 *
 * @param dorkHome - The resolved dorkHome path.
 */
export async function telemetryIdWasLinked(dorkHome: string): Promise<boolean> {
  const id = await getOrCreateTelemetryId(dorkHome);
  // A marker an older version wrote counts here too: it was written when a link started.
  if ((await readTrimmed(path.join(dorkHome, TELEMETRY_ID_LINKED_MARKER))) === id) return true;
  return (await sentIds(dorkHome)).has(id);
}

/**
 * Whether exactly `id` is the usage-data id the last completed account link
 * carried. The usage reporter asks it for the id it is about to send: a
 * computer linked while usage was off sent no id, and a link started and then
 * cancelled joined no account, so neither's events may join a person.
 *
 * A marker counts only when the sent list names its id too. Older versions
 * wrote the marker when a link started and kept no list, so their marker may
 * name a link that never finished: it waits for the next link instead.
 *
 * @param dorkHome - The resolved dorkHome path.
 * @param id - The id to compare with the one the last completed link carried.
 */
export async function telemetryIdLinkedAs(dorkHome: string, id: string): Promise<boolean> {
  const linked = await readTrimmed(path.join(dorkHome, TELEMETRY_ID_LINKED_MARKER));
  return linked !== undefined && linked === id && (await sentIds(dorkHome)).has(id);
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
  retired.clear();
  sendsHeld = null;
  processOnlyId = undefined;
}
