import { z } from 'zod';

// Next.js makes NEXT_PUBLIC_* vars available server-side and client-side.
// Non-public vars are server-only. Every account/auth var below is optional or
// has a safe default so this schema still parses on the client (where
// server-only secrets are absent) and during `next build` (no secrets present).
/**
 * Every variable the website reads.
 *
 * @internal Exported for testing: the env reference and turbo-env tests read it.
 */
export const webEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),

  // Vercel system env (auto-injected on Vercel deploys; absent locally). Used to
  // self-derive the auth origin on preview deploys, whose URL is not known ahead
  // of time — see resolveBaseURL() in lib/auth.ts. VERCEL_URL is the per-deploy
  // host, VERCEL_BRANCH_URL the stable per-branch alias (both without protocol).
  VERCEL_ENV: z.enum(['production', 'preview', 'development']).optional(),
  // `1` on the platform at runtime. The accounts proxy reads it beside
  // VERCEL_ENV before trusting the platform-set caller address (DOR-2443).
  VERCEL: z.string().optional(),
  VERCEL_URL: z.string().optional(),
  VERCEL_BRANCH_URL: z.string().optional(),

  // The site's public PostHog project key. Set in production since DOR-21; a
  // local checkout or preview without it runs with analytics off.
  // instrumentation-client.ts skips posthog.init() entirely when this is
  // absent, so an unconfigured deploy makes zero PostHog network requests —
  // the literal claim the /privacy and /cookies pages make.
  NEXT_PUBLIC_POSTHOG_KEY: z.string().optional(),
  // The PostHog ingest host, region-specific (`https://us.i.posthog.com` or
  // `https://eu.i.posthog.com`). Drives both the client SDK and the
  // next.config.ts reverse-proxy rewrite, so switching region is one env var.
  // See src/lib/posthog-host.ts for how the UI/asset hosts are derived from it.
  NEXT_PUBLIC_POSTHOG_HOST: z.string().url().default('https://us.i.posthog.com'),
  // Server-only PostHog project (write-only) key used by the owned-ingest route
  // (`/api/telemetry/events`, ADR 260713-143958 Phase 3) to fan curated app
  // usage events out to PostHog's `/batch/` endpoint server-side — so the key
  // lives only in site env and no client surface embeds a vendor SDK. Optional
  // by design: when unset, the ingest route accepts events and drops them (zero
  // errors), matching the "unconfigured deploy makes zero PostHog requests"
  // stance. Project API keys are write-only and public-safe, but keeping this
  // server-side keeps the ingest fan-out a single, swappable control point.
  POSTHOG_PROJECT_KEY: z.string().optional(),
  // Server-only PostHog **personal** API key (`phx_...`), used ONLY to erase a
  // PostHog person on account deletion (ADR 260713-143958 Phase 4 — "account
  // deletion must erase the PostHog person"). Unlike the project key, a personal
  // key grants read/admin access, so it is server-only and never sent to a
  // client. Optional by design: when unset (or POSTHOG_PROJECT_ID is unset), the
  // deletion flow logs a skip line and proceeds — a missing analytics-erasure
  // key must never block a user's right to erasure. Set only in production.
  POSTHOG_PERSONAL_API_KEY: z.string().optional(),
  // The numeric PostHog **project id** (e.g. `12345`) the persons REST API is
  // scoped to (`/api/projects/:id/persons/`). Distinct from the project *key*
  // above (a write-only ingest token); this is the project's numeric id, read
  // from the PostHog project settings URL. Paired with POSTHOG_PERSONAL_API_KEY
  // for account-deletion person erasure; when either is unset, erasure is
  // skipped (logged), never fatal.
  POSTHOG_PROJECT_ID: z.string().optional(),
  // Server-only PostHog **personal** API key (`phx_...`) for "Forget this
  // install" (`POST /api/telemetry/forget`, DOR-5010). Scope it to this one
  // project with `person:read` and `person:write` only, nothing else. The
  // owner holds it. Rotate it yearly, or at once on any leak: issue a new key in
  // PostHog, update the Vercel secret, then revoke the old key. Read only by
  // `lib/telemetry/forget.ts`; never logged and never sent to a client.
  // Optional: when unset (or POSTHOG_PROJECT_ID is unset), the route answers
  // `503 unavailable` for every id and does no work, so nothing is ever
  // reported as forgotten that was not.
  POSTHOG_FORGET_API_KEY: z.string().optional(),

  // Better Auth — the DorkOS account cloud identity core (accounts-and-auth P2).
  // BETTER_AUTH_SECRET signs sessions; set a 32+ char secret in production. When
  // unset, Better Auth falls back to a development secret. In production,
  // assertProductionAuthEnv (lib/auth.ts) fails closed when it is unset or short.
  BETTER_AUTH_SECRET: z.string().optional(),
  // Public origin Better Auth serves from (OAuth callbacks + verification links).
  // Set only in Production (the canonical origin); preview self-derives from
  // VERCEL_BRANCH_URL (see resolveBaseURL). The default matches the site dev port
  // so unset local/Development resolves correctly. In production the resolved
  // origin must not be localhost (assertProductionAuthEnv fails closed).
  BETTER_AUTH_URL: z.string().url().default('http://localhost:6244'),

  // Social sign-in. Empty by default so builds/tests don't require OAuth apps;
  // populate in the deployment to actually enable GitHub/Google sign-in. An
  // empty id leaves the provider registered but unable to sign anyone in.
  GITHUB_CLIENT_ID: z.string().default(''),
  GITHUB_CLIENT_SECRET: z.string().default(''),
  GOOGLE_CLIENT_ID: z.string().default(''),
  GOOGLE_CLIENT_SECRET: z.string().default(''),

  // Hosted managed connectors. These remain raw strings here because the
  // request boundary parses them as one fail-closed configuration and returns
  // a safe unavailable response instead of exposing Zod details or secret
  // values. LIVE_READY stays separate from ENABLED until the P7 smoke passes.
  // Parsed in lib/connectors/managed/config.ts. Each capability is checked on its
  // own: a missing callback origin or toolkit entry turns off account sign-in
  // only; missing event keys, webhook secret or events readiness turn off
  // notifications only. A readiness value of `1` records the operator's rollout
  // decision, not proof the service works (contributing/managed-connections-operations.md).
  // The three switches: `0` or `1`. ENABLED loads the service; LIVE_READY
  // allows real catalog, account and execution calls; EVENTS_LIVE_READY allows
  // real notification setup and delivery.
  DORKOS_MANAGED_CONNECTORS_ENABLED: z.string().optional(),
  DORKOS_MANAGED_CONNECTORS_LIVE_READY: z.string().optional(),
  DORKOS_MANAGED_CONNECTOR_EVENTS_LIVE_READY: z.string().optional(),
  // A server-only Composio project key, never a user's account key.
  DORKOS_MANAGED_COMPOSIO_PROJECT_KEY: z.string().optional(),
  // For local deterministic tests against a stand-in only; omit in production.
  DORKOS_MANAGED_COMPOSIO_API_ORIGIN: z.string().optional(),
  // The canonical https site origin (no path, no credentials); localhost and
  // 127.0.0.1 may use http in development.
  DORKOS_MANAGED_CONNECTOR_CALLBACK_ORIGIN: z.string().optional(),
  // JSON object: toolkit slug -> the server-owned auth configuration id.
  DORKOS_MANAGED_CONNECTOR_AUTH_CONFIGS: z.string().optional(),
  // A random value of at least 16 characters; verifies signed notification intake.
  DORKOS_MANAGED_CONNECTOR_WEBHOOK_SECRET: z.string().optional(),
  // JSON key ring for encrypted notification copies: an active key id and
  // independent 32-byte keys.
  DORKOS_MANAGED_CONNECTOR_EVENT_PAYLOAD_KEYS: z.string().optional(),

  // Resend — transactional email for verification/reset (cloud-only). Sending
  // throws a clear error when RESEND_API_KEY is unset.
  RESEND_API_KEY: z.string().optional(),
  // The sender on account email; Resend must have it verified.
  RESEND_FROM: z.string().default('DorkOS <onboarding@resend.dev>'),
  // Resend Segment the confirmed newsletter subscribers are mirrored into
  // (ADR 260707-025214). Segments replaced Audiences in Resend's 2025 migration
  // (contacts are account-global; broadcasts target a segment). When unset, the
  // double-opt-in flow still works and the local `newsletter_subscriber` row
  // stays authoritative; only the Resend mirror (and therefore broadcasts) is
  // skipped, so leave it unset on preview/local. Set per environment (prod and
  // staging should point at *different* segments so test signups never pollute
  // the real list).
  RESEND_SEGMENT_ID: z.string().optional(),

  // Break-glass admin bootstrap (cloud-account-management, DOR-187). A
  // comma-separated list of DorkOS-account user ids granted full admin
  // regardless of their `role`, so the first admin exists before any admin can
  // promote one. Empty by default; set the founder's user id here at launch.
  // The durable promotion is a one-time `role='admin'` UPDATE (documented in
  // contributing/authentication.md), of which this is the zero-state seed.
  ADMIN_USER_IDS: z
    .string()
    .default('')
    .transform((raw) =>
      raw
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    ),

  // The origin of a separate DorkOS accounts service (DOR-2441). UNSET BY
  // DEFAULT, and unset means this site serves sign-in, the device link, the
  // instance registry and the admin console itself, exactly as before. When set
  // (an https origin, no path), the site sends those pages and their API to that
  // origin instead, and its two scheduled jobs stand down. See
  // `lib/cloud-accounts/forward.ts` for which paths move and why pages are redirected
  // while API calls are proxied.
  DORKOS_CLOUD_ACCOUNTS_ORIGIN: z.string().optional(),
  // Shared with the accounts service, the same value on both (DOR-2443). With
  // it, a proxied account request tells the service the caller's address, so
  // the service can rate limit each caller rather than the site as one. At
  // least 32 characters; shorter counts as unset. Unset, proxied requests are
  // sent exactly as before. Server-only, never logged. See
  // `lib/cloud-accounts/forward.ts`.
  DORKOS_CLOUD_ACCOUNTS_PROXY_SECRET: z.string().optional(),
  // Exactly `1`, beside DORKOS_CLOUD_ACCOUNTS_ORIGIN, also sends managed
  // connections to the accounts service (`lib/cloud-accounts/forward.ts`). Set
  // it only after the service serves them; unset, they stay here, unavailable.
  DORKOS_CLOUD_MANAGED_CONNECTIONS_FORWARD: z.string().optional(),

  // Shared secret gating the scheduled-cleanup cron (DOR-194). Vercel Cron sends
  // it as `Authorization: Bearer <CRON_SECRET>` when this env var is set. Optional
  // by design: when unset, the cron route refuses to run (401) so it can never be
  // triggered unauthenticated. Set a strong random value in the deployment.
  CRON_SECRET: z.string().optional(),

  // Linear feedback intake (feedback-pipeline, decision 260803-205035).
  // Server-only write key `POST /api/feedback` uses to mirror a durable Neon
  // submission into a Linear issue (`lib/feedback/linear.ts`). Unlike the existing
  // read-only, user-supplied-key Linear extension
  // (`apps/server/src/core-extensions/linear-issues`), this key is provisioned
  // once by ops and lives only in site env. Optional by design: when unset,
  // `createFeedbackIssue` no-ops (returns null) and the route degrades to
  // "Neon insert succeeded, Linear best-effort skipped" — the same
  // graceful-degrade posture as every other optional external integration in
  // this pipeline (PostHog, the Resend segment mirror).
  //
  // It MUST carry the `write` scope. `uploadScreenshot` calls the `fileUpload`
  // mutation, which Linear gates on `write`; an `issues:create` key is refused
  // with "Invalid scope: `write` required" even though the docs describe that
  // scope as covering issues "and their attachments" (verified 2026-09-09).
  // The deployed key is scoped to the feedback team alone, so `write` buys
  // access to that team rather than to the whole workspace.
  LINEAR_API_KEY: z.string().optional(),
  // The Linear team the feedback issue is filed under — a team **id** (uuid),
  // not the short key (`DOR`) the read-only extension above uses; the
  // `issueCreate` mutation takes `teamId`. Required alongside LINEAR_API_KEY
  // for a create to actually happen: if the key is set but this is not, the
  // client degrades the same as an unset key rather than throwing out of a
  // best-effort integration.
  LINEAR_TEAM_ID: z.string().optional(),
  // The dedicated "Feedback intake" Linear project the issue is filed into
  // (a project id, created once by hand in Linear — not by this code).
  // Optional: when unset, the issue is still created at the team level, just
  // unassigned to a project.
  LINEAR_FEEDBACK_PROJECT_ID: z.string().optional(),
  // There is deliberately no label-id var here. The kind a reporter picked is
  // stamped as a `reported/*` label whose id is looked up by name at runtime
  // (`lib/feedback/reported-labels.ts`), so the labels can be renamed or
  // re-created in Linear without an env change in three environments.

  // Linear webhook signature secret (feedback-pipeline Part 4, decision
  // 260803-205035). `POST /api/webhooks/linear` verifies every inbound
  // delivery's `Linear-Signature` header — an HMAC-SHA256 hex digest of the raw
  // body, keyed by this secret — before trusting anything in the payload.
  // Provisioned once by ops alongside the webhook subscription itself (not
  // generated by this code). Optional by design: when unset, the webhook route
  // has nothing to verify against and refuses every delivery (401) rather than
  // trusting an unverifiable payload — fail closed, not open.
  LINEAR_WEBHOOK_SECRET: z.string().optional(),
  // The Postgres database for accounts and managed sign-ins. Read where it is
  // first used (src/db/), so a build with no database still loads those modules.
  DATABASE_URL: z.string().optional(),
});

// Client bundles do not get the whole process.env object — Next.js (webpack
// and Turbopack alike) only inlines *literal* `process.env.NEXT_PUBLIC_*`
// member accesses at build time. Passing `process.env` wholesale to zod
// therefore parses `{}` in the browser and every NEXT_PUBLIC_* var reads as
// undefined there. The explicit spreads below are those literal accesses, so
// public vars survive into client code; server-only vars still come from the
// real process.env (server) and stay undefined on the client by design.
export const env = webEnvSchema.parse({
  ...process.env,
  NODE_ENV: process.env.NODE_ENV,
  NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
  NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
});
export type WebEnv = typeof env;
