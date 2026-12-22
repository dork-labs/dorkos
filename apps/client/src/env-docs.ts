/**
 * What each variable the DorkOS web app reads is for (DOR-5715). Typed against
 * {@link clientEnvSchema}, so a new variable without a line here fails the typecheck.
 *
 * @module env-docs
 */
import type { EnvDocs } from '@dorkos/shared/env-declaration';
import type { clientEnvSchema } from './env';

/** One line per web app env variable: what it changes, and whether its value is a secret. */
export const clientEnvDocs = {
  MODE: {
    description: 'Set by Vite: whether the web app was built for development, production or test.',
    secret: false,
  },
  DEV: {
    description: 'Set by Vite: true while the web app runs on the dev server.',
    secret: false,
  },
} as const satisfies EnvDocs<typeof clientEnvSchema.shape>;
