/**
 * `turbo.json` lets through every name the site's env schema declares
 * (DOR-5717), or the name is excused here with the reason. See the server's
 * twin, `apps/server/src/__tests__/turbo-env.test.ts`, for why this matters.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { turboEnvGaps } from '@dorkos/shared/env-declaration';
import { webEnvSchema } from '../env';

const turbo = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'turbo.json'), 'utf8')
);

/**
 * Next loads the site's own `.env` files inside the task, after turbo has filtered the
 * inherited environment, and the hosted site gets the rest from Vercel. So these reach
 * the site without turbo; listing them would only let a shell value override the file.
 */
const SITE_ENV_FILE = "read from the site's own .env files or from Vercel, not through turbo";
/** Set by Vercel on its own builds and functions. */
const VERCEL = 'set by Vercel on its own builds and functions';

/** Site names turbo need not pass through, and why. */
const NOT_THROUGH_TURBO: Record<string, string> = {
  VERCEL,
  VERCEL_ENV: VERCEL,
  VERCEL_URL: VERCEL,
  VERCEL_BRANCH_URL: VERCEL,
  ADMIN_USER_IDS: SITE_ENV_FILE,
  BETTER_AUTH_SECRET: SITE_ENV_FILE,
  BETTER_AUTH_URL: SITE_ENV_FILE,
  CRON_SECRET: SITE_ENV_FILE,
  DATABASE_URL: SITE_ENV_FILE,
  DORKOS_CLOUD_ACCOUNTS_ORIGIN: SITE_ENV_FILE,
  DORKOS_CLOUD_ACCOUNTS_PROXY_SECRET: SITE_ENV_FILE,
  DORKOS_CLOUD_MANAGED_CONNECTIONS_FORWARD: SITE_ENV_FILE,
  DORKOS_MANAGED_CONNECTOR_EVENTS_LIVE_READY: SITE_ENV_FILE,
  DORKOS_MANAGED_CONNECTOR_EVENT_PAYLOAD_KEYS: SITE_ENV_FILE,
  GITHUB_CLIENT_ID: SITE_ENV_FILE,
  GITHUB_CLIENT_SECRET: SITE_ENV_FILE,
  GOOGLE_CLIENT_ID: SITE_ENV_FILE,
  GOOGLE_CLIENT_SECRET: SITE_ENV_FILE,
  LINEAR_API_KEY: SITE_ENV_FILE,
  LINEAR_FEEDBACK_PROJECT_ID: SITE_ENV_FILE,
  LINEAR_TEAM_ID: SITE_ENV_FILE,
  LINEAR_WEBHOOK_SECRET: SITE_ENV_FILE,
  RESEND_API_KEY: SITE_ENV_FILE,
  RESEND_FROM: SITE_ENV_FILE,
  RESEND_SEGMENT_ID: SITE_ENV_FILE,
};

describe('turbo.json and the site env schema', () => {
  const names = Object.keys(webEnvSchema.shape);

  it('lets every declared name through, or excuses it', () => {
    expect(turboEnvGaps(names, turbo, NOT_THROUGH_TURBO)).toEqual([]);
  });

  it('excuses only names that are declared and not already listed', () => {
    const stale = Object.keys(NOT_THROUGH_TURBO).filter(
      (name) => !names.includes(name) || turboEnvGaps([name], turbo, {}).length === 0
    );
    expect(stale, 'remove these from NOT_THROUGH_TURBO').toEqual([]);
  });
});
