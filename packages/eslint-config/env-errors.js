import { ENV_READ_EXEMPT_FILES, ENV_READ_RESTRICTION } from './base.js';

/**
 * Raw `process.env` reads as errors, for an app whose every read goes through its
 * env.ts (DOR-5716): the server, the CLI, the desktop app, the client and the site.
 * Spread it right after the app's base preset and before the app's own
 * carve-outs. A read that must stay raw takes
 * `// eslint-disable-next-line no-restricted-syntax -- <reason>`.
 *
 * It restates the restriction rather than switching the severity alone, and
 * restates the exempt files after it, because a later block replaces an earlier
 * one for the files both match.
 *
 * @type {import('eslint').Linter.Config[]}
 */
export default [
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: { 'no-restricted-syntax': ['error', ENV_READ_RESTRICTION] },
  },
  {
    files: ENV_READ_EXEMPT_FILES,
    rules: { 'no-restricted-syntax': 'off' },
  },
];
