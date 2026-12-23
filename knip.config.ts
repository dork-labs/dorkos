import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { KnipConfig, WorkspaceProjectConfig } from 'knip';

const ROOT = fileURLToPath(new URL('.', import.meta.url));

/** Tracked files that start processes: workflows, git hooks, package scripts, shell scripts, images. */
const RUNNERS = [
  '.github/workflows',
  'lefthook.yml',
  ':(glob)**/package.json',
  ':(glob)*.sh',
  ':(glob)scripts/**/*.sh',
  ':(glob).github/**/*.sh',
  ':(glob)**/Dockerfile*',
];

/** A root `scripts/` or `.github/scripts/` source path, not the tail of a longer path. */
const SCRIPT_PATH =
  /(?<![\w.-])(?:\.github\/)?scripts\/[\w./-]+?\.(?:ts|mts|cts|mjs|cjs|js)(?![\w.-])/g;

/**
 * Root scripts a workflow, hook, package script, shell script or image names by path.
 * `--production` drops plugin-found entries such as workflow steps and package scripts,
 * so these become production entries (`!`). Only a named file is an entry: its helpers
 * count through their importers, and a script no runner names is still reported unused.
 */
function scriptsRunDirectly(): string[] {
  const runners = execFileSync('git', ['ls-files', '-z', '--', ...RUNNERS], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter((file) => file && !/(^|\/)(node_modules|__tests__|fixtures)\//.test(file));
  const named = new Set<string>();
  for (const runner of runners) {
    for (const [path] of readFileSync(join(ROOT, runner), 'utf8').matchAll(SCRIPT_PATH)) {
      if (!path.includes('/__tests__/') && existsSync(join(ROOT, path))) named.add(path);
    }
  }
  return [...named].sort().map((path) => `${path}!`);
}

/** Knip's default entries, kept by a package that adds its own (`entry` replaces them). */
const DEFAULT_ENTRY = [
  '{index,cli,main}.{js,mjs,cjs,jsx,ts,tsx,mts,cts}!',
  'src/{index,cli,main}.{js,mjs,cjs,jsx,ts,tsx,mts,cts}!',
];

/** Production source: test helpers and fixtures under `__tests__/` are not production code. */
const PRODUCTION_PROJECT = ['**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}!', '!**/__tests__/**!'];

/**
 * One workspace entry per `packages/*` package, each measuring {@link PRODUCTION_PROJECT}
 * the way the root workspace does. Knip uses only the most specific matching key, so a
 * package's own settings in `own` are merged here rather than written beside it.
 */
function packageWorkspaces(
  own: Record<string, WorkspaceProjectConfig>
): Record<string, WorkspaceProjectConfig> {
  const names = readdirSync(join(ROOT, 'packages')).filter((name) =>
    existsSync(join(ROOT, 'packages', name, 'package.json'))
  );
  for (const key of Object.keys(own)) {
    if (!names.includes(key)) throw new Error(`knip.config.ts: no package at packages/${key}`);
  }
  return Object.fromEntries(
    names.map((name) => [`packages/${name}`, { project: PRODUCTION_PROJECT, ...own[name] }])
  );
}

/**
 * Knip configuration for the DorkOS Turborepo.
 *
 * Knip auto-discovers the pnpm workspaces from `pnpm-workspace.yaml` and infers
 * most entry points from each package's `main` / `bin` / `exports` plus the
 * configs of recognized tools (Vite, Vitest, Next.js, Electron, Turbo, ESLint).
 * This file only encodes what auto-detection cannot know about this repo.
 *
 * Prerequisite: run after the workspace package dists exist (e.g. once
 * `pnpm build` has run), so cross-package `@dorkos/*` imports resolve — the same
 * prerequisite `pnpm typecheck` has.
 *
 * Each exception below is documented because it is NOT dead code, it is code
 * whose only entry point or consumer is invisible to static analysis:
 *
 *  - `.claude/` and `.agents/` — agent-harness tooling (hooks, skills, scripts)
 *    invoked by the Claude Code harness via settings, never imported by the app.
 *  - `apps/server/src/core-extensions/**` — JSX-in-`.ts` modules compiled and
 *    loaded at runtime by the esbuild core-extension host; nothing imports them.
 *  - shadcn/ui registries — added on-demand, the full registry is intentionally
 *    kept. Treated as entry so the components, their exported prop types, AND
 *    their backing deps (Radix, etc.) all stay accounted for.
 *  - `apps/desktop` Electron entries — electron-vite wires `main`, `preload`,
 *    and the bundled `server-entry`; knip's plugin cannot follow that.
 *  - `dorkos` CLI — an esbuild bundle that pulls in `@dorkos/server` by relative
 *    path, so the server's runtime deps live in the CLI manifest but are never
 *    imported by CLI source directly.
 */
const config: KnipConfig = {
  // The root workspace covers everything outside apps/* and packages/*. The
  // agent harness and prose dirs are not application code; `templates/` holds
  // scaffolding copied to users on demand, not imported here.
  ignore: ['.claude/**', '.agents/**', 'templates/**'],

  // External system commands: GitHub CLI for templates; Linux's desktop URL opener.
  ignoreBinaries: ['gh', 'xdg-open'],

  ignoreIssues: {
    // openapi-typescript always emits the unused `webhooks` and `$defs` aliases, and
    // `pnpm api-client:generate` rewrites the file, so its type findings are ignored file-wide.
    'packages/api-client/src/generated/openapi.ts': ['types'],
    // Only its test imports `APP_BUILDER_PACK_PIN` (scripts/sync-app-builder-pack.ts's header says to
    // update it by hand). Any edit under packages/operating-skills/src/skills needs a skill-pack
    // version bump, so the operating-skills owner decides with the next pack (DOR-4629 follow-ups issue).
    'packages/operating-skills/src/skills/building-dorkos-apps.ts': ['exports'],
  },

  workspaces: {
    '.': {
      // Entries need `!`: the ratchet runs `knip --production`, which ignores the others.
      entry: [
        // Workflows, lefthook, package scripts and shell scripts run these by path.
        ...scriptsRunDirectly(),
        // Run through a variable the scan cannot read: `$here/run.ts` in scripts/harness-smoke/run.sh.
        'scripts/harness-smoke/run.ts!',
        // QA's release rows (DOR-5740): run.sh and rows.py reach these through path variables;
        // seed/bundle.mjs builds seed-home.ts; apply-migrations.ts is run by hand on the seed.
        'scripts/release-qa/pick-older.mjs!',
        'scripts/release-qa/rows/browser-smoke.mjs!',
        'scripts/release-qa/seed/seed-home.ts!',
        'scripts/release-qa/seed/apply-migrations.ts!',
        // Run by hand to refresh test fixtures from the Composio catalog
        // (contributing/connections-security-verification.md).
        'scripts/composio-repository-write-arguments.mjs!',
        'scripts/composio-money-word-candidates.mjs!',
        // The daily release builds its release commit with this (DOR-5123); ci-steward's
        // daily-release.yml will run it, and until then it is run by hand.
        'scripts/release/release-commit.ts!',
        // The back-merge stamps the shipped agent release notes with this (DOR-5123).
        'scripts/release/stamp-release-notes.ts!',
        // `pnpm check preopen` and `pnpm check verify` spawn it from scripts/check/cli.ts.
        'scripts/verify-proof/cli.ts!',
        // Run by hand with `--agents <dir>` over a real agents folder (its header, ledger
        // 261209-113717); its suite runs it over this repo.
        'scripts/no-composio-cli/check-no-composio-cli.ts!',
        // The outbound census gate's logic. Its only runner is its suite,
        // scripts/__tests__/outbound-census.test.ts, in the required typecheck job.
        'scripts/outbound-census/{scan,telemetry-ingest}.ts!',
        // Attended agent computer qualification, run by hand on a Mac with Lima
        // (qualify.ts's own usage line; specs/agent-computer-mvp/04-implementation.md
        // records a run of qualify-app-runtime.ts).
        'scripts/agent-computer/{qualify,qualify-app-runtime}.ts!',
        // A `node --import` preload: scripts/cli-bundle-smoke.mjs and its unit test pass its path.
        'scripts/lib/gethashes-trace.mjs!',
      ],
      ignoreDependencies: [
        // scripts/release-qa/seed loads the OLD build's own copy at run time (seed/bundle.mjs),
        // never the repo's: the native module must match the machine running the rows.
        'better-sqlite3',
      ],
      project: PRODUCTION_PROJECT,
    },
    'apps/client': {
      // shadcn/ui add-on-demand registry (main.tsx + test-setup are auto-detected).
      // The space's own website (server-merge step 7e) is a second entry, built by
      // vite.space.config.ts.
      entry: [
        // A production entry (`!`), or `--production` drops the registry and everything
        // only it imports; its tests' helpers stay out.
        'src/layers/shared/ui/**/*.{ts,tsx}!',
        '!src/layers/shared/ui/**/__tests__/**!',
        'src/space/main.tsx',
        'vite.space.config.ts',
        // vite.config.ts and apps/desktop's electron.vite.config.ts load this plugin to
        // build the app frame; it bundles frame/runtime.tsx with esbuild as the frame's script.
        'extension-frame-plugin.ts!',
        'src/layers/features/extensions/frame/runtime.tsx!',
      ],
      // Production source, as in the packages: helpers and fixtures under `__tests__/` and
      // `src/test-helpers/`, and the lint rules eslint.config.js loads, are not production code.
      // The env docs map is a build input: only tests read it (DOR-5715).
      project: [
        ...PRODUCTION_PROJECT,
        '!src/test-helpers/**!',
        '!eslint-rules/**!',
        '!src/env-docs.ts!',
      ],
      ignoreDependencies: [
        '@radix-ui/react-alert-dialog', // Settings tests import the real primitive behind their mocks.
        '@radix-ui/react-dialog', // Settings tests import the real primitive behind their mocks.
        '@radix-ui/react-tabs', // QuestionPrompt tests supply the primitive's mock.
        '@reactour/tour', // TourSpotlight imports this from the shared UI registry.
        'cmdk', // The shared UI registry's command.tsx imports this.
        'vaul', // The shared UI registry's drawer.tsx imports this.
        'tw-animate-css', // Animation regression tests read the installed stylesheet from disk.
        // Named only inside url() in src/bundled-fonts.css, which knip's CSS reader skips.
        '@fontsource-variable/inter',
        '@fontsource-variable/jetbrains-mono',
      ],
      ignore: [
        // Per-app Zod env convention (AGENTS.md): present even before any VITE_* var exists.
        'src/env.ts',
        // One-shot generator for the committed notification.mp3 asset; run manually.
        'scripts/generate-notification-sound.ts',
        // One-shot generator for the committed PWA icon PNGs; run manually.
        'scripts/generate-pwa-icons.ts',
      ],
    },
    'apps/server': {
      entry: [
        // Shipped extensions that ensure-core-extensions.ts copies into the data folder on
        // every start, where the extension host compiles and loads them; nothing imports them.
        'src/core-extensions/**/*.{ts,tsx}!',
        // Package scripts: `build` runs copy-assets.mjs after tsc, and `shell-guard:dry-run`
        // and `migrate:claude-memory` start the two scripts with tsx.
        'scripts/copy-assets.mjs!',
        'src/scripts/{shell-guard-dry-run,migrate-claude-memory}.ts!',
        // Forked child processes, found by path through `resolveChildBundle`
        // (guard-child-file.ts, startup/runtimes/opencode-sidecar.ts) and bundled by
        // packages/cli/scripts/build-server-children.ts and apps/desktop/scripts/build-guard-child.ts.
        'src/services/runtimes/claude-code/shell-guard/guard-child.ts!',
        'src/services/runtimes/opencode/sidecar-owner/anchor-entry.ts!',
        // W10 (DOR-5166): the home's rules sender and the run's rules version, built and tested
        // over their ports. W15 binds chats to remote computers and composes both at a turn's
        // start and end (spec space-computer-contract §5.6, "Not wired yet"). Remove then.
        'src/services/core/hub-relay/rules-copy/home-rules.ts!',
        'src/services/runs/rules-version/run-rules-version.ts!',
        // W15 (DOR-5163), built and tested over their ports: the remote computer face, the
        // registry of faces and the prompt blocks a remote start carries, which the start_turn
        // handler uses from piece 7 of the W15 plan, and same-boot reconciliation, which the
        // status handler applies from piece 8. Remove each then.
        'src/services/core/hub-relay/remote-face/{remote-face,computer-faces,prompt-blocks}.ts!',
        'src/services/runs/remote-runs/same-boot.ts!',
      ],
      ignoreDependencies: [
        '@openai/codex', // check-dependencies.ts resolves the CLI's package.json and native binary.
        '@noble/curves', // Buzz identity signing imports schnorr from the secp256k1.js subpath.
        // services/spaces/sign-in/auth-database.ts imports it. The space's sources are built by
        // apps/space and checked by `typecheck` (tsconfig.spaces.json), not reached from the server.
        'kysely',
      ],
      // Production source, as in the packages: test helpers and fixtures under `__tests__/`, the
      // lint rules eslint.config.js loads (and the ratchet scripts read), and the vitest config
      // runner-parent-exit.test.ts starts for its child run, are not production code.
      // The env docs maps are build inputs, not runtime code: only env-names.test.ts reads them,
      // to write the env-names.json each image ships (DOR-5718).
      project: [
        ...PRODUCTION_PROJECT,
        '!eslint-rules/**!',
        '!vitest.*.config.ts!',
        '!src/env-docs.ts!',
        '!src/services/spaces/env/env-docs.ts!',
        '!src/services/spaces/decisions/env-docs.ts!',
      ],
      ignore: [
        // Marketplace install fixtures are intentionally standalone sample packages.
        'src/services/marketplace/fixtures/**',
        // W14-2 (DOR-5292): the turn port's facts and records into an agent computer's outbox.
        // The computer entry (W20) composes it in place of the in-process sink. Remove then.
        'src/services/core/session-relay/wire-clients/outbox/outbox-sink.ts',
        // W14-3 (DOR-5292): the asks port over the wire, composed by the computer entry (W20).
        'src/services/core/session-relay/wire-clients/asks-client.ts',
        // Named by specs/computer-side-starts-alone/02-specification.md (§6, C18; DOR-5152); kept until
        // startup builds the browser registry store (`createBrowserRegistryStore`), which takes
        // this person check.
        'src/services/core/browser-registry/owner/owner-people.ts',
        // Space server code: services/spaces/app.ts and auth.ts import these, but only apps/space
        // builds that graph (tsconfig.spaces.json), so knip never reaches it from the server.
        // Space code is frozen; revisit in the DOR-4629 follow-ups issue once the Community Space opens.
        'src/services/spaces/routes/test-control.ts',
        'src/services/spaces/sign-in/auth-database.ts',
      ],
    },
    'apps/desktop': {
      entry: [
        'electron.vite.config.ts',
        // Production entries (`!`): electron-vite builds main and the preload inputs its
        // config names, and scripts/build-server.ts bundles the server entry with esbuild.
        'src/main/index.ts!',
        'src/preload/{index,step-up}.ts!',
        'src/server-entry.ts!',
        // The package `build` script; desktop-renderer.yml also runs check-renderer-defines.
        'scripts/{build-server,check-renderer-defines}.ts!',
        // The `pack` and `dist` scripts, and desktop-smoke, desktop-release and windows-custody-witness.
        'scripts/rebuild-natives.ts!',
        // desktop-smoke.yml runs both; smoke-packaged reaches the rest of the smoke checks.
        'scripts/{smoke-packaged,smoke-public-chrome}.ts!',
        // desktop-smoke.yml's data-update check runs seed.ts, then run.ts; they reach the rest.
        'scripts/smoke-data-update/{seed,run}.ts!',
        // desktop-release.yml rewrites the DMG's update info with it.
        'scripts/refresh-dmg-update-info.ts!',
        // electron-builder.yml names it as the beforePack and afterPack hook.
        'scripts/windows-opencode-owner.mjs!',
        // smoke-public-chrome.ts starts public-chrome.mts with tsx; smoke-local-browser.ts
        // bundles the rest with esbuild by name (`witness(...)`).
        'scripts/local-browser-ci/public-chrome.mts!',
        'scripts/local-browser-ci/{fixture,overlays,overlay-preload,chrome-tooltips}.ts!',
        'scripts/local-browser-ci/{overlay-page,chrome-tooltip-page}.tsx!',
      ],
      // Production source, as in the packages: test helpers and fixtures under `__tests__/`.
      // The env docs map is a build input, checked by the typecheck only (DOR-5716).
      project: [...PRODUCTION_PROJECT, '!src/env-docs.ts!'],
      ignore: [
        // The reload-wall witness: smoke-reload-wall.ts starts reload-wall.mts, which reads
        // reload-wall-profile.ts. No workflow or package script runs it; the desktop owner
        // decides whether a smoke workflow runs it or it goes (DOR-4629 follow-ups issue).
        'scripts/smoke-reload-wall.ts',
        'scripts/local-browser-ci/{reload-wall.mts,reload-wall-profile.ts}',
      ],
      // macOS system commands the packaged-app smoke checks run on the CI runner.
      ignoreBinaries: ['openssl', 'sips', 'xattr'],
      // Build- and bundle-time deps the Electron build needs but no source file
      // imports statically: the renderer (`@dorkos/client` + `tailwindcss`), the
      // native-module rebuild step (`@electron/rebuild`), and the bundled server
      // runtime (`@dorkos/shared`, `@dorkos/db`, `better-sqlite3`), and `hono`,
      // which the extension compiler reads from disk to bundle into extensions
      // (`apps/server/src/services/extensions/server-bundle/host-hono.ts`).
      ignoreDependencies: [
        '@anthropic-ai/claude-agent-sdk', // build-server.ts external; electron-builder unpacks its binary.
        '@anthropic-ai/sdk', // Explicit agent SDK peer pin; dependabot-lockstep-families.test.ts guards it.
        '@asteasolutions/zod-to-openapi', // build-server.ts server-bundle external.
        '@composio/core', // build-server.ts server-bundle external.
        '@dorkos/client',
        '@dorkos/db',
        '@dorkos/server', // src/server-entry.ts loads the server through the build's source plugin.
        '@dorkos/shared',
        '@electron/rebuild',
        '@ngrok/ngrok', // build-server.ts external; electron-builder unpacks its native binary.
        '@openai/codex', // Binary parent pin checked by build-server.ts's platform-family guard.
        '@openai/codex-sdk', // build-server.ts server-bundle external.
        '@opencode-ai/sdk', // build-server.ts server-bundle external.
        'better-sqlite3',
        'conf', // build-server.ts server-bundle external.
        'cors', // build-server.ts server-bundle external.
        'dotenv', // build-server.ts server-bundle external.
        'esbuild', // Extension compilation needs its on-disk native executable.
        'express', // build-server.ts external for the extension HTTP bridge.
        'hono',
        'node-pty', // build-server.ts external; electron-builder unpacks the native terminal addon.
        // The local-browser-ci pages import them; smoke-local-browser.ts bundles those pages
        // with esbuild's nodePaths set to apps/client/node_modules, which provides them.
        'react',
        'react-dom',
        'tailwindcss',
        'uuid', // build-server.ts server-bundle external.
      ],
    },
    'apps/site': {
      // shadcn/ui add-on-demand registry in the marketing app.
      // next.config.ts is read as source (an entry), never loaded: loading it runs
      // fumadocs-mdx's createMDX, which compiles source.config.ts against the working
      // directory. From the repo root that failed and stopped the whole run, and with
      // absolute paths it rewrote apps/site/.source with empty collections (DOR-4629).
      // comparison-freshness.mjs is run by review-daily-sweep.yml and spawned by its test,
      // never imported.
      entry: [
        'src/components/ui/**/*.{ts,tsx}',
        'next.config.ts!',
        'scripts/comparison-freshness.mjs!',
      ],
      next: { config: [] },
      // Production source, as in the packages: test helpers and fixtures under `__tests__/`.
      // The env docs map is a build input: only tests read it (DOR-5715).
      project: [...PRODUCTION_PROJECT, '!src/env-docs.ts!'],
      ignoreDependencies: [
        '@base-ui/react', // The UI registry imports its primitive subpaths.
        'class-variance-authority', // The UI registry imports cva and VariantProps.
        'cmdk', // The UI registry's command.tsx imports this.
        'embla-carousel-react', // The UI registry's carousel.tsx imports this.
        'input-otp', // The UI registry's input-otp.tsx imports this.
        'react-day-picker', // The UI registry's calendar.tsx imports this.
        'react-resizable-panels', // The UI registry's resizable.tsx imports this.
        'sonner', // The UI registry's sonner.tsx imports this for app/providers.tsx.
        'vaul', // The UI registry's drawer.tsx imports this.
      ],
    },
    'apps/e2e': {
      // Measurement scripts run by hand against an app the operator started
      // (see each file's header for the command). They are entry points with no
      // importer by design — a spec that ran them would turn a benchmark into a
      // gate, which is the opposite of what they are for.
      entry: ['perf/*.ts'],
      // Nothing here ships: the browser tests, their helpers and fixtures, and tools run by
      // hand. So `knip --production` measures none of it; a default-mode run still does.
      project: ['**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}', '!**/*!'],
    },
    'apps/space': {
      // The space's web pages live in apps/client (server-merge step 7e), but the space image
      // builds them from this package's install, through a node_modules link in its Dockerfile.
      ignoreDependencies: [
        '@aws-sdk/client-s3', // The server sources in ../server/src/services/spaces use S3 storage.
        '@dork-labs/ui',
        '@dorkos/decisions', // The space build compiles ../server/src/services/spaces/decisions.
        '@dorkos/icons',
        '@dorkos/shared', // The space build compiles the server's shared wire imports.
        '@hono/node-server', // The space's main.ts and browser checks start the Hono server.
        '@tailwindcss/vite',
        '@types/react',
        '@types/react-dom',
        '@vitejs/plugin-react',
        'better-auth', // The space build compiles the server's authentication modules.
        'drizzle-orm', // The space build compiles the server's PostgreSQL queries.
        'fflate', // The space build compiles the server's ZIP export modules.
        'hono', // The space build compiles the server's HTTP routes.
        'kysely', // The space build compiles the server's sign-in database module.
        'lucide-react',
        'nodemailer', // The space build compiles the server's email delivery modules.
        'pg', // The space build compiles the server's PostgreSQL connection module.
        'react',
        'react-dom',
        'tailwindcss',
        'vite',
        'zod', // The space build compiles the server's request validators.
      ],
    },
    ...packageWorkspaces({
      'a2a-gateway': {
        ignoreDependencies: [
          '@dorkos/mesh', // Executor tests import AgentRegistryEntry from Mesh.
        ],
      },
      'api-client': {
        entry: [
          ...DEFAULT_ENTRY,
          'scripts/generate.ts!', // The root `api-client:generate` package script.
        ],
      },
      'ci-steward': {
        entry: [
          ...DEFAULT_ENTRY,
          // Security's secrets-scope check: scripts/secrets-scope-check.sh runs it by path.
          'src/secrets-scope.ts!',
        ],
      },
      db: {
        entry: [
          ...DEFAULT_ENTRY,
          // The data update's worker thread: run.ts starts it by path, and
          // build-server-children.ts and build-server-entry.ts bundle it on its own.
          'src/data-update/worker.ts!',
        ],
      },
      doe: {
        ignoreDependencies: [
          'typebox', // boundary.test.ts pins the audited schema runtime shared by the Pi packages.
        ],
      },
      evals: {
        entry: [
          ...DEFAULT_ENTRY,
          'bin/evals.ts!', // The `evals` and `sweep` package scripts.
          // selected-docker-guardian.ts forks it by URL, so no import names it.
          'src/runner/isolation/selected-docker-guardian-worker.ts!',
        ],
      },
      'operating-skills': {
        // Run by hand when the vendored App Builder Pack moves (its header).
        entry: [...DEFAULT_ENTRY, 'scripts/sync-app-builder-pack.ts!'],
        // That script formats its output with the root devDependency, in a dev checkout.
        ignoreBinaries: ['prettier'],
      },
      'test-utils': {
        entry: [
          ...DEFAULT_ENTRY,
          // The native Windows custody suite. check-windows-custody-witness.yml runs
          // `node --test tests/*.test.mjs`; .github/scripts/windows-custody-witness.mjs and
          // windows-ordinary-smoke-witness.mjs start the rest by path, and
          // run-windows-witnesses.mjs starts the two in witness-reporter.mjs's `witnessFiles`.
          'native/windows-run-custody/tests/*.test.mjs!',
          'native/windows-run-custody/tests/{guardian-launcher-witness,ordinary-smoke-witness,owner-attempt-witness,prepare-arm64-witness-companion,prepare-ordinary-smoke-fixture,run-windows-witnesses,standalone-harness-witness}.mjs!',
          'native/windows-run-custody/inbox/inbox-witness.mjs!',
        ],
      },
      cli: {
        // The env docs map is a build input: only tests read it (DOR-5716).
        project: [...PRODUCTION_PROJECT, '!src/env-docs.ts!'],
        entry: [
          ...DEFAULT_ENTRY,
          // Package scripts: build (and prepublishOnly), test:community-package,
          // test:community-live, pack:community-live, replay:community-contract.
          'scripts/{build,test-community-deploy-package,test-community-deploy-live,pack-community-live-tarball,community-deploy-contract-replay}.ts!',
          // Root package scripts: doctor:dev, publish:cli and release:cli:prepare, release:dispatch,
          // release:tag, publish:cloud-api and publish:connector-providers.
          'scripts/{doctor-dev,release-cli}.ts!',
          'scripts/release-gate/{release-dispatch,release-tag,publish-package}.ts!',
          // Workflows: desktop-release.yml, browser-native-release-artifact.yml, release-publish.yml,
          // check-windows-custody-witness.yml; check-picks.ts through scripts/ci/release-branch-contents.sh.
          'scripts/{build-stamp,browser-native-artifact}.ts!',
          'scripts/release-branch/{check-picks,proof,publish-gate}.ts!',
          'scripts/release-gate/windows-owner-artifact.mjs!',
          // apps/desktop/scripts/build-guard-child.ts bundles it with esbuild.
          'src/desktop/terminal-command-main.ts!',
        ],
        // community-deploy-contract-replay.ts drives the operator's own signed-in flyctl.
        ignoreBinaries: ['fly'],
        // Bundled into the CLI through `@dorkos/server` (esbuild), or required by
        // the bundled server at runtime; the CLI's own source never imports these
        // directly, so static analysis cannot see the usage.
        ignoreDependencies: [
          // Build-graph edges, not imports: scripts/build.ts copies the client's
          // dist and esbuild-inlines the server's source, so turbo must build
          // both (and their transitive deps) before the CLI (DOR-190).
          '@dorkos/client',
          '@dorkos/server',
          '@anthropic-ai/claude-agent-sdk',
          '@anthropic-ai/sdk',
          '@asteasolutions/zod-to-openapi',
          '@composio/core', // scripts/build.ts server-bundle external.
          '@modelcontextprotocol/sdk',
          '@ngrok/ngrok',
          '@openai/codex', // The bundled server resolves the CLI package and its native binary.
          '@openai/codex-sdk', // scripts/build.ts server-bundle external.
          '@opencode-ai/sdk', // scripts/build.ts server-bundle external.
          'conf',
          'express',
          // Read from disk by the extension compiler, which bundles DorkOS's own
          // copy into every extension's server half (`server-bundle/host-hono.ts`).
          'hono',
          'node-pty', // scripts/build.ts external for the native terminal addon.
          'playwright-core', // scripts/build.ts external for browser installation and runtime assets.
          'uuid',
        ],
        // No `ignoreUnresolved: [/^\.\.\/server\//]` any more. The CLI still
        // reaches the server by a dist-layout relative path, but those specifiers
        // now resolve on disk against the declaration mirror in
        // `packages/cli/server/` (added so tsc can check them), so knip finds
        // them the same way tsc does.
      },
    }),
  },
};

export default config;
