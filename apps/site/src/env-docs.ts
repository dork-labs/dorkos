/**
 * What each variable the DorkOS website reads is for (DOR-5715). Typed against
 * {@link webEnvSchema}, so a new variable without a line here fails the typecheck.
 *
 * @module env-docs
 */
import type { EnvDocs } from '@dorkos/shared/env-declaration';
import type { webEnvSchema } from './env';

/** One line per website env variable, in schema order: what it changes, and whether its value is a secret. */
export const webEnvDocs = {
  NODE_ENV: {
    description: 'Whether the site runs in development, production or test mode.',
    secret: false,
  },
  VERCEL_ENV: {
    description: 'Set by Vercel: whether this deploy is production, a preview or development.',
    secret: false,
  },
  VERCEL: {
    description:
      'Set by Vercel at run time. Checked beside VERCEL_ENV before the site trusts the caller address Vercel adds.',
    secret: false,
  },
  VERCEL_URL: {
    description: "Set by Vercel: this deploy's own host name, trusted for sign-in on previews.",
    secret: false,
  },
  VERCEL_BRANCH_URL: {
    description:
      "Set by Vercel: the branch's lasting host name, which a preview uses as its sign-in address.",
    secret: false,
  },
  NEXT_PUBLIC_POSTHOG_KEY: {
    description:
      "The site's PostHog project key for page analytics. Unset, the site loads no analytics and sends PostHog nothing.",
    // Shipped in every browser bundle on purpose, so it cannot be kept secret.
    secret: false,
  },
  NEXT_PUBLIC_POSTHOG_HOST: {
    description:
      'Address of the PostHog region the site sends analytics to, through its own forwarding path.',
    secret: false,
  },
  POSTHOG_PROJECT_KEY: {
    description:
      'PostHog project key the site uses to pass on app usage events. Unset, those events are accepted and dropped.',
    secret: true,
  },
  POSTHOG_PERSONAL_API_KEY: {
    description:
      "PostHog personal key, used only to erase a person's analytics when they delete their account.",
    secret: true,
  },
  POSTHOG_FORGET_API_KEY: {
    description:
      'PostHog personal key for "Forget this install": person read and write in one project. Unset, the route answers not available.',
    secret: true,
  },
  POSTHOG_PROJECT_ID: {
    description:
      'PostHog project number that analytics erasure works in. Unset, erasure is skipped and the deletion still goes ahead.',
    secret: false,
  },
  BETTER_AUTH_SECRET: {
    description:
      'Secret that signs DorkOS account logins. Production refuses to sign anyone in without it.',
    secret: true,
  },
  BETTER_AUTH_URL: {
    description:
      'Public address that account sign-in serves from, used in sign-in and email links. Previews work out their own.',
    secret: false,
  },
  GITHUB_CLIENT_ID: {
    description: 'GitHub app id for signing in with GitHub. Empty, GitHub sign-in does not work.',
    secret: false,
  },
  GITHUB_CLIENT_SECRET: {
    description: 'GitHub app secret for signing in with GitHub.',
    secret: true,
  },
  GOOGLE_CLIENT_ID: {
    description: 'Google app id for signing in with Google. Empty, Google sign-in does not work.',
    secret: false,
  },
  GOOGLE_CLIENT_SECRET: {
    description: 'Google app secret for signing in with Google.',
    secret: true,
  },
  DORKOS_MANAGED_CONNECTORS_ENABLED: {
    description:
      'Set to 1 to load the managed sign-in service for outside apps. Unset or 0 leaves it off.',
    secret: false,
  },
  DORKOS_MANAGED_CONNECTORS_LIVE_READY: {
    description:
      'Set to 1 once checks pass, so managed sign-in makes real catalog, account and action calls.',
    secret: false,
  },
  DORKOS_MANAGED_CONNECTOR_EVENTS_LIVE_READY: {
    description:
      'Set to 1 once checks pass, so managed sign-in sets up and delivers real notifications.',
    secret: false,
  },
  DORKOS_MANAGED_COMPOSIO_PROJECT_KEY: {
    description:
      "Composio project key behind managed sign-in. Server-only, and never a person's own account key.",
    secret: true,
  },
  DORKOS_MANAGED_COMPOSIO_API_ORIGIN: {
    description:
      'Address of a stand-in Composio service, for local tests only. Leave it unset in production.',
    secret: false,
  },
  DORKOS_MANAGED_CONNECTOR_CALLBACK_ORIGIN: {
    description:
      "The site's own public address that managed account sign-in returns to. Unset, account sign-in is off.",
    secret: false,
  },
  DORKOS_MANAGED_CONNECTOR_AUTH_CONFIGS: {
    description:
      'JSON naming, for each outside app, the sign-in setup managed sign-in uses for it.',
    secret: false,
  },
  DORKOS_MANAGED_CONNECTOR_WEBHOOK_SECRET: {
    description:
      'Secret that checks incoming managed notifications are genuine. Unset, notifications are off.',
    secret: true,
  },
  DORKOS_MANAGED_CONNECTOR_EVENT_PAYLOAD_KEYS: {
    description:
      'JSON set of keys that encrypt the copies of managed notifications the site keeps. Unset, notifications are off.',
    secret: true,
  },
  RESEND_API_KEY: {
    description:
      'Resend key for account emails such as address checks and password resets. Unset, sending fails with a clear error.',
    secret: true,
  },
  RESEND_FROM: {
    description: 'Sender shown on account emails. Resend must have this sender verified.',
    secret: false,
  },
  RESEND_SEGMENT_ID: {
    description:
      'Resend list that confirmed newsletter readers are copied into. Unset, sign-ups still work but are not copied.',
    secret: false,
  },
  ADMIN_USER_IDS: {
    description:
      'DorkOS account ids, comma-separated, that get full admin rights whatever their role, so the first admin can exist.',
    secret: false,
  },
  DORKOS_CLOUD_ACCOUNTS_ORIGIN: {
    description:
      'Address of a separate DorkOS accounts service. When set, account pages and calls go there instead of this site.',
    secret: false,
  },
  DORKOS_CLOUD_ACCOUNTS_PROXY_SECRET: {
    description:
      'Secret shared with the accounts service, so it can trust the caller address the site passes on for rate limits.',
    secret: true,
  },
  DORKOS_CLOUD_MANAGED_CONNECTIONS_FORWARD: {
    description:
      'Set to 1, beside the accounts service address, to send managed sign-in to that service too.',
    secret: false,
  },
  CRON_SECRET: {
    description: 'Secret the scheduled cleanup job must present. Unset, the job refuses to run.',
    secret: true,
  },
  LINEAR_API_KEY: {
    description:
      'Linear key, with write access, that files each feedback report as a Linear issue. Unset, reports are only saved.',
    secret: true,
  },
  LINEAR_TEAM_ID: {
    description:
      'Id of the Linear team that feedback issues are filed under. Without it, no issue is filed.',
    secret: false,
  },
  LINEAR_FEEDBACK_PROJECT_ID: {
    description:
      'Id of the Linear project that feedback issues go into. Unset, they are filed under the team only.',
    secret: false,
  },
  LINEAR_WEBHOOK_SECRET: {
    description:
      'Secret that checks incoming Linear updates are genuine. Unset, every update is refused.',
    secret: true,
  },
  DATABASE_URL: {
    description: 'The Postgres database that holds DorkOS accounts and managed sign-ins.',
    secret: true,
  },
} as const satisfies EnvDocs<typeof webEnvSchema.shape>;
