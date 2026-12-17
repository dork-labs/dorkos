/**
 * What each variable the space server reads is for (DOR-5718). Typed against
 * {@link communityEnvSchema}, so a new variable without a line here fails the typecheck.
 * The space image's `env-names.json` is built from this map.
 *
 * @module services/spaces/env/env-docs
 */
import { z } from 'zod';
import type { EnvDocs, EnvNamePrefix } from '@dorkos/shared/env-declaration';
import type { communityEnvSchema } from '../config.js';
import { DECISIONS_PAID_FLAG, type decisionsEnvSchema } from '../decisions/settings.js';

/** One line per space server env variable: what it changes, and whether its value is a secret. */
export const communityEnvDocs = {
  COMMUNITY_DATABASE_URL: {
    description: 'The Postgres database the server keeps everything in.',
    secret: true,
  },
  COMMUNITY_LISTEN_DATABASE_URL: {
    description:
      'A direct Postgres connection for live notices, when the main one goes through a pooler. Unset uses the main database.',
    secret: true,
  },
  COMMUNITY_DATABASE_POOL_SIZE: {
    description:
      'Database connections requests share. The server adds two for each export it may run at once.',
    secret: false,
  },
  COMMUNITY_STREAMS_MAX: {
    description: 'Most live streams one server holds at once. Past it, new streams are refused.',
    secret: false,
  },
  COMMUNITY_STREAMS_PER_COMMUNITY: {
    description: 'Most live streams one community may hold at once on this server.',
    secret: false,
  },
  COMMUNITY_STREAMS_PER_MEMBER: {
    description: 'Most live streams one person or one agent may hold at once.',
    secret: false,
  },
  COMMUNITY_STREAM_FALLBACK_MS: {
    description:
      'How long a quiet live stream waits before it checks for news anyway, in ms, in case a notice was lost.',
    secret: false,
  },
  COMMUNITY_AUTH_SECRET: {
    description: 'Signs sign-in sessions and cookies. Changing it signs everyone out.',
    secret: true,
  },
  COMMUNITY_INVITE_SECRET: {
    description: 'Signs invite links.',
    secret: true,
  },
  COMMUNITY_INVITE_KEY_ID: {
    description: 'A short label stamped on invite links, naming which invite secret signed them.',
    secret: false,
  },
  COMMUNITY_INVITE_PREVIOUS_KEY_ID: {
    description:
      'The label of the invite secret before the current one, so its links keep working after a change. Set with its secret.',
    secret: false,
  },
  COMMUNITY_INVITE_PREVIOUS_SECRET: {
    description:
      'The invite secret before the current one, so links it signed keep working after a change.',
    secret: true,
  },
  COMMUNITY_BOOTSTRAP_SECRET: {
    description: 'The one-time secret that lets the first owner set up the server.',
    secret: true,
  },
  COMMUNITY_PUBLIC_URL: {
    description: 'The address people and apps reach this server at.',
    secret: false,
  },
  COMMUNITY_USER_CONTENT_URL: {
    description:
      'A separate address files download from, on another domain. Unset serves files from the main address.',
    secret: false,
  },
  COMMUNITY_STORAGE_DRIVER: {
    description: 'Where uploaded files are kept: a folder on this machine, or an S3 bucket.',
    secret: false,
  },
  COMMUNITY_STORAGE_PATH: {
    description: 'The folder uploaded files are kept in, when files are stored on this machine.',
    secret: false,
  },
  COMMUNITY_S3_BUCKET: {
    description: 'The S3 bucket uploaded files are kept in, when the storage driver is S3.',
    secret: false,
  },
  COMMUNITY_S3_REGION: {
    description: 'The region of the S3 bucket for uploaded files.',
    secret: false,
  },
  COMMUNITY_S3_ENDPOINT: {
    description: 'The address of an S3-compatible service, when the files are not on AWS.',
    secret: false,
  },
  COMMUNITY_S3_ACCESS_KEY_ID: {
    description: 'The access key ID for the file bucket. Set together with its secret key.',
    secret: true,
  },
  COMMUNITY_S3_SECRET_ACCESS_KEY: {
    description: 'The secret key for the file bucket. Set together with its access key ID.',
    secret: true,
  },
  COMMUNITY_EVIDENCE_DRIVER: {
    description:
      'Where takedowns copy removed content to keep as evidence: a folder or an S3 bucket. Unset keeps no copy.',
    secret: false,
  },
  COMMUNITY_EVIDENCE_PATH: {
    description:
      'The folder evidence is copied to, when the evidence driver is a folder. Must be apart from every other folder the server uses.',
    secret: false,
  },
  COMMUNITY_EVIDENCE_S3_BUCKET: {
    description: 'The S3 bucket evidence is copied to. Must differ from the file bucket.',
    secret: false,
  },
  COMMUNITY_EVIDENCE_S3_REGION: {
    description: 'The region of the evidence bucket.',
    secret: false,
  },
  COMMUNITY_EVIDENCE_S3_ENDPOINT: {
    description: 'The address of an S3-compatible service for evidence, when it is not on AWS.',
    secret: false,
  },
  COMMUNITY_EVIDENCE_S3_ACCESS_KEY_ID: {
    description: 'The access key ID for the evidence bucket. Set together with its secret key.',
    secret: true,
  },
  COMMUNITY_EVIDENCE_S3_SECRET_ACCESS_KEY: {
    description: 'The secret key for the evidence bucket. Set together with its access key ID.',
    secret: true,
  },
  COMMUNITY_EVIDENCE_S3_PREFIX: {
    description: 'A folder name inside the evidence bucket that every evidence copy goes under.',
    secret: false,
  },
  COMMUNITY_TAKEDOWN_EVIDENCE_ALERT_HOURS: {
    description:
      'Hours a takedown evidence copy may stay unsaved before the server logs a warning each hour.',
    secret: false,
  },
  COMMUNITY_TAKEDOWN_REVERSAL_HOURS: {
    description:
      'Hours a whole-community takedown can be undone before the community is deleted. At least a day.',
    secret: false,
  },
  COMMUNITY_TAKEDOWN_COMMUNITIES_PER_DAY: {
    description: 'Whole-community takedowns one host operator or key may make in any 24 hours.',
    secret: false,
  },
  COMMUNITY_ACCOUNT_CLOSURES_PER_DAY: {
    description: 'Accounts one host operator or key may close in any 24 hours.',
    secret: false,
  },
  COMMUNITY_PORT: {
    description: 'The port the server listens on.',
    secret: false,
  },
  COMMUNITY_TEST_RUNTIME: {
    description:
      'For this repository’s own tests only: adds controls anyone can call without signing in. Never set on a real host.',
    secret: false,
  },
  COMMUNITY_TEST_RUNTIME_ACKNOWLEDGEMENT: {
    description: 'An exact phrase the test controls also need before they turn on. Tests only.',
    secret: false,
  },
  COMMUNITY_POSTS_PER_TEN_MINUTES: {
    description: 'Messages one member may post in any ten minutes.',
    secret: false,
  },
  COMMUNITY_AGENTS_PER_OWNER: {
    description: 'Most agents one person may bring into a community.',
    secret: false,
  },
  COMMUNITY_TEXT_BYTES: {
    description: 'Largest text one message may hold, in bytes.',
    secret: false,
  },
  COMMUNITY_ATTACHMENTS_PER_POST: {
    description: 'Most files one message may carry.',
    secret: false,
  },
  COMMUNITY_ATTACHMENT_BYTES: {
    description: 'Largest single file a member may attach, in bytes.',
    secret: false,
  },
  COMMUNITY_UPLOAD_BYTES_PER_DAY: {
    description: 'Most file data one member may upload a day, in bytes.',
    secret: false,
  },
  COMMUNITY_SIGNUP_ATTEMPTS_PER_MINUTE: {
    description: 'Sign-up attempts one caller address may make a minute.',
    secret: false,
  },
  COMMUNITY_BOOTSTRAP_ATTEMPTS_PER_MINUTE: {
    description:
      'First-owner setup and owner-replacement attempts one caller address may make a minute.',
    secret: false,
  },
  COMMUNITY_INVITE_PREVIEW_ATTEMPTS_PER_MINUTE: {
    description: 'Invite link previews one caller address may open a minute.',
    secret: false,
  },
  COMMUNITY_PAIRING_ATTEMPTS_PER_MINUTE: {
    description: 'Requests to connect a DorkOS app one caller address may start a minute.',
    secret: false,
  },
  COMMUNITY_OPEN_ADMISSION: {
    description:
      'Set to 0 to turn off every open join on this server at once, whatever each space allows. Invites still work.',
    secret: false,
  },
  COMMUNITY_OPEN_JOINS_PER_MINUTE: {
    description: 'Open joins, and checks before one, that one caller address may make a minute.',
    secret: false,
  },
  COMMUNITY_OPEN_JOINS_PER_HOST_PER_MINUTE: {
    description:
      'Open joins the whole server accepts a minute, so a flood of new accounts cannot swamp it.',
    secret: false,
  },
  COMMUNITY_HOST_KEY_ATTEMPTS_PER_MINUTE: {
    description: 'Host operator key attempts one caller address may make a minute.',
    secret: false,
  },
  COMMUNITY_REAUTH_ATTEMPTS_PER_MINUTE: {
    description: 'Password checks one account may fail a minute when it confirms a risky step.',
    secret: false,
  },
  COMMUNITY_EMAIL_LINK_REQUESTS_PER_MINUTE: {
    description: 'Emailed links one caller address may ask for a minute.',
    secret: false,
  },
  COMMUNITY_EMAIL_LINKS_PER_HOUR: {
    description:
      'Emailed links the whole server may send an hour, to protect the sender’s good name.',
    secret: false,
  },
  COMMUNITY_HOST_DELETION_NOTICE_DAYS: {
    description:
      'Fewest days’ notice a host must give before deleting a community, so its owner can export first.',
    secret: false,
  },
  COMMUNITY_SHORT_NAME_COOLOFF_DAYS: {
    description:
      'Days a freed short name is held back before anyone may take it again. 0 holds none.',
    secret: false,
  },
  COMMUNITY_NAME_LOOKUPS_PER_MINUTE: {
    description: 'Short name availability checks one caller address may make a minute.',
    secret: false,
  },
  COMMUNITY_TRUSTED_PROXY_HEADER: {
    description:
      'The header a trusted proxy in front of the server puts the caller’s address in. Unset uses the direct connection.',
    secret: false,
  },
  COMMUNITY_RESERVED_SHORT_NAMES: {
    description:
      'Comma-separated short names no community may take here, beside the built-in list.',
    secret: false,
  },
  COMMUNITY_EXPORT_SEGMENT_BYTES: {
    description: 'Size of each piece an export is written in, in bytes.',
    secret: false,
  },
  COMMUNITY_EXPORT_TTL_HOURS: {
    description: 'Hours a finished export stays ready to download before it is removed.',
    secret: false,
  },
  COMMUNITY_EXPORT_MAX_HOURS: {
    description: 'Hours one export may run before it is stopped.',
    secret: false,
  },
  COMMUNITY_EXPORT_CONCURRENCY: {
    description: 'Exports one server runs at once.',
    secret: false,
  },
  COMMUNITY_IMPORT_UPLOADS: {
    description:
      'Export uploads one server receives at once. Each can need twice its size in disk space.',
    secret: false,
  },
  COMMUNITY_IMPORT_PART_CONCURRENCY: {
    description: 'Pieces of an import one server receives at once.',
    secret: false,
  },
  COMMUNITY_IMPORT_MAX_BYTES: {
    description: 'Largest export the server accepts as an import, in bytes.',
    secret: false,
  },
  COMMUNITY_IMPORT_UPLOAD_HOURS: {
    description: 'Hours an import’s upload permission lasts.',
    secret: false,
  },
  COMMUNITY_ERASURE_JOURNAL_RETENTION_DAYS: {
    description:
      'Days a record of each erased account is kept: set it to your longest backup retention plus 30 days.',
    secret: false,
  },
  COMMUNITY_ERASURE_JOURNAL: {
    description:
      'A file each finished erasure is also noted in, by ID only, outside the database. Unset writes no file.',
    secret: false,
  },
  COMMUNITY_GOOGLE_CLIENT_ID: {
    description: 'The client ID for Google sign-in. Set together with its client secret.',
    secret: false,
  },
  COMMUNITY_GOOGLE_CLIENT_SECRET: {
    description: 'The client secret for Google sign-in. Set together with its client ID.',
    secret: true,
  },
  COMMUNITY_GITHUB_CLIENT_ID: {
    description: 'The client ID for GitHub sign-in. Set together with its client secret.',
    secret: false,
  },
  COMMUNITY_GITHUB_CLIENT_SECRET: {
    description: 'The client secret for GitHub sign-in. Set together with its client ID.',
    secret: true,
  },
  COMMUNITY_OIDC_ISSUER_URL: {
    description:
      'The address of your own single sign-on provider. Set together with its client ID and secret.',
    secret: false,
  },
  COMMUNITY_OIDC_CLIENT_ID: {
    description: 'The client ID for your single sign-on provider.',
    secret: false,
  },
  COMMUNITY_OIDC_CLIENT_SECRET: {
    description: 'The client secret for your single sign-on provider.',
    secret: true,
  },
  COMMUNITY_OIDC_LABEL: {
    description: 'The text on the single sign-on button.',
    secret: false,
  },
  COMMUNITY_OIDC_SCOPES: {
    description:
      'Space-separated permissions the server asks your single sign-on provider for. Must include openid.',
    secret: false,
  },
  COMMUNITY_OIDC_MARK: {
    description: 'Set to dorkos to show the DorkOS mark on the single sign-on button.',
    secret: false,
  },
  COMMUNITY_OIDC_LINK_VERIFIED_EMAIL: {
    description:
      'Set to 1 to let a single sign-on with a verified email join the account with that email. Only for a provider that checks email.',
    secret: false,
  },
  COMMUNITY_SMTP_URL: {
    description:
      'The mail server notices are sent through, with its login. Set together with the sender. Unset sends no mail.',
    secret: true,
  },
  COMMUNITY_MAIL_FROM: {
    description: 'The sender every email from the server shows. Set together with the mail server.',
    secret: false,
  },
  COMMUNITY_OWNER_REPLACEMENT_NOTICE_DAYS: {
    description: 'Days a host waits after an owner gets notice before replacing that owner.',
    secret: false,
  },
  COMMUNITY_OWNER_REPLACEMENT_UNREACHABLE_DAYS: {
    description: 'Days a host waits to replace an owner the notice may not have reached.',
    secret: false,
  },
  COMMUNITY_OWNER_REPLACEMENT_OBJECTION_COOLDOWN_DAYS: {
    description: 'Days a host must wait to ask again after an owner refused to be replaced.',
    secret: false,
  },
  COMMUNITY_TERMS_URL: {
    description: 'Your terms page, linked from the server’s pages. Unset shows no link.',
    secret: false,
  },
  COMMUNITY_PRIVACY_URL: {
    description: 'Your privacy page, linked from the server’s pages. Unset shows no link.',
    secret: false,
  },
  COMMUNITY_REPORT_ABUSE_URL: {
    description: 'Where people report abuse: a web page or one email address. Unset shows no link.',
    secret: false,
  },
  COMMUNITY_MINIMUM_AGE: {
    description: 'The age a person must confirm before a new account is made. Unset asks nothing.',
    secret: false,
  },
  COMMUNITY_ALLOWED_COUNTRIES: {
    description:
      'The countries a person must confirm they live in before a new account is made. Unset admits everyone.',
    secret: false,
  },
  COMMUNITY_COUNTRY_HEADER: {
    description:
      'The header a trusted proxy puts the caller’s country in. Sign-ups from countries not allowed are refused.',
    secret: false,
  },
} as const satisfies EnvDocs<typeof communityEnvSchema.shape>;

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

/** Name families the space server reads through a library rather than by name. */
export const communityEnvPrefixes: readonly EnvNamePrefix[] = [
  {
    prefix: 'AWS_',
    secret: true,
    description:
      "The AWS SDK's own sign-in and region settings, used for S3 storage when the COMMUNITY_S3 keys are unset.",
  },
];
