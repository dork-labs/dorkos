# Environment Variables

This guide covers the `env.ts` pattern used across DorkOS to validate and type environment variables.

## The Pattern

Raw `process.env` access causes silent runtime failures: accessing an unset variable returns `undefined`, which propagates silently until it causes a crash at an unexpected call site. Feature flags gated on `=== 'true'` string comparisons were spread across 19+ files, making it easy to introduce typos that silently disable features. There was no single place to discover which vars each app required.

Each app and package now exports a typed, validated `env` object from a local `env.ts` file. The schema is validated at process startup with `safeParse`, failing fast with actionable error messages listing every invalid field. Downstream code imports `env.DORKOS_PORT` as a typed `number` rather than parsing strings.

## Where Each env.ts Lives

Each app declares its variables in one `env.ts` (plain zod, ADR 0042) and describes each one in a docs map beside it (`env-docs.ts`, typed against the schema, so a variable with no description fails the typecheck). The reference for each app is **generated** from those two files, and a test fails when the checked-in copy is stale.

| App                                      | Declared in                                         | Reference (generated)                         |
| ---------------------------------------- | --------------------------------------------------- | --------------------------------------------- |
| The DorkOS server and the dorkos command | `apps/server/src/env.ts`, `packages/cli/src/env.ts` | [apps/server/ENV.md](../apps/server/ENV.md)   |
| The dorkos command alone                 | `packages/cli/src/env.ts`                           | [packages/cli/ENV.md](../packages/cli/ENV.md) |
| The DorkOS Community server              | `apps/server/src/services/spaces/config.ts`         | [apps/space/ENV.md](../apps/space/ENV.md)     |
| The desktop app                          | `apps/desktop/src/env.ts`                           | [apps/desktop/ENV.md](../apps/desktop/ENV.md) |
| The web app                              | `apps/client/src/env.ts`                            | [apps/client/ENV.md](../apps/client/ENV.md)   |
| The website                              | `apps/site/src/env.ts`                              | [apps/site/ENV.md](../apps/site/ENV.md)       |

The server and Community images also ship their list as `env-names.json` (DOR-5718), so a deployment can check the names it sets. The longer story behind a variable (why it exists, what it interacts with) lives in a code comment beside its schema field.

## How to Add a New Env Var

1. Add the var to the relevant app's `env.ts` schema with its type, default, and validation constraints.
2. Add to `.env.example` with a comment explaining the var. Use `# VAR=value` format for optional vars, `VAR=value` for required ones. This step is enforced both ways by `apps/server/src/__tests__/env-example-coverage.test.ts`: it walks the server schema and fails on a variable the file does not mention, and on a variable the file mentions that nothing reads any more. A var a person running DorkOS would be no better off knowing about — a harness knob, something the packaging sets — goes in that test's `UNDOCUMENTED_ON_PURPOSE` map with the reason instead.
3. Add to `turbo.json` `globalPassThroughEnv` if it is a runtime var that does not affect cache hash. Add to the task-level `env` array if it is a build-time var (e.g., `VITE_*`, `NEXT_PUBLIC_*`) that should invalidate the cache when changed. Each app's `turbo-env.test.ts` fails on a schema name turbo doesn't let through (DOR-5717); a name that should not pass through (set by the system or a launcher, a credential, a spend switch) goes in that test's `NOT_THROUGH_TURBO` map with the reason instead.
4. Add one line for it to the app's docs map (`env-docs.ts`): what it changes, in plain words, and whether its value is a secret. The typecheck fails until you do. Then regenerate the app's `ENV.md` (and, for the server and Community images, `env-names.json`) with the `-u` command at the top of that file.
5. Access the var via `import { env } from './env'` in server files, or `import { env } from '@/env'` in client files.

## Local test worker limits

On a busy machine, set `VITEST_MAX_WORKERS=2 pnpm verify` to limit each Vitest task to two workers. The same opt-in works with normal Git hooks: `VITEST_MAX_WORKERS=2 git push`. Leave it unset to use the existing defaults, including in CI.

Turbo passes this variable through in strict mode. It changes worker concurrency only: test selection, assertions, timeouts, retry policies, and the normal `-- --run` arguments stay unchanged. It does not enter the task cache hash. Paid-provider keys and their opt-in flags remain excluded from normal verification tasks.

## Boolean Feature Flags

`apps/server/src/env.ts` has three helpers for `'true'`/`'false'` flags. Pick by what "unset" must mean:

| Helper              | Unset means                 | Use for                                                                                              | Example                                  |
| ------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `boolFlag`          | `false`                     | A plain feature switch nobody turned on                                                              | `DORKOS_A2A_ENABLED`                     |
| `boolFlagDefaultOn` | `true` (an empty value too) | A safety or product default an operator may turn off with `'false'`                                  | `DORKOS_MARK_STRANGER_TURNS`             |
| `optionalBoolFlag`  | `undefined`                 | A flag that OVERRIDES a stored setting: unset lets the setting decide, `'false'` beats it (DOR-1738) | `DORKOS_RELAY_ENABLED`, `TUNNEL_ENABLED` |

