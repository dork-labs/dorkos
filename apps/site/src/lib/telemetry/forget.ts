/**
 * The background job behind "Forget this install" (DOR-5010): delete what an
 * install sent under one anonymous id, and never touch a person that id was
 * merged into or that is identified (an account).
 *
 * What it removes, for an id that is the install's own: the PostHog person and
 * its events, and this site's own rows for the id (`instance_heartbeats` and
 * `marketplace_install_events`). What it never removes: the `feedback` table,
 * which holds a person's own support reports, and anything for a merged or
 * identified id.
 *
 * This is the only module that reads `POSTHOG_FORGET_API_KEY`. The route
 * (`app/api/telemetry/forget`) asks {@link isForgetConfigured} before it answers
 * and hands the id to {@link forgetTelemetryInstall}, which it runs after the
 * answer has gone out, so the answer never depends on what PostHog knows.
 *
 * The job, step by step (the id is lowercased first: PostHog ids are
 * case-sensitive and the app sends lowercase uuids):
 *
 * 1. Wait {@link FORGET_INGEST_WAIT_MS}, so events the app sent just before the
 *    forget have left PostHog's ingestion pipeline.
 * 2. Look the id up in the persons API. A person with more than one distinct id
 *    is merged (an install linked to an account, say), and an identified person
 *    is an account: stop, so one anonymous request can never erase someone's
 *    account data. An install's own person is never identified. A person with
 *    any property beyond PostHog's own and the job's marker is account-side
 *    (`is_account`, a linked install's snapshot fields): stop too.
 * 3. No person yet (events sent without a person profile): send one `$set`
 *    carrying nothing, so PostHog makes a person the delete can name, then poll
 *    until it shows up.
 * 4. Look up once more right before deleting, and stop if it is merged,
 *    identified or account-side now.
 * 5. Delete this site's stored rows for the id, then `bulk_delete` that one id
 *    with its events.
 *
 * The whole job fits in {@link FORGET_JOB_BUDGET_MS}, inside the route's
 * `maxDuration`: polling stops early when the time left could not cover the
 * steps after it.
 *
 * Logging: only outcome kinds ({@link ForgetOutcome}, {@link StoredRowsOutcome}).
 * Never the id, the key, or anything PostHog answered.
 *
 * @module lib/telemetry/forget
 */
import { eq } from 'drizzle-orm';

import { getDb } from '@/db/client';
import { instanceHeartbeats, marketplaceInstallEvents } from '@/db/schema';
import { env } from '@/env';
import { deriveUiHost } from '@/lib/posthog-host';
import { batchCaptureUrl, POSTHOG_TIMEOUT_MS } from '@/lib/posthog-server';

/** The one fixed property the `$set` stub gives the person it creates, only to be deleted. */
const FORGET_MARKER_PROPERTY = 'dorkos_forget_requested';

/** PostHog's `$` person properties that name someone: never on an install's own person. */
const ACCOUNT_IDENTITY_PROPERTIES = new Set(['$email', '$name', '$user_id']);

/** Wait before the first lookup, in ms, so just-sent events finish ingesting. */
const FORGET_INGEST_WAIT_MS = 10_000;

/** How many times the job looks for a just-created person before it gives up. */
const FORGET_POLL_ATTEMPTS = 8;

/** Wait before each poll, in ms. */
const FORGET_POLL_INTERVAL_MS = 4000;

/**
 * The most the whole job may take, in ms: under the route's `maxDuration` of 60
 * seconds, with room for the function itself. The waits above add up to 42
 * seconds; polling stops early rather than run past this.
 */
const FORGET_JOB_BUDGET_MS = 55_000;

/** Time kept for the steps after polling: the re-check, the delete and our own rows. */
const FORGET_TAIL_RESERVE_MS = 3 * POSTHOG_TIMEOUT_MS;

/** What one forget job ended with on the PostHog side. Logged as a kind only. */
export type ForgetOutcome =
  | 'unconfigured'
  | 'merged_skip'
  | 'identified_skip'
  | 'account_props_skip'
  | 'deleted_queued'
  | 'no_person'
  | 'create_failed'
  | 'lookup_failed'
  | 'delete_failed'
  | 'errored';

/**
 * What happened to this site's own rows for the id: `deleted`, `failed` (the
 * database could not be reached or refused), or `kept` (the PostHog side
 * stopped, so nothing was removed).
 */
type StoredRowsOutcome = 'deleted' | 'failed' | 'kept';

/** The site database handle the job deletes from. */
type ForgetDb = ReturnType<typeof getDb>;

