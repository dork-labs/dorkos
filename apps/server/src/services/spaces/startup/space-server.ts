import { serve } from '@hono/node-server';
import { Pool } from 'pg';
import { createCommunityApp } from '../app.js';
import type { CommunityConfig } from '../config.js';
import { createLiveHub } from '../live/app-hub.js';
import type { LiveHub } from '../live/hub.js';
import { oidcCallbackUrl } from '../oidc.js';
import { migrate } from '../migrate.js';
import { createStop } from '../shutdown.js';
import { reservedBoundShortNames, shortNameHoldKey } from '../host/short-names.js';
import { registerPages } from '../pages/register.js';
import { createBlobStore } from '../storage/index.js';
import { sweepExpiredAttachments } from '../routes/community/attachments.js';
import { sweepExpiredExports } from '../exports/sweep.js';
import { startExportWorker } from '../exports/worker.js';
import { sweepExpiredAdmissions } from '../admission/sweep.js';
import { sweepPendingBlobDeletions } from '../storage/pending-deletions.js';
import {
  findOverdueCommunityDeletions,
  sweepCommunityDeletions,
  sweepCommunityDeletionTombstones,
} from '../deletion-worker.js';
import { ERASURE_POLL_MS, pruneErasureRequests, sweepErasures } from '../erasure/worker.js';
import { pruneErasureJournal } from '../erasure/journal.js';
import { sweepExpiredPairings } from '../routes/community/pairings.js';
import { IMPORT_POLL_MS, pruneImports, sweepImports } from '../imports/worker.js';
import { banEmailKey } from '../moderation/bans.js';
import { IMPORT_UPLOAD_LEASE_MS } from '../imports/store.js';
import { sweepImportTempDirs } from '../imports/upload.js';
import { configureServerTimeouts, POOL_WAIT_MS } from '../http.js';
import { directoriesOverlap } from '../storage/config-checks.js';
import { createEvidenceSink, tidyEvidenceSink } from '../takedown/evidence/sink.js';
import { sweepTakedownEvidence } from '../takedown/worker.js';
import { startMailDelivery, type NoticeComposers } from '../mail/worker.js';
import { ownerReplacementComposers } from '../owner-replacement/notices.js';
import { signInLinkComposers } from '../sign-in/linked.js';
import { prunePendingSignInLinks } from '../sign-in/link-gate.js';
import { startOwnerReplacementTimeline } from '../owner-replacement/worker.js';
import { pruneNoticeOutbox } from '../mail/outbox.js';
import { emailLinkComposers } from '../email-links/composers.js';
import { resolveEmailLinkRequests } from '../email-links/resolver.js';
import { pruneEmailLinks } from '../email-links/tokens.js';
import { startDecisionWorker } from '../decisions/worker.js';
import { decisionSettings } from '../decisions/settings.js';

/** What {@link createSpaceServer} needs. Nothing here is read from the environment for it. */
export interface SpaceServerSettings {
  /** The parsed `COMMUNITY_*` settings (`parseConfig`). */
  config: CommunityConfig;
  /** The environment the post checks read their model keys and caps from. */
  env: Readonly<Record<string, string | undefined>>;
  /** The folder of SQL migrations to apply before anything else starts. */
  migrationsDir: string;
  /** The built web pages: `index.html` and `assets/`. */
  webDir: string;
  /**
   * Whether the paid post checks may call a model. Only the entry sets it, from
   * `PAID_DECISIONS_ARMED`, which reads `COMMUNITY_DECISIONS_PAID` once at module scope: this
   * module never reads the flag, so nothing that imports it can arm a paid call.
   */
  paidDecisionsArmed: boolean;
}

/** A space server built by {@link createSpaceServer}. */
export interface SpaceServer {
  /**
   * Migrate the database, then start the HTTP listener and every background worker. Rejects
   * with {@link LiveUpdatesUnavailableError}, after saying why, when live updates cannot start.
   */
  start(): Promise<void>;
  /**
   * Stop the listener, the request pool, live updates and every repeating worker. Safe to call
   * more than once, and before `start`; a `start` after it rejects. The post checks' own small
   * pool is left to close itself once idle, as it always has.
   */
  stop(): Promise<void>;
}

/** Live updates could not start; the reason is already logged, so the entry exits quietly. */
export class LiveUpdatesUnavailableError extends Error {
  constructor() {
    super('Community live updates could not start');
    this.name = 'LiveUpdatesUnavailableError';
  }
}

