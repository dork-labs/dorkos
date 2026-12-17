/**
 * What each decisions setting is for (DOR-5718): the lines the space image's
 * `env-names.json` holds for them. Kept in this folder so nothing outside it
 * imports the decisions code.
 *
 * @module decisions/env-docs
 */
import { z } from 'zod';
import type { EnvDocs } from '@dorkos/shared/env-declaration';
import { DECISIONS_PAID_FLAG, type decisionsEnvSchema } from './settings.js';

/** One line per decisions setting ({@link decisionsEnvSchema}), read apart from the main schema. */
export const decisionsEnvDocs = {
  COMMUNITY_DECISIONS_JEV_KEY: {
    description: 'Key for the Jev decision model. Arms nothing without the paid-calls switch.',
    secret: true,
  },
  COMMUNITY_DECISIONS_JEV_MODEL: {
    description: 'Which Jev model the post checks call.',
    secret: false,
  },
  COMMUNITY_DECISIONS_JEV_BASE_URL: {
    description: 'Address of the service that serves the Jev model.',
    secret: false,
  },
  COMMUNITY_DECISIONS_JEV_PRICE: {
    description: 'Jev price in US dollars per million input tokens, for the cost figures.',
    secret: false,
  },
  COMMUNITY_DECISIONS_OPENAI_KEY: {
    description:
      'Key for an OpenAI-format decision model. Needs its address and model, and the paid-calls switch.',
    secret: true,
  },
  COMMUNITY_DECISIONS_OPENAI_MODEL: {
    description: 'Which OpenAI-format model the post checks call.',
    secret: false,
  },
  COMMUNITY_DECISIONS_OPENAI_BASE_URL: {
    description: 'Address of the service that serves the OpenAI-format model.',
    secret: false,
  },
  COMMUNITY_DECISIONS_OPENAI_PRICE_IN: {
    description:
      'OpenAI-format price in US dollars per million input tokens, for the cost figures.',
    secret: false,
  },
  COMMUNITY_DECISIONS_OPENAI_PRICE_OUT: {
    description:
      'OpenAI-format price in US dollars per million output tokens, for the cost figures.',
    secret: false,
  },
  COMMUNITY_DECISIONS_DAILY_CAP: {
    description:
      'Most decision model calls a day. Past it, a check records unsure and calls nothing more.',
    secret: false,
  },
} as const satisfies EnvDocs<typeof decisionsEnvSchema.shape>;

/**
 * The paid-calls switch, read once at start straight from `process.env`
 * ({@link DECISIONS_PAID_FLAG}). A declaration only: nothing parses with it.
 */
export const decisionsPaidFlagShape = {
  [DECISIONS_PAID_FLAG]: z.literal('1').optional(),
};

/** The line for {@link decisionsPaidFlagShape}. */
export const decisionsPaidFlagDocs = {
  [DECISIONS_PAID_FLAG]: {
    description:
      'Set to 1 to let the post checks call paid decision models. A key alone arms nothing.',
    secret: false,
  },
} as const satisfies EnvDocs<typeof decisionsPaidFlagShape>;