/** Options for {@link forgetTelemetryInstall}. */
export interface ForgetOptions {
  /** Waits before lookups. Defaults to a real timer; tests pass an instant one. */
  sleep?: (ms: number) => Promise<void>;
  /** The clock the time budget reads. Defaults to `Date.now`. */
  now?: () => number;
  /** The database to delete stored rows from. Defaults to {@link getDb}. */
  db?: ForgetDb;
}

/** What a persons lookup found for one id. */
type PersonState = 'none' | 'single' | 'merged' | 'identified' | 'account_props' | 'failed';

/**
 * Whether a person carries only what an unlinked install's person can carry:
 * PostHog's own `$` properties and the job's own marker. Anything else (the
 * site's `is_account`, a linked install's `workspace_snapshot` fields, or any
 * property added later) belongs to an account side, so the job stops. This is
 * an allowlist on purpose: a new account property is refused without a change
 * here. Missing or unreadable properties count as account-side, and so do
 * PostHog's identity keys ({@link ACCOUNT_IDENTITY_PROPERTIES}): the ingest
 * refuses them today, and this guard must not depend on it.
 */
function hasOnlyInstallProperties(properties: unknown): boolean {
  if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) {
    return false;
  }
  return Object.keys(properties).every(
    (key) =>
      (key.startsWith('$') && !ACCOUNT_IDENTITY_PROPERTIES.has(key)) ||
      key === FORGET_MARKER_PROPERTY
  );
}

interface ForgetConfig {
  apiKey: string;
  personsBase: string;
}

interface JobContext {
  config: ForgetConfig;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** Past this time, no new poll starts. */
  pollDeadline: number;
  db: ForgetDb | undefined;
  storedRows: StoredRowsOutcome;
}

/** The key and the persons API base, or `null` when either is unset. */
function forgetConfig(): ForgetConfig | null {
  const apiKey = env.POSTHOG_FORGET_API_KEY;
  const projectId = env.POSTHOG_PROJECT_ID;
  if (!apiKey || !projectId) return null;
  const personsBase = `${deriveUiHost(env.NEXT_PUBLIC_POSTHOG_HOST)}/api/projects/${encodeURIComponent(
    projectId
  )}/persons`;
  return { apiKey, personsBase };
}

/**
 * Whether this deploy can forget at all: both `POSTHOG_FORGET_API_KEY` and
 * `POSTHOG_PROJECT_ID` are set. When not, the route answers `unavailable` for
 * every id, so it never claims a forget it cannot do.
 */
export function isForgetConfigured(): boolean {
  // The project key creates the person a personless id needs before it can be deleted:
  // without it, a forget would answer accepted and delete nothing.
  return forgetConfig() !== null && Boolean(env.POSTHOG_PROJECT_KEY);
}

/** Look one id up and say whether it has no person, its own person, or one an account owns. */
async function lookupPerson(config: ForgetConfig, distinctId: string): Promise<PersonState> {
  const res = await fetch(`${config.personsBase}/?distinct_id=${encodeURIComponent(distinctId)}`, {
    headers: { authorization: `Bearer ${config.apiKey}` },
    signal: AbortSignal.timeout(POSTHOG_TIMEOUT_MS),
  });
  if (!res.ok) return 'failed';
  const body = (await res.json()) as {
    results?: Array<{ distinct_ids?: unknown; is_identified?: unknown; properties?: unknown }>;
  };
  const results = Array.isArray(body.results) ? body.results : [];
  if (results.length === 0) return 'none';
  // Any match carrying more than this one id is merged. An unreadable id list
  // counts as merged too: when unsure, delete nothing.
  const merged = results.some((person) => {
    const ids = person.distinct_ids;
    return !Array.isArray(ids) || ids.length > 1;
  });
  if (merged) return 'merged';
  // An identified person is an account, even with one id. An install's own
  // person never is: the `$set` stub below does not identify.
  if (results.some((person) => person.is_identified === true)) return 'identified';
  return results.every((person) => hasOnlyInstallProperties(person.properties))
    ? 'single'
    : 'account_props';
}

/**
 * Send the one `$set` that makes PostHog create a person for an id that has
 * none. It carries an empty `$set` and turns location lookup off, and nothing
 * else: no address, no version, no other property. Sent with the site's
 * write-only project key, like every other captured event.
 */
async function createPersonStub(distinctId: string): Promise<boolean> {
  const projectKey = env.POSTHOG_PROJECT_KEY;
  if (!projectKey) return false;
  const res = await fetch(batchCaptureUrl(), {
    method: 'POST',
    signal: AbortSignal.timeout(POSTHOG_TIMEOUT_MS),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      api_key: projectKey,
      historical_migration: false,
      batch: [
        // One fixed marker and nothing else: no $ip, nothing from the request but the checked id.
        // The request comes from this server, so the only address PostHog sees is ours.
        {
          event: '$set',
          distinct_id: distinctId,
          properties: { $set: { [FORGET_MARKER_PROPERTY]: true }, $geoip_disable: true },
        },
      ],
    }),
  });
  return res.ok;
}

