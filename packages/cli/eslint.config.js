import { defineConfig } from 'eslint/config';
import nodeConfig from '@dorkos/eslint-config/node';
import envErrors from '@dorkos/eslint-config/env-errors';

export default defineConfig([
  // core-extensions/ is build output copied by scripts/build.ts (DOR-245) —
  // raw apps/server source staged alongside dist/, not authored here.
  { ignores: ['dist/**', 'core-extensions/**', '.turbo/**'] },
  ...nodeConfig,
  ...envErrors,

  // process.env carve-out (CLI-specific): only env.ts, which parses it. Every
  // other raw use carries its own reasoned disable (DOR-5716). `**/*.config.ts`
  // was here until DOR-1785 — the shared preset now carves out every build/tool
  // config file repo-wide.
  {
    files: ['**/env.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },

  // The build and release scripts compose the environment of the tools they
  // run (esbuild, npm, gh, flyctl), so process.env is their interface, the same
  // carve-out the desktop app keeps for its scripts.
  {
    files: ['scripts/**/*.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
]);