`DORKOS_TASKS_ENABLED` and `DORKOS_A2A_ENABLED` are `boolFlag`s that also override a setting; the startup code checks `'DORKOS_X' in process.env` (with an inline ESLint disable saying why) because `boolFlag` cannot tell unset from `false`. Prefer `optionalBoolFlag` for a new override.

The base helper:

```ts
const boolFlag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');
```

`z.coerce.boolean()` is explicitly **not** used here. Zod's coerce converts any non-empty string to `true` — including the string `'false'`. This means `DORKOS_TASKS_ENABLED=false` would be interpreted as `true`, which is the opposite of what the user intended.

`z.enum(['true', 'false'])` rejects unexpected values like `'yes'`, `'1'`, or `'enabled'` with a clear validation error, and the `.transform()` produces a TypeScript `boolean`, eliminating all `=== 'true'` string comparisons in downstream code.

## ESLint Rule

A `no-restricted-syntax` rule targeting `MemberExpression[object.name='process'][property.name='env']` is applied to all `.ts` and `.tsx` files. It flags code that accesses `process.env` directly instead of importing from `env.ts`. In the server, the CLI, the desktop app, the client and the site it is an **error** (DOR-5716): each spreads `@dorkos/eslint-config/env-errors` right after its base preset. Every other package keeps it as a warning.

The following files are carved out:

- `**/*.config.ts` — vite/vitest/playwright/drizzle/next configs run in the tool's own process before any application module loads. This one is **repo-wide**, in `packages/eslint-config/base.js` itself (DOR-1785), so no package needs to restate it and no config file needs an inline disable.

  It is spelled `'no-restricted-syntax': 'off'`, which is a blanket exemption, and that is deliberate: the tempting alternative — restating the rule minus the process.env restriction — does **nothing at all**. ESLint keeps a rule's previous options when it is reconfigured with a severity alone, so an empty option list (`['warn']`) inherits the very restriction it was meant to drop. What keeps `'off'` from over-granting is an invariant, recorded in a comment on the rule itself: `no-restricted-syntax` carries exactly one restriction here. **If you add a second one, this carve-out must be rewritten to restate the restrictions it keeps** — leaving it `'off'` would silently exempt every config file from your new rule too.

- Tests (`**/__tests__/**`, `*.test.ts(x)`, `*.spec.ts(x)`) — they stub process.env to drive the code under test. Also repo-wide, in the same block.
- `**/env.ts` — env.ts files read process.env by design.
- `scripts/**` in the CLI, the desktop app and the site — build and release scripts compose the environment of the tools they run.

The last two are granted per package, in that package's own `eslint.config.js`; `apps/server` names a few more files there with a comment each explaining why. Everywhere else, a read that must stay raw (a value set later in the same process, a value deleted once read, an environment handed on to a child) carries its own one-line reason.

For any legitimate `process.env` access outside these carve-outs, add an inline disable comment explaining why:

```ts
// eslint-disable-next-line no-restricted-syntax -- hands the port to the server this process starts
process.env.DORKOS_PORT = String(port);
```

The name is still declared: in the app's `env.ts` when the app reads it, or in its docs map's extra lists when it reads it only through a library or hands it on. `apps/server/src/__tests__/env-names.test.ts` fails on a read of a name declared nowhere, for the server, the space server and the CLI.

## Test Strategy

All schema fields use `.default()` or `.optional()`, so `env.ts` parses successfully with an empty `process.env`. Tests that need non-default values use `vi.stubEnv()` combined with `vi.resetModules()` to force re-evaluation of the module:

```ts
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('DORKOS_PORT', '9999');
});

afterEach(() => {
  vi.unstubAllEnvs();
});
```

`vi.stubEnv()` automatically restores the original value after `vi.unstubAllEnvs()`. `vi.resetModules()` clears the module registry so the dynamic `import('../env.js')` call inside each test re-evaluates the module with the stubbed environment.

## Vite Client Env Vars

The client uses `import.meta.env` rather than `process.env`. Vite strips all non-`VITE_*` vars from the browser bundle at build time, so arbitrary `process.env` vars are not available in client code.

To add a new `VITE_*` var:

1. Name it with the `VITE_` prefix in `.env.example`.
2. Add it to `clientEnvSchema` in `apps/client/src/env.ts`.
3. Add it to the `build` task's `env` array in `turbo.json` — not `globalPassThroughEnv` — because it is a build-time var that affects the cache hash.
4. Access it via `import { env } from '@/env'`.

## Complete Env Var Reference

The generated `ENV.md` files in the table above are the complete reference: every name each app reads, what it does, and whether it is required or a secret. They never show a default or a value; the schema beside each name has those.

Managed sign-in on the website is turned on in stages; how to provision it and check it in production is in the [managed-connections operations guide](./managed-connections-operations.md).
