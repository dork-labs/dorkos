import { defineConfig } from 'eslint/config';
import importX from 'eslint-plugin-import-x';
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript';

import reactConfig from '@dorkos/eslint-config/react';
import testConfig from '@dorkos/eslint-config/test';
import envErrors from '@dorkos/eslint-config/env-errors';

import barrel from './eslint-rules/barrel.js';
import fsd from './eslint-rules/fsd.js';
import react19 from './eslint-rules/react.js';
import routes from './eslint-rules/routes.js';
import space from './eslint-rules/space.js';

// The TS preset's `extensions`/`parsers`/`external-module-folders` — the settings
// that let import-x parse a `.ts` dependency — minus its `import-x/resolver` key,
// which the DAG block below replaces with the `resolver-next` form. Deleting it
// rather than letting `resolver-next` outrank it keeps one resolver in the config
// instead of two, only one of which is live.
const importXTypeScriptSettings = { ...importX.flatConfigs.typescript.settings };
delete importXTypeScriptSettings['import-x/resolver'];

/** The client never imports the server, from the app or the space's website alike. */
const SERVER_IMPORT_BAN = {
  group: ['@dorkos/server', '@dorkos/server/*', '**/apps/server/**', '**/server/src/**'],
  message: 'The client never imports the server. Reach a backend through the Transport port.',
};

