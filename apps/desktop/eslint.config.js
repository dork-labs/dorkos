import { defineConfig } from 'eslint/config';
import nodeConfig from '@dorkos/eslint-config/node';
import testConfig from '@dorkos/eslint-config/test';
import envErrors from '@dorkos/eslint-config/env-errors';

export default defineConfig([
  // core-extensions/ is build output copied by scripts/build-server.ts —
  // raw apps/server source staged alongside dist/, not authored here
  // (mirrors packages/cli's identical ignore for the same reason, DOR-245).
  // .temp/ is the dev-mode DORK_HOME (src/main/dork-home.ts): running the
  // desktop app in dev writes a real data directory, extension cache
  // included, under here. ESLint's flat config does not read .gitignore, so
  // without this it becomes lintable the moment anyone runs the app (DOR-573).
  { ignores: ['dist/**', 'release/**', '.turbo/**', 'core-extensions/**', '.temp/**'] },
  ...nodeConfig,
  ...envErrors,

  // No process.env carve-out for src/: the main process reads its environment
  // through src/env.ts, and the few raw reads left (the server child, where
  // env vars ARE the IPC contract with the main process, and the env composed
  // for that child) each carry a reasoned per-line disable.
  //
  // The build/QA scripts keep a carve-out: they compose the environment of
  // child processes they spawn (esbuild's specifier-resolution child, the
  // packaged app under smoke test), so process.env is the interface, not a
  // config read that an env.ts could own.
  {
    files: ['scripts/**/*.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },

  ...testConfig,
]);