/** Ask PostHog to delete this one id's person and its events. It answers `202`. */
async function bulkDelete(config: ForgetConfig, distinctId: string): Promise<boolean> {
  const res = await fetch(`${config.personsBase}/bulk_delete/`, {
    method: 'POST',
    headers: { authorization: `Bearer ${config.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ distinct_ids: [distinctId], delete_events: true }),
    signal: AbortSignal.timeout(POSTHOG_TIMEOUT_MS),
  });
  return res.ok;
}

/**
 * Delete this site's own rows for the id: its heartbeat row and its install
 * events. Never the feedback table. A failure is reported as a kind, never thrown.
 */
async function deleteStoredRows(
  db: ForgetDb | undefined,
  distinctId: string
): Promise<StoredRowsOutcome> {
  try {
    const handle = db ?? getDb();
    await handle.delete(instanceHeartbeats).where(eq(instanceHeartbeats.instanceId, distinctId));
    await handle
      .delete(marketplaceInstallEvents)
      .where(eq(marketplaceInstallEvents.installId, distinctId));
    return 'deleted';
  } catch {
    // Not logged: a database error can quote the query's parameters, the id among them.
    return 'failed';
  }
}

/** Poll until the just-created person shows up, the attempts run out, or time does. */
async function waitForPerson(ctx: JobContext, distinctId: string): Promise<PersonState> {
  let state: PersonState = 'none';
  for (let attempt = 0; attempt < FORGET_POLL_ATTEMPTS && state === 'none'; attempt += 1) {
    if (ctx.now() + FORGET_POLL_INTERVAL_MS > ctx.pollDeadline) break;
    await ctx.sleep(FORGET_POLL_INTERVAL_MS);
    state = await lookupPerson(ctx.config, distinctId);
  }
  return state;
}

/** The outcome a non-deletable lookup maps to. */
function stopOutcome(state: Exclude<PersonState, 'single'>): ForgetOutcome {
  if (state === 'merged') return 'merged_skip';
  if (state === 'identified') return 'identified_skip';
  if (state === 'account_props') return 'account_props_skip';
  if (state === 'failed') return 'lookup_failed';
  return 'no_person';
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Every step of the job, without the logging and the catch around it. */
async function runForget(ctx: JobContext, distinctId: string): Promise<ForgetOutcome> {
  await ctx.sleep(FORGET_INGEST_WAIT_MS);
  let state = await lookupPerson(ctx.config, distinctId);
  if (state === 'none') {
    if (!(await createPersonStub(distinctId))) return 'create_failed';
    state = await waitForPerson(ctx, distinctId);
  }
  if (state !== 'single') return stopOutcome(state);

  // A fresh look right before the delete: a merge may have landed meanwhile.
  const fresh = await lookupPerson(ctx.config, distinctId);
  if (fresh !== 'single') return stopOutcome(fresh);

  // Only here is the id surely the install's own. Our rows go first, so a
  // PostHog failure below cannot leave them behind.
  ctx.storedRows = await deleteStoredRows(ctx.db, distinctId);
  return (await bulkDelete(ctx.config, distinctId)) ? 'deleted_queued' : 'delete_failed';
}

/**
 * Delete what PostHog and this site hold for one anonymous install id, unless
 * that id is part of a merged or identified person. Never throws; logs one
 * outcome kind for each side and returns the PostHog one.
 *
 * @param distinctId - The validated anonymous id (a uuid, any case; lowercased here).
 * @param options - A sleep, a clock and a database to use instead of the real ones (tests only).
 * @returns What the job did on the PostHog side.
 */
export async function forgetTelemetryInstall(
  distinctId: string,
  options: ForgetOptions = {}
): Promise<ForgetOutcome> {
  const id = distinctId.toLowerCase();
  const config = forgetConfig();
  let outcome: ForgetOutcome;
  let storedRows: StoredRowsOutcome = 'kept';
  if (!config) {
    outcome = 'unconfigured';
  } else {
    const now = options.now ?? Date.now;
    const ctx: JobContext = {
      config,
      sleep: options.sleep ?? realSleep,
      now,
      pollDeadline: now() + FORGET_JOB_BUDGET_MS - FORGET_TAIL_RESERVE_MS,
      db: options.db,
      storedRows: 'kept',
    };
    try {
      outcome = await runForget(ctx, id);
    } catch {
      // The error itself is not logged: a fetch error can carry the URL, and
      // the URL carries the id.
      outcome = 'errored';
    }
    storedRows = ctx.storedRows;
  }
  console.info('[telemetry/forget] outcome', { outcome, storedRows });
  return outcome;
}