export default defineConfig([
  // `.yalc/**` holds local co-dev overlays of published packages (e.g. an
  // in-flight blintz build); it is gitignored and must not be linted.
  { ignores: ['dist/**', '.turbo/**', '.yalc/**', 'src/routeTree.gen.ts'] },
  // The two lint guards' fixture slices, which are deliberate violations of the
  // very rules below: a cross-entity cycle, and a relative path that leaves its
  // slice. They have to sit inside `src/layers/` — the rules are scoped by path
  // — and `__tests__/lint-fixtures.ts` keeps them there for the whole of a
  // client test run, so a `pnpm lint` that overlaps one reports seven errors
  // nobody wrote (measured, with these globs removed). ESLint does not read
  // .gitignore, so this is the line that stops it. `apps/client/tsconfig.json`
  // excludes the same globs, because `tsc` is a `src/` consumer too and the
  // cycle costs it two implicit-any errors and a `vi` only Vitest supplies.
  // The guards lint them anyway, through an `ESLint` instance
  // constructed with `ignore: false` — the option governs which files are
  // SELECTED, never which rules run, so nothing about the guards' meaning
  // changes and a real cycle in a real slice is still an error.
  { ignores: ['src/layers/entities/__dag-fixture-*__/**', 'src/layers/*/__slice-fixture-*__/**'] },
  ...reactConfig,
  ...envErrors,

  // `sidebar.tsx` started as upstream shadcn's sidebar block, kept close to it
  // so an upstream fix stays easy to compare and replay — though DOR-1761 gave
  // it this repo's required TSDoc and edited two call sites, so "diff-able" is
  // now approximate, not literal. At 645 counted lines it is over the
  // `max-lines` bar for a reason that is not this repo's to fix.
  //
  // It is the ONLY carve-out now (DOR-1761). This block used to switch
  // `max-lines` AND both TSDoc rules off across `src/layers/shared/ui/**` on the
  // premise that the whole directory was vendored shadcn — true of maybe a third
  // of it. The rest is the client's most-imported public API, authored here:
  // `SidebarRow`, `IdentityAvatar`, `TrustDial`, `NavigationLayout`, `DataTable`,
  // the five `Responsive*` wrappers and ~60 more. Hard Rule 4 was off over
  // exactly the code that needed it most, and the bill came due as 63
  // undocumented exports and sixteen empty doc blocks.
  {
    files: ['src/layers/shared/ui/sidebar.tsx'],
    rules: { 'max-lines': 'off' },
  },

  // process.env carve-outs (client-specific). `**/*.config.ts` was here until
  // DOR-1785 — the shared preset now carves out every build/tool config file
  // repo-wide, so only the client's own exemptions remain.
  {
    files: ['**/env.ts', '**/__tests__/**', '**/*.test.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },

  // Keep backend access behind the Transport port, including in tests.
  // This TypeScript rule supplements the per-layer FSD import restrictions.
  //
  // `src/space/` is a second site, not part of the app: the space's own web pages, which
  // `vite.space.config.ts` builds separately and the space server serves (server-merge step 7e).
  // `eslint-rules/space.js` keeps the two from importing each other, by resolved path.
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', { patterns: [SERVER_IMPORT_BAN] }],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { space },
    rules: { 'space/separate-sites': 'error' },
  },

  // `.claude/rules/components.md`, DOR-4939: React 19 hands `ref` over as an
  // ordinary prop, so nothing wraps itself in `forwardRef`. Why this is local
  // code and not `no-restricted-imports` is in the rule.
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { react19 },
    rules: { 'react19/no-forward-ref': 'error' },
  },

  // `.claude/rules/components.md`, DOR-4939: a component never rolls dice, so it
  // draws the same thing on every render and in every test. Scoped to `ui/`,
  // where components live; model and lib code that needs real randomness (a
  // reconnect's backoff jitter, a shuffle, a celebration's odds) sits outside it.
  {
    files: ['src/layers/**/ui/**/*.{ts,tsx}'],
    ignores: ['src/layers/**/__tests__/**'],
    rules: {
      'no-restricted-properties': [
        'error',
        {
          object: 'Math',
          property: 'random',
          message:
            'A component never rolls dice: derive a stable value from React.useId() or the index, or move real randomness into model/ or lib/.',
        },
      ],
    },
  },

  // FSD Layer Enforcement: shared/ cannot import higher layers, and inside
  // shared/ the lib barrel is not the way in (DOR-1761).
  //
  // `shared/lib/index.ts` re-exports ~140 symbols from ~60 modules, including
  // `playCelebration`, `CelebrationEngine`, the font loader and `queryClient`.
  // So `import { cn } from '@/layers/shared/lib'` inside a 20-line `OptionRow`
  // pulls a module graph that has nothing to do with merging class names — and
  // the barrel already documents that cost itself, at the line explaining why
  // `overnightBoundary` is deliberately left off it. The barrel is the contract
  // for consumers in `entities/`, `features/` and `widgets/`; within `shared/`,
  // import the leaf module. `cn` had three spellings before this and the one the
  // written rule endorsed was the expensive one.
  //
  // The rule is NARROWER than it was, because the worst thing it used to name is
  // now structurally impossible. `HttpTransport` headed this list until DOR-1809
  // took both Transports — and `createBootCache`, which loads one — off the
  // barrel; `lib/__tests__/barrel-transport-isolation.test.ts` fails if either
  // comes back. What is left is a real but ordinary cost, so the rule stays: a
  // lint rule is the right tool for "prefer the cheap spelling", and it was
  // never the right tool for the transport, which is why that half is a
  // structure and a load test instead.
  //
  // Tests are exempt: a spec may name the barrel as a string fixture, and one
  // (`lib/__tests__/one-verb-source.test.ts`) does.
  {
    files: ['src/layers/shared/**/*.{ts,tsx}'],
    ignores: ['src/layers/shared/**/__tests__/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          // `paths`, not `patterns`: a pattern group matches the barrel's
          // SUBPATHS too, which would ban the leaf modules this rule exists to
          // send people to. These are exact specifiers.
          paths: ['@/layers/shared/lib', './lib', '../lib', '../../lib'].map((name) => ({
            name,
            message:
              'Inside shared/, import the leaf module — `@/layers/shared/lib/utils` for cn. The lib barrel pulls the sound player, the celebration engine and ~60 other modules in with it.',
          })),
          patterns: [
            {
              group: ['@/layers/entities/*', '@/layers/entities'],
              message: 'FSD violation: shared/ cannot import from entities/',
            },
            {
              group: ['@/layers/features/*', '@/layers/features'],
              message: 'FSD violation: shared/ cannot import from features/',
            },
            {
              group: ['@/layers/widgets/*', '@/layers/widgets'],
              message: 'FSD violation: shared/ cannot import from widgets/',
            },
          ],
        },
      ],
    },
  },

  // FSD Layer Enforcement: entities/ cannot import features or widgets
  {
    files: ['src/layers/entities/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/layers/features/*', '@/layers/features'],
              message: 'FSD violation: entities/ cannot import from features/',
            },
            {
              group: ['@/layers/widgets/*', '@/layers/widgets'],
              message: 'FSD violation: entities/ cannot import from widgets/',
            },
            // Barrel-only, the other half of the DAG rule below. A sibling's
            // barrel is its contract; reaching past it couples you to its file
            // layout and hides the edge from anyone reading the graph.
            //
            // This does NOT reach `vi.mock('@/layers/entities/x/model/y')`,
            // which is a call rather than an import declaration — deliberate,
            // and the carve-out is written down in `.claude/rules/fsd-layers.md`.
            {
              group: ['@/layers/entities/*/**'],
              message:
                'FSD violation: import a sibling entity through its barrel (@/layers/entities/<slice>), never an internal path.',
            },
          ],
        },
      ],
    },
  },

  // FSD Cross-Entity DAG (DOR-205): entity slices MAY depend on each other, but
  // the dependency graph must stay acyclic. The direction rule — composites
  // consume foundations, always through the barrel — is prose in
  // `.claude/rules/fsd-layers.md`, because a reviewer can judge direction.
  // What a reviewer cannot judge by eye is a circle that closes through three
  // or four slices, so that half is machine-checked here.
  //
  // Scoped to `src/layers/entities/**` deliberately: `no-cycle` walks the whole
  // reachable module graph from every file it lints, so widening it to all of
  // `src` multiplies lint time for no extra protection — a cycle that runs out
  // through features and back is already impossible, because entities may not
  // import features at all (the block above).
  //
  // `allowUnsafeDynamicCyclicDependency` stays off: a lazy `import()` back into
  // a caller is precisely the cycle being banned.
  //
  // The plugin is `eslint-plugin-import-x`, not the older `eslint-plugin-import`:
  // only import-x takes the resolver as an already-imported object, via
  // `resolver-next`. The older plugin can only be given a resolver's NAME, which
  // it then resolves from its own location — a lookup pnpm's strict
  // `node_modules` does not reliably allow.
  //
  // Which matters more than it sounds, because every piece of this block fails
  // OPEN. A missing parser setting, a resolver that does not load, a plugin that
  // cannot see its own dependency — none of them raise an error. They make
  // `no-cycle` skip the import and report success on a graph it never read. So a
  // green `pnpm lint` is NOT evidence this rule works; it is the expected output
  // either way. The evidence is `__tests__/entity-dag-lint.test.ts`, which lints
  // a real cycle through this config and fails if it stops being caught.
  {
    files: ['src/layers/entities/**/*.{ts,tsx}'],
    plugins: { 'import-x': importX },
    settings: {
      // `extensions`/`parsers` are what let the walk read a `.ts` dependency at
      // all; without them it stops at the first import.
      ...importXTypeScriptSettings,
      'import-x/resolver-next': [createTypeScriptImportResolver({ project: './tsconfig.json' })],
    },
    rules: {
      'import-x/no-cycle': [
        'error',
        { ignoreExternal: true, allowUnsafeDynamicCyclicDependency: false },
      ],
    },
  },

  // FSD Layer Enforcement: features/ cannot import widgets
  {
    files: ['src/layers/features/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/layers/widgets/*', '@/layers/widgets'],
              message: 'FSD violation: features/ cannot import from widgets/',
            },
          ],
        },
      ],
    },
  },

  // FSD Layer Enforcement: a widget never imports another widget (DOR-4935).
  //
  // Composing two widgets is the app layer's job (`src/app/`, `AppShell`), which
  // is where the header's fixed cluster went when this landed: it put the inbox
  // bell, a widget, beside `one-bar`'s controls. A rule rather than a pattern in
  // a `no-restricted-imports` block for two reasons: a pattern cannot tell a
  // sibling widget from the file's own (widget tests name their own slice by the
  // alias), and no block sets `no-restricted-imports` for `widgets/**` today, so
  // there is nothing here for its options to replace or drop. Proven by
  // `__tests__/cross-slice-import-lint.test.ts`.
  {
    files: ['src/layers/widgets/**/*.{ts,tsx}'],
    plugins: { fsd },
    rules: { 'fsd/no-cross-widget-import': 'error' },
  },

  // FSD Barrel-Only Imports (DOR-4935): any file reaches a slice of entities/,
  // features/ or widgets/ that is not its own through the slice's index.ts.
  //
  // The entities block above already holds this for entity-to-entity imports,
  // with a `no-restricted-imports` pattern; this extends it to every other
  // importer and to features and widgets as targets. A rule rather than more
  // patterns because a pattern cannot tell a slice's own file from a sibling's,
  // and because `no-restricted-imports` options REPLACE rather than merge: a
  // pattern added to all of `src/**` would have dropped the layer bans the
  // shared/, entities/ and features/ blocks carry for their files.
  //
  // The deep imports already in the tree (all in test files) are a ratchet in
  // `eslint-rules/barrel.baseline.json` that may only fall; the rule and the
  // baseline's own rules are written up in `eslint-rules/barrel.js`.
  //
  // `src/dev/` is out of scope: the dev playground shows a slice's parts one at
  // a time, in isolation, which is the one consumer a barrel is not written for.
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/dev/**'],
    plugins: { barrel },
    rules: { 'barrel/import-through-barrel': 'error' },
  },

  // FSD Slice Encapsulation (DOR-1010): a relative path may not leave its slice.
  //
  // Every `no-restricted-imports` block above matches the SPECIFIER as a string,
  // so it only ever sees the aliased spelling of a deep import. The identical
  // violation written relatively — `../../composer/ui/ClearArmedHint` from
  // `features/chat/ui/` — was reported by nobody, and two of them shipped in
  // test files before the DOR-946 review caught them by eye.
  //
  // A string pattern cannot close that hole, because whether `../../x` leaves
  // the slice depends on how deep the IMPORTING file sits, which the pattern
  // never sees: from `chat/ui/Foo.tsx` it is a neighbour's internals, from
  // `chat/ui/status/Foo.tsx` it is still `chat/`. That path arithmetic is the
  // whole rule, and it is why this one is local code rather than another entry
  // in the lists above.
  //
  // Unlike `import-x/no-cycle`, this rule resolves nothing and loads no plugin,
  // so it has no way to fail open — but `__tests__/cross-slice-import-lint.test.ts`
  // lints a real fixture through this config anyway, on the same reasoning: the
  // evidence that a guard works is a violation it catches, never a green run.
  {
    files: ['src/layers/**/*.{ts,tsx}'],
    plugins: { fsd },
    rules: { 'fsd/no-cross-slice-relative-import': 'error' },
  },

  // FSD Feature Model Isolation (DOR-1284): a feature's model code may not
  // import another feature's model code.
  //
  // `.claude/rules/fsd-layers.md` has forbidden this since the layer rules were
  // written, and until now nothing enforced it — the `features/**` block above
  // bans widgets and nothing else, and every other FSD rule here is about
  // LAYERS, which two sibling features share. The rule it enforces is narrow on
  // purpose: the same file allows UI composition across features, and allows a
  // model file to reach a sibling through its public barrel. It is the sibling's
  // private wiring that is out of bounds.
  //
  // Local code rather than another `no-restricted-imports` pattern for two
  // reasons — a string pattern cannot tell a sibling's model from the file's OWN
  // feature's model, and this rule's options would REPLACE the widgets ban above
  // rather than merge with it for every file it matched. Both are written up in
  // the rule itself.
  //
  // Like the encapsulation rule above, it resolves nothing and loads no plugin,
  // so it cannot fail open — and `__tests__/cross-slice-import-lint.test.ts`
  // lints real fixtures through this config anyway, in both directions.
  {
    files: ['src/layers/features/*/model/**/*.{ts,tsx}'],
    plugins: { fsd },
    rules: { 'fsd/no-cross-feature-model-import': 'error' },
  },

  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      'src/**/__tests__/**',
      'src/**/*.test.{ts,tsx}',
      // The space's own website has no app routes; its links are its own server's pages.
      'src/space/**',
      'src/routes/**',
      'src/layers/shared/lib/route-factory.ts',
      'src/layers/shared/lib/session-link.ts',
      'src/dev/**',
      'src/test-helpers/**',
      'src/layers/shared/lib/extension-page-path.ts',
    ],
    plugins: { routes },
    rules: { 'routes/no-hardcoded-route': 'error' },
  },

  ...testConfig,
]);
