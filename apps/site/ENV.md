<!-- Generated from apps/site/src/env.ts and apps/site/src/env-docs.ts. Do not edit by hand: pnpm vitest run apps/site/src/__tests__/env-reference.test.ts -u -->

# Environment variables: the DorkOS website

The environment variables the DorkOS website declares. Required means it will not start without it; Secret means its value must never be shown or logged.

- `ADMIN_USER_IDS`: DorkOS account ids, comma-separated, that get full admin rights whatever their role, so the first admin can exist.
- `BETTER_AUTH_SECRET`: Secret that signs DorkOS account logins. Production refuses to sign anyone in without it. _Secret._
- `BETTER_AUTH_URL`: Public address that account sign-in serves from, used in sign-in and email links. Previews work out their own.
- `CRON_SECRET`: Secret the scheduled cleanup job must present. Unset, the job refuses to run. _Secret._
- `DATABASE_URL`: The Postgres database that holds DorkOS accounts and managed sign-ins. _Secret._
- `DORKOS_CLOUD_ACCOUNTS_ORIGIN`: Address of a separate DorkOS accounts service. When set, account pages and calls go there instead of this site.
- `DORKOS_CLOUD_ACCOUNTS_PROXY_SECRET`: Secret shared with the accounts service, so it can trust the caller address the site passes on for rate limits. _Secret._
- `DORKOS_CLOUD_MANAGED_CONNECTIONS_FORWARD`: Set to 1, beside the accounts service address, to send managed sign-in to that service too.
- `DORKOS_MANAGED_COMPOSIO_API_ORIGIN`: Address of a stand-in Composio service, for local tests only. Leave it unset in production.
- `DORKOS_MANAGED_COMPOSIO_PROJECT_KEY`: Composio project key behind managed sign-in. Server-only, and never a person's own account key. _Secret._
- `DORKOS_MANAGED_CONNECTORS_ENABLED`: Set to 1 to load the managed sign-in service for outside apps. Unset or 0 leaves it off.
- `DORKOS_MANAGED_CONNECTORS_LIVE_READY`: Set to 1 once checks pass, so managed sign-in makes real catalog, account and action calls.
- `DORKOS_MANAGED_CONNECTOR_AUTH_CONFIGS`: JSON naming, for each outside app, the sign-in setup managed sign-in uses for it.
- `DORKOS_MANAGED_CONNECTOR_CALLBACK_ORIGIN`: The site's own public address that managed account sign-in returns to. Unset, account sign-in is off.
- `DORKOS_MANAGED_CONNECTOR_EVENTS_LIVE_READY`: Set to 1 once checks pass, so managed sign-in sets up and delivers real notifications.
- `DORKOS_MANAGED_CONNECTOR_EVENT_PAYLOAD_KEYS`: JSON set of keys that encrypt the copies of managed notifications the site keeps. Unset, notifications are off. _Secret._
- `DORKOS_MANAGED_CONNECTOR_WEBHOOK_SECRET`: Secret that checks incoming managed notifications are genuine. Unset, notifications are off. _Secret._
- `GITHUB_CLIENT_ID`: GitHub app id for signing in with GitHub. Empty, GitHub sign-in does not work.
- `GITHUB_CLIENT_SECRET`: GitHub app secret for signing in with GitHub. _Secret._
- `GOOGLE_CLIENT_ID`: Google app id for signing in with Google. Empty, Google sign-in does not work.
- `GOOGLE_CLIENT_SECRET`: Google app secret for signing in with Google. _Secret._
- `LINEAR_API_KEY`: Linear key, with write access, that files each feedback report as a Linear issue. Unset, reports are only saved. _Secret._
- `LINEAR_FEEDBACK_PROJECT_ID`: Id of the Linear project that feedback issues go into. Unset, they are filed under the team only.
- `LINEAR_TEAM_ID`: Id of the Linear team that feedback issues are filed under. Without it, no issue is filed.
- `LINEAR_WEBHOOK_SECRET`: Secret that checks incoming Linear updates are genuine. Unset, every update is refused. _Secret._
- `NEXT_PUBLIC_POSTHOG_HOST`: Address of the PostHog region the site sends analytics to, through its own forwarding path.
- `NEXT_PUBLIC_POSTHOG_KEY`: The site's PostHog project key for page analytics. Unset, the site loads no analytics and sends PostHog nothing.
- `NODE_ENV`: Whether the site runs in development, production or test mode.
- `POSTHOG_FORGET_API_KEY`: PostHog personal key for "Forget this install": person read and write in one project. Unset, the route answers not available. _Secret._
- `POSTHOG_PERSONAL_API_KEY`: PostHog personal key, used only to erase a person's analytics when they delete their account. _Secret._
- `POSTHOG_PROJECT_ID`: PostHog project number that analytics erasure works in. Unset, erasure is skipped and the deletion still goes ahead.
- `POSTHOG_PROJECT_KEY`: PostHog project key the site uses to pass on app usage events. Unset, those events are accepted and dropped. _Secret._
- `RESEND_API_KEY`: Resend key for account emails such as address checks and password resets. Unset, sending fails with a clear error. _Secret._
- `RESEND_FROM`: Sender shown on account emails. Resend must have this sender verified.
- `RESEND_SEGMENT_ID`: Resend list that confirmed newsletter readers are copied into. Unset, sign-ups still work but are not copied.
- `VERCEL`: Set by Vercel at run time. Checked beside VERCEL_ENV before the site trusts the caller address Vercel adds.
- `VERCEL_BRANCH_URL`: Set by Vercel: the branch's lasting host name, which a preview uses as its sign-in address.
- `VERCEL_ENV`: Set by Vercel: whether this deploy is production, a preview or development.
- `VERCEL_URL`: Set by Vercel: this deploy's own host name, trusted for sign-in on previews.