/**
 * Build the space server: the HTTP app, its database pools and every background worker, wired
 * the way the image's entry (`main.ts`) runs them. Nothing starts until `start`.
 */
export function createSpaceServer({
  config,
  env,
  migrationsDir,
  webDir,
  paidDecisionsArmed,
}: SpaceServerSettings): SpaceServer {
  // The settings check this against the default web folder; a caller may serve another one.
  if (
    config.evidence?.kind === 'filesystem' &&
    directoriesOverlap(config.evidence.directory, webDir)
  )
    throw new Error(
      'COMMUNITY_EVIDENCE_PATH must not be, contain, or sit inside the web app folder'
    );
  let stopRunning: (() => Promise<void>) | undefined;
  let starting: Promise<void> | undefined;
  let stopped = false;
  // What a start that fails partway has opened, so it closes again before the failure is reported.
  const opened: { pool?: Pool; live?: LiveHub } = {};
  return {
    start() {
      if (stopped) return Promise.reject(new Error('This space server was stopped.'));
      starting ??= start().catch(async (error: unknown) => {
        await opened.live?.stop().catch(() => undefined);
        await opened.pool?.end().catch(() => undefined);
        throw error;
      });
      return starting;
    },
    async stop() {
      stopped = true;
      await starting?.catch(() => undefined);
      await stopRunning?.();
    },
  };

  async function start(): Promise<void> {
    if (config.testRuntime)
      console.warn(
        "WARNING: COMMUNITY_TEST_RUNTIME is on. Anyone who can reach this server can call /api/test/ without signing in, pause or refuse agents' posts, and create members with working credentials. Never run a real host this way."
      );
    await migrate(config.databaseUrl, { migrationsDir });
    // Each running export holds one connection for its collection read (one REPEATABLE READ
    // snapshot) and briefly a second to commit a segment, so the pool grows with export concurrency
    // and requests keep COMMUNITY_DATABASE_POOL_SIZE connections of their own. A request that
    // cannot get one within POOL_WAIT_MS is answered 503 rather than queued forever.
    const pool = new Pool({
      connectionString: config.databaseUrl,
      max: config.database.poolSize + 2 * config.exports.concurrency,
      connectionTimeoutMillis: POOL_WAIT_MS,
    });
    opened.pool = pool;
    // A database restart or failover drops idle connections. The pool has already discarded the
    // broken one and opens a fresh one for the next query, so log it rather than crash the server.
    pool.on('error', (error: Error & { code?: string }) => {
      console.error('Community database connection lost', error.code ?? error.name);
    });
    const blobStore = createBlobStore(config);
    const evidenceSink = createEvidenceSink(config.evidence);
    await tidyEvidenceSink(evidenceSink);
    // The mail worker's composers, by notice kind. The same set goes to the app, which refuses to
    // start anything whose notice the worker could not compose. With mail set up, that is how a host
    // may ask to replace an owner who has left: the owner is told by email, in the community, and on
    // their DorkOS connection, and can keep ownership from any of them. Without mail every request is
    // refused, because the owner could not be told.
    const noticeComposers: NoticeComposers = {
      ...ownerReplacementComposers(config),
      ...signInLinkComposers(config),
      // Mailed reset, sign-in and confirmation links: on exactly when mail is.
      ...emailLinkComposers(config),
    };
    // Live streams wake on Postgres notices received on one direct connection. Prove at boot that a
    // notice really arrives: behind a transaction-mode pooler LISTEN succeeds and nothing comes.
    const live = createLiveHub(config);
    opened.live = live;
    try {
      await live.start(pool);
    } catch (error) {
      console.error(
        'Community live updates could not start. COMMUNITY_LISTEN_DATABASE_URL (or COMMUNITY_DATABASE_URL) must be a direct Postgres connection, not a transaction pooler.',
        error instanceof Error ? error.message : 'unknown'
      );
      throw new LiveUpdatesUnavailableError();
    }
    const app = createCommunityApp({
      config,
      pool,
      blobStore,
      noticeComposers,
      live,
    });
    registerPages(app, { distDir: webDir });
    // A name a community already holds may have become reserved since, by an upgrade or the host's
    // own list; that address no longer opens the space, so say so where the server admin will see it.
    for (const bound of await reservedBoundShortNames(pool, config.reservedShortNames)) {
      console.warn(
        `Space ${bound.communityId} has the web address /${bound.shortName}, which is now reserved and no longer opens it. Give the space another address on the Server administration page.`
      );
    }
    const shortNameHolds = {
      key: shortNameHoldKey(config.authSecret),
      cooloffDays: config.limits.shortNameCooloffDays,
    };
    const server = serve({ fetch: app.fetch, port: config.port });
    if (config.oidc)
      // Discovery waits for the first sign-in, so this line is the only startup trace of the issuer.
      console.info(
        `Community single sign-on: register ${oidcCallbackUrl(config.publicUrl)} as the redirect URI`
      );
    configureServerTimeouts(server);
    // A crash while an export was arriving or being restored leaves its temporary folder behind.
    void sweepImportTempDirs(IMPORT_UPLOAD_LEASE_MS * 2).catch(() => undefined);
    let sweepingPendingBlobs = false;
    const cleanup = setInterval(() => {
      void sweepExpiredAttachments(pool, blobStore).catch((error: unknown) => {
        console.error(
          'Community attachment cleanup unavailable',
          error instanceof Error ? error.name : 'unknown'
        );
      });
      void sweepExpiredExports(pool, blobStore).catch((error: unknown) => {
        console.error(
          'Community export cleanup unavailable',
          error instanceof Error ? error.name : 'unknown'
        );
      });
      void sweepExpiredAdmissions(pool).catch((error: unknown) => {
        console.error(
          'Community admission cleanup unavailable',
          error instanceof Error ? error.name : 'unknown'
        );
      });
      // One pending-deletion sweep at a time on this replica: a slow one (a batch of slow storage
      // deletes) is never joined by the next tick's, which would pick the same files.
      if (!sweepingPendingBlobs) {
        sweepingPendingBlobs = true;
        void sweepPendingBlobDeletions(pool, blobStore)
          .catch((error: unknown) => {
            console.error(
              'Community pending blob cleanup unavailable',
              error instanceof Error ? error.name : 'unknown'
            );
          })
          .finally(() => {
            sweepingPendingBlobs = false;
          });
      }
      void sweepCommunityDeletions(pool, blobStore, undefined, { shortNameHolds }).catch(
        (error: unknown) => {
          console.error(
            'Community deletion unavailable',
            error instanceof Error ? error.name : 'unknown'
          );
        }
      );
      void sweepCommunityDeletionTombstones(pool).catch((error: unknown) => {
        console.error(
          'Community deletion receipt cleanup unavailable',
          error instanceof Error ? error.name : 'unknown'
        );
      });
      void sweepExpiredPairings(pool).catch((error: unknown) => {
        console.error(
          'Community pairing cleanup unavailable',
          error instanceof Error ? error.name : 'unknown'
        );
      });
      void pruneImports(pool).catch((error: unknown) => {
        console.error(
          'Community import record cleanup unavailable',
          error instanceof Error ? error.name : 'unknown'
        );
      });
      void pruneErasureJournal(pool, config.erasureJournalRetentionDays).catch((error: unknown) => {
        console.error(
          'Community erasure journal cleanup unavailable',
          error instanceof Error ? error.name : 'unknown'
        );
      });
      void pruneErasureRequests(pool).catch((error: unknown) => {
        console.error(
          'Community erasure record cleanup unavailable',
          error instanceof Error ? error.name : 'unknown'
        );
      });
      void prunePendingSignInLinks(pool).catch((error: unknown) => {
        console.error(
          'Community sign-in link cleanup unavailable',
          error instanceof Error ? error.name : 'unknown'
        );
      });
      // Runs with mail on or off, so a typed address never outlives an hour either way.
      void pruneEmailLinks(pool).catch((error: unknown) => {
        console.error(
          'Community email link cleanup unavailable',
          error instanceof Error ? error.name : 'unknown'
        );
      });
      void pruneNoticeOutbox(pool).catch((error: unknown) => {
        console.error(
          'Community notice cleanup unavailable',
          error instanceof Error ? error.name : 'unknown'
        );
      });
    }, 60_000);
    cleanup.unref();
    // Nothing else tells a person a space is stuck being deleted, so say it at start and hourly.
    function reportOverdueDeletions(): void {
      void findOverdueCommunityDeletions(pool)
        .then((overdue) => {
          for (const job of overdue)
            console.warn(
              `Space ${job.communityId} is ${job.overdueHours} hours past its deletion date and is still not deleted (state ${job.state}, last error ${job.lastErrorClass ?? 'none'}).`
            );
        })
        .catch((error: unknown) => {
          console.error(
            'Community deletion check unavailable',
            error instanceof Error ? error.name : 'unknown'
          );
        });
    }
    reportOverdueDeletions();
    const overdueDeletions = setInterval(reportOverdueDeletions, 60 * 60_000);
    overdueDeletions.unref();
    let erasing = false;
    const erasures = setInterval(() => {
      if (erasing) return;
      erasing = true;
      void (async () => {
        // Drain what is due, a bounded number per tick so one tick never runs unbounded.
        for (let claimed = 0; claimed < 10; claimed++) {
          const result = await sweepErasures(pool, { journalPath: config.erasureJournal });
          if (!result.claimed) break;
        }
      })()
        .catch((error: unknown) => {
          console.error(
            'Community erasure unavailable',
            error instanceof Error ? error.name : 'unknown'
          );
        })
        .finally(() => {
          erasing = false;
        });
    }, ERASURE_POLL_MS);
    erasures.unref();
    // A job a stopped replica leaves behind is picked up by any replica once its lease expires.
    const exports = startExportWorker({
      pool,
      blobStore,
      settings: config.exports,
      concurrency: config.exports.concurrency,
    });
    let importing = false;
    // Imports are held to this host's content limits, and key a carried-over ban with its secret.
    const importLimits = {
      ...config.limits,
      banEmailKey: (email: string) => banEmailKey(email, config.authSecret),
    };
    const imports = setInterval(() => {
      if (importing) return;
      importing = true;
      void (async () => {
        // One import at a time on this replica, a bounded number per tick.
        for (let claimed = 0; claimed < 10; claimed++) {
          const result = await sweepImports(pool, blobStore, importLimits);
          if (!result.claimed) break;
        }
      })()
        .catch((error: unknown) => {
          console.error(
            'Community import unavailable',
            error instanceof Error ? error.name : 'unknown'
          );
        })
        .finally(() => {
          importing = false;
        });
    }, IMPORT_POLL_MS);
    imports.unref();
    let copyingEvidence = false;
    const takedownEvidence = setInterval(() => {
      if (copyingEvidence) return;
      copyingEvidence = true;
      void sweepTakedownEvidence(pool, blobStore, evidenceSink, {
        alertHours: config.limits.takedownEvidenceAlertHours,
      })
        .catch((error: unknown) => {
          console.error(
            'Community takedown evidence unavailable',
            error instanceof Error ? error.name : 'unknown'
          );
        })
        .finally(() => {
          copyingEvidence = false;
        });
    }, 15_000);
    takedownEvidence.unref();
    // Off unless the host configured SMTP. Each feature that queues mail adds its composers to
    // `noticeComposers` above.
    // Before each tick the resolver turns mailed-link requests into queued notices.
    const mail = startMailDelivery({
      config,
      pool,
      composers: noticeComposers,
      beforeEachTick: () => resolveEmailLinkRequests(pool, config),
    });
    // Moves owner replacements through their notice, wait, reminder, claim window, and expiry.
    const ownerReplacements = startOwnerReplacementTimeline({ pool, config });
    // Watch-only spam and rule checks on new posts, after they commit. Paid models run only with
    // COMMUNITY_DECISIONS_PAID=1 beside their key (decisions/settings.ts); the rules are free.
    const decisions = decisionSettings(env, {
      paidArmed: paidDecisionsArmed,
      fetch: (url, init) => fetch(url, init),
    });
    if (decisions.unarmedKeys.length > 0)
      console.warn(
        `${decisions.unarmedKeys.join(' and ')} set, but COMMUNITY_DECISIONS_PAID is not 1: post checks use the free built-in rules only.`
      );
    // A pool of its own: the checks never take a connection a request is waiting for. Its idle
    // connections never keep the process alive on the way down.
    const checksPool = new Pool({
      connectionString: config.databaseUrl,
      max: 2,
      allowExitOnIdle: true,
    });
    checksPool.on('error', (error: Error & { code?: string }) => {
      console.error('Community post checks lost a database connection', error.code ?? error.name);
    });
    const postChecks = startDecisionWorker({
      pool: checksPool,
      authSecret: config.authSecret,
      models: decisions.models,
      dailyCallCap: decisions.dailyCallCap,
      onCapReached: (check) =>
        console.warn(
          `Community post checks: the daily call cap for ${check} is reached until midnight UTC.`
        ),
    });

    stopRunning = createStop({
      server,
      pool,
      live,
      timers: [
        cleanup,
        overdueDeletions,
        erasures,
        exports,
        imports,
        takedownEvidence,
        ownerReplacements,
        postChecks,
        ...(mail ? [mail] : []),
      ],
    });
  }
}
