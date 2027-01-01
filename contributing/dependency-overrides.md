# Dependency Overrides

`pnpm.overrides` in the root `package.json` rewrites the version of a package **anywhere** in the tree, including the specs our own workspace packages declare. That reach is the point, and it is also the hazard: an override that outlives its reason silently pins a dependency, and the next person to bump that dependency will change a spec and watch nothing happen.

`package.json` is strict JSON, so the map cannot carry comments. This page is where each entry's reason lives.

## The two kinds

Every override belongs to exactly one of these, and the map is ordered so the two groups stay visually separate.

**Deliberate pins** — the version is a decision. These stay until the decision changes.

| Override                               | Why                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@anthropic-ai/claude-agent-sdk`       | Runtime SDK. Upgrades go through `contributing/adding-a-runtime.md` and the `upgrading-runtime-dependencies` skill, never a routine bump                                                                                                                                                                                             |
| `@anthropic-ai/sdk`                    | Held in lockstep with the agent SDK above, which peers on it. Every importer must **also** declare it — see below (DOR-1784)                                                                                                                                                                                                         |
| `@modelcontextprotocol/sdk`            | One MCP wire version across server, CLI and the agent SDK; two copies mean two protocol implementations                                                                                                                                                                                                                              |
| `@types/node`                          | The Node line we target (24.x). Never 26.x                                                                                                                                                                                                                                                                                           |
| `lucide-react`, `@vitejs/plugin-react` | Deduped on purpose — two copies of either is a bundle-size and behaviour hazard                                                                                                                                                                                                                                                      |
| `drizzle-orm`                          | Must match the version `@dorkos/db` generates migrations with                                                                                                                                                                                                                                                                        |
| `eslint-plugin-react-hooks`            | Deduped against the copy `eslint-config-next` pulls transitively — without the override pnpm keeps that copy on whatever it last resolved instead of re-resolving to the range `@dorkos/eslint-config` declares, so two lint-time copies drift apart silently. 7.1.x flagged seven real violations in `apps/site`, fixed in DOR-1541 |
| `vite@7`                               | Scoped to the vite-7 consumers only; the apps stay on vite 6                                                                                                                                                                                                                                                                         |
| `@esbuild-kit/core-utils>esbuild`      | Scoped to the one stale consumer that asks for the vulnerable `~0.18.20`. Deliberately **not** a blanket `esbuild` pin — vite 6 needs `^0.25.0` and tsx needs `~0.28.0`, so a single forced version breaks one of them                                                                                                               |
| `jose`                                 | Deduped to keep `@better-auth/core` a single instance. See below (DOR-1538)                                                                                                                                                                                                                                                          |
| `@better-auth/utils`                   | Deduped so `better-auth` (which asks for `0.4.2`) and the `better-call@1.4.0` it pulls in (which asks for `0.5.0`) share one copy; two copies fork `@better-auth/core` the same way `jose` does. Added by #1577. Goes when `better-auth` and `better-call` agree on a range again                                                    |

An exact-version pin rewrites every workspace spec for its package, and Dependabot cannot see it: a group bump moves the manifests and leaves the pin behind, so five manifests claimed `lucide-react 1.47.0` over a lockfile on `1.44.0`. Every manifest that declares a package with an exact pin must declare the pin's version (a caret on the same version is fine), and `scripts/__tests__/dependabot-lockstep-families.test.ts` fails when one does not. Move the pin and the specs in one commit.

### `jose` — why a dedupe pin, and when it goes

`@a2a-js/sdk@1.0` requires `jose@^6.2.3`, against a lockfile that held `6.2.2` for `better-auth`. Both specs are satisfiable, so pnpm did the reasonable thing and kept two copies — but `jose` is a **peer** of `@better-auth/core`, so a second `jose` forked `@better-auth/core@1.6.23` into two peer-resolved instances too.

Two instances of that package are two different `HookEndpointContext` types, and the server typecheck fails with a wall of `better-auth` errors that name neither `jose` nor A2A. The pin collapses both back to one instance by putting every consumer on `^6.2.10`, which is inside `better-auth`'s own range — nothing is being held back.

**Drop it when `better-auth` and `@a2a-js/sdk` agree on a `jose` range on their own** and the tree re-resolves to a single `@better-auth/core` without it. Re-measured when DOR-2036 moved `better-auth` to 1.7.5: without the pin the tree still resolves two `jose` lines (5.10.0 beside 6.2.12), so it stays. To check, remove the entry, reinstall, and run `grep -oE "^  jose@[0-9.]+" pnpm-lock.yaml | sort -u` — a single version means the pin is no longer doing anything. (Each version appears on two lines, once per lockfile section, so count versions and not lines.) `pnpm --filter @dorkos/server typecheck` is the real arbiter: that is what broke (DOR-1538).

This is the shape to recognize, because the error never points at the cause: **a new dependency bumps a transitive package that is somebody else's peer, and an unrelated package's types break.** If a routine upgrade produces type errors in a package you did not touch, look for a duplicated peer in the lockfile before you look at the types.

**Transient security pins** — the only reason is an unpatched advisory reachable through a transitive dependency we do not control. **Drop each one as soon as the dependency that pulls it in ships a version that resolves past it**; `pnpm audit` is the check.

`lodash-es`, `dompurify`, `hono`, `axios`, `fast-uri`, `undici`, `form-data`, `@electron/rebuild>node-gyp` and `app-builder-lib>tar` (see below), `tmp`, `@xmldom/xmldom`, `brace-expansion@1|2|5`, `js-yaml@4`, `fflate@0.4`, `nanoid@5`, `uuid@11`, `linkify-it`, `ip-address`, `qs`, `body-parser`, `@babel/core`, `cross-spawn`, `semver@6|7`, `ws`, `smtp-server>nodemailer` (see below), `es-toolkit`, `http-cache-semantics`, `parse5@8`, `hast-util-raw` and `@types/jsdom>parse5` (see below), `app-builder-lib>minimatch` and `@electron/universal>minimatch` (see below), `katex@0.16|0.17` (see below).

Two shapes worth copying when you add to this group:

- **Per-major scoping.** `brace-expansion@1`, `@2` and `@5` are separate entries because each line has consumers a blanket range would break (`js-yaml@3` had its own entry the same way until `gray-matter`, its only consumer, was removed in DOR-2311). Same for `uuid@11` (the direct `uuid` 13 dependency must not move), and for `fflate@0.4`: a bare `fflate` entry would drag the 0.8.x consumers down to the 0.4 line.
- **Transitive-only.** `uuid@11` pins a transitive copy; the workspace's own `uuid` stays on 13. `ws` is the same shape: server and desktop declare `^8.23.4` themselves, and the override exists only to lift jsdom's copy. `semver@6|7` too: server and shared declare `^7.8.6`, and the two entries lift every transitive copy past the ReDoS fix (GHSA-rfgr-cjwv-66j6: 6.3.2, 7.8.6). That includes runtime copies (`@composio/core`, `conf`, `sharp`, and `electron-updater` inside the desktop app), and it moves `electron-updater` and `app-builder-lib` outside their own `~7.7.3` range, because no patched 7.7.x exists. **Drop** each entry when no consumer's range admits a vulnerable version. The 5.x line already resolves to 5.7.3, the patched version, and has no entry.
- **Outside the pnpm workspace.** The OpenCode test fixture `apps/server/src/services/runtimes/opencode/__tests__/project-plugin-settlement/plugin-dependencies/` is installed with `npm ci`, so the root `cross-spawn` override does not reach it. Its own `package.json` carries an npm `overrides` entry for `cross-spawn ^7.1.2`, because `@opencode-ai/sdk` 1.19.3 pins `cross-spawn` 7.0.6 exactly. **Drop** it when the fixture's `@opencode-ai/sdk` stops pinning a vulnerable `cross-spawn`; relock with `npm install --package-lock-only --ignore-scripts` in that folder.

### `smtp-server>nodemailer`: the test mail server's copy

`smtp-server` (dev only: the fake mail server in the mail tests) pins `nodemailer` exactly, and 3.21.9 pins 10.6.3, which several advisories affect, including the High GHSA-2rr7-3r8j-j22f, GHSA-88gx-fmgj-xx9h and GHSA-ppgq-hq5v-jvjg (all fixed by 10.6.11). The override gives it the same exact version `apps/server` and `apps/space` declare for real mail; move all three together. **Drop** when `smtp-server`'s own pin is 10.6.11 or later.

### `tar` 8 — two scoped pins, not a blanket one

Every `tar` advisory before 8.0.2 is fixed only in the 8 line, and `tar` 8 rewrote its stream API. `tar` reaches us through two desktop build tools, so a blanket `tar` entry would be a lie for one of them:

- **`@electron/rebuild>node-gyp` (`^13.2.0`).** `node-gyp` 12 pipes its header download into `tar.extract()` as a Node stream, which `tar` 8 no longer accepts. `node-gyp` 13.2.0 is the first release that declares `tar ^8.0.2` and calls it the new way, so we move `node-gyp` instead of forcing `tar` under it. `@electron/rebuild` 4.2.1 (latest) still asks for `node-gyp ^12.2.0`; it uses only `parseArgv`, `devDir`, `todo` and `commands`, which 13 keeps. The blanket `undici` pin still gives this `node-gyp` 7.x (it asks for `^8.4.1`); it uses only `Agent`, `EnvHttpProxyAgent`, `RetryAgent` and `fetch`, as 12 did on the same copy. **Drop** when `@electron/rebuild` asks for `node-gyp` 13.2 or later.
- **`app-builder-lib>tar` (`^8.0.2`).** `app-builder-lib` 26.x asks for `tar ^7.5.7`, but calls only `create({ file, portable, cwd, prefix })` and `extract({ file, cwd, strip })`, both unchanged in 8. **Drop** when `app-builder-lib`'s own range floors at `tar ^8.0.2` or above. The `electron-builder` 27 alphas ask for `^8.0.0`, which still admits the vulnerable 8.0.0 and 8.0.1, so that alone is not enough.

To re-check either: every line `grep -nE "^  tar@" pnpm-lock.yaml` prints (one in `packages`, one in `snapshots`) must be 8.0.2 or later.

### `parse5`, `minimatch` and `katex` — lines with no patched release

Each of these advisories is fixed only in a newer line, so the older line's consumers are moved up on purpose (DOR-5771):

- **`parse5` 7 (GHSA-wp8c-jm64-5g84, fixed in 8.1.1).** `parse5@8` lifts the 8 line in place. The 7 line had two consumers. `hast-util-raw` 9.2.2 is the first release that asks for `parse5 ^8.1.0`, so we move `hast-util-raw` rather than force `parse5` under 9.1. `@types/jsdom` 27 asks for `parse5 ^7` for types only, while the `jsdom` it describes already runs on 8; `@types/jsdom>parse5` gives it 8. **Drop** `hast-util-raw` when every consumer asks for 9.2 or later, and `@types/jsdom>parse5` when the server moves to `@types/jsdom` 28 or later.
- **`minimatch` 9 and 10 (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4, fixed in 11.0.8).** Neither line has a patched release, and 11 is not a drop-in: it removes `makeRe` and `AST`, and a blanket `minimatch@10` entry made ESLint 10.11's config matching skip files (`check-max-lines` reported 25 files as gone). So only the two desktop packaging tools are moved, scoped by parent. `app-builder-lib` 26 uses `new Minimatch(p, { dot: true })`, `.negate` and `.match(path, partial)`, and `@electron/universal` 2 calls `minimatch(file, pattern, { matchBase: true })`, all unchanged in 11. The lint chain (`eslint` 10.11, `@eslint/config-array` 0.23.5, `@typescript-eslint/typescript-estree` 8.71, and `eslint-plugin-import-x` 4.17, which already admits 11 but shares the chain's copy) leaves the 10 line by moving itself: `eslint` 10.17 and `typescript-eslint` 8.77 already ask for 11. **Drop** each entry when its parent's own range asks for 11 (`app-builder-lib` still asks for `^10.2.5`).
- **`katex` 0.16 and 0.17 (GHSA-238p-pmpm-9mq7, fixed in 0.18.2).** `micromark-extension-math` 3.1 (latest) asks for `^0.16.0` and `blintz` 0.8 (latest) for `^0.17.0`. `mermaid` and `@milkdown/crepe` already run 0.18 in the same client, and the moved consumers call only `render` and `renderToString`. **Drop** when both ask for 0.18.2 or later.

Re-check: `grep -oE "^  (parse5|minimatch|katex)@[0-9][^:( ']*" pnpm-lock.yaml | sort -uV` lists no vulnerable line except `minimatch@10.2.6`, the lint chain above, until `eslint` and `typescript-eslint` move.

## Version holds that are not overrides

Not every deliberate hold belongs in the override map. When the repo declares the package directly in every place it is used, an **exact spec in each declaring `package.json`** does the same job and is visible where a person actually looks — the file they are editing when they bump it.

### `better-auth` family — exact, and moved together

`better-auth`, `@better-auth/api-key`, `@better-auth/core` and `@better-fetch/fetch` are declared exact in `apps/server`, `apps/site` and `packages/cli` (`apps/space` declares `better-auth` alone, at the same version), and they only ever move as one.

**Why together.** `better-auth` depends on `@better-auth/core` at an exact version, while `@better-auth/api-key` takes core as a `^` peer and `@better-fetch/fetch` is a peer of core. Moving any one of them alone mints a second `@better-auth/core`, the api-key plugin stops being assignable to `BetterAuthPlugin`, and every plugin endpoint (`verifyApiKey`, `createApiKey`, `listUsers`) vanishes from the inferred API across server, site and cli. That was PR #1977. Dependabot's one catch-all group moves all four in one PR, which is why `.github/dependabot.yml` needs no entry for them; #1977 only happened because `better-auth` itself was being ignored.

**Why exact and not an override.** An override duplicating a spec the repo already declares is the redundancy rule 2 below warns about. Add one only if `better-auth` ever arrives transitively, through a dependency we do not declare.

**History worth knowing before the next bump.**

- 1.7.1 broke CLI auth at runtime, which no typecheck catches: `dorkos computer password set` (then `dorkos auth enable`) exited 1, and a fresh credential signed in as `INVALID_EMAIL_OR_PASSWORD`.
- 1.6.24 to 1.6.30 pulled `better-call@1.4.0`, which forked `@better-auth/utils` (the override above).
- 1.7.0 to 1.7.2 keyed accounts by a new required `account.issuer`; migration `0087` (server) and `0010` (site) added it. 1.7.3 went back to the 1.6 shape and never writes it, so every sign-up failed on the NOT NULL column (DOR-2036). Server migration `0112` drops the column and its unique index. The site's control-plane migration `0001` only relaxes it, because Vercel migrates while the previous deployment still serves and still writes `issuer`; dropping the column there is the next release's job. Both migrations restate the lost uniqueness as `account_provider_accountId_unique` on `(provider_id, account_id)`: Better Auth links accounts check-then-insert, and a duplicate identity makes every later lookup of it throw.
- **Rolling the site back to 1.7.2** needs a backfill first. 1.7.2 looks accounts up by `issuer`, so anyone who signed up under 1.7.5 (a NULL `issuer`) could not sign in. Run this, the same mapping migration `0010` used, before the old build serves traffic:

  ```sql
  UPDATE "account" SET "issuer" = CASE "provider_id"
      WHEN 'credential' THEN 'local:credential'
      WHEN 'github' THEN 'local:oauth:github'
      WHEN 'google' THEN 'https://accounts.google.com'
    END
  WHERE "issuer" IS NULL;
  ```

  A local DorkOS server cannot be rolled back past `0112` at all: the column is gone, and an older build's migrations do not put it back.

- From 1.7.3 the instance type inferred from the options literal is too big for the compiler to write, which is TS7056 at `createAuth`. `apps/server/src/services/core/auth/index.ts` names it from an explicit `AuthOptions` type instead; a new plugin goes in both places.

**Re-test after moving the family:**

```bash
rm pnpm-lock.yaml && pnpm install            # fresh resolution, nothing held by the lockfile
find node_modules/.pnpm -maxdepth 1 \
  \( -name '@better-auth+core@*' -o -name '@better-auth+utils@*' \) \
  | sed 's|.*/||' | sort -u                  # must print exactly one of each
git show HEAD:pnpm-lock.yaml > pnpm-lock.yaml && pnpm install   # restore (git checkout is blocked)
```

Then the runtime half, which the typecheck does not cover:

```bash
pnpm vitest run apps/server/src/services/core/auth/__tests__/auth.integration.test.ts
DORK_HOME=$(mktemp -d) node packages/cli/dist/bin/cli.js computer password set --email you@example.test --password correct-horse-battery-staple
```

`computer password set` must exit 0 and the integration test's sign-up, sign-in and `get-session` chain must pass.

### `@a2a-js/sdk` — pinned exact (DOR-1549)

`packages/a2a-gateway` declares `@a2a-js/sdk` exactly — `"1.3.0"` today, no caret. Protocol SDK, and 1.0 is a ground-up rewrite: a pinned version here is a verified claim about what goes on the wire, not a range (DOR-1549, PR #1293).

The A2A gateway does not merely call this SDK — it **is** the SDK's wire behavior: the protobuf-derived types the cards serialize through, the v0.3 compat layer that keeps older peers working, and the request handler every external agent talks to. All of it moved wholesale in 1.0, so a caret would take an unreviewed patch of a brand-new implementation directly into the protocol DorkOS speaks to other people's agents, and the first sign of trouble would be a peer that stopped understanding us.

Runtime SDKs are pinned for the same reason and bumped by the same discipline — `contributing/adding-a-runtime.md`, "Bumping a pinned SDK": confirm the target is a stable release, diff the types the adapter imports, recompile, run the suites.

**Drop condition:** none. This is not a workaround waiting on an upstream fix. Revisit it at the next deliberate SDK bump, which re-verifies the claim and moves the pin.

**1.2.1 was skipped (DOR-2641).** It answered every v1.0 JSON-RPC call (`SendMessage`, `GetTask`, `ListTasks`) with `-32601` method not found, failing 10 of the 15 tests in `packages/a2a-gateway/src/__tests__/a2a-v1-wire.integration.test.ts` (#2364). 1.3.0 passes all 154 gateway tests, so the pin moved straight from 1.2.0 to 1.3.0 (DOR-5770) and the version-scoped Dependabot ignore is gone. To re-test a later release: set the spec in `packages/a2a-gateway/package.json`, run `pnpm install`, then `pnpm vitest run packages/a2a-gateway`.

### `turbo` — held exact at 2.10.13 (DOR-2645)

The root `package.json` declares `turbo` exactly, `"2.10.13"`, with no caret. A caret is not enough to hold it: `^2.10.13` re-resolves to the newest 2.x on the next `pnpm install`.

**What breaks.** Turbo 2.11 writes a block of its own guidance (`<!-- BEGIN:turborepo-agent-rules -->`) into `AGENTS.md` whenever it thinks an AI agent ran it, and puts it back if anyone removes it. Nearly every turbo run in this repo comes from an agent, so each one would leave `AGENTS.md` modified in its worktree, and the change would end up in somebody's commit. It showed up while the weekly group bump in #2364 (2.10.13 to 2.11.4) was being taken over in #2429: the pre-commit hook's turbo run added the block during a rebase.

**Why not a 2.11 release with the block deleted.** Turbo puts it back on the next run. The only off switch is turbo's own `"agentGuidance": false` setting in `turbo.json`, and per that setting's documentation it does not remove a block that is already there.

**Drop condition:** add `"agentGuidance": false` to the root `turbo.json`. Editing `turbo.json` is a CI pipeline change, so it needs its ledger entry in `ci/ledger/`. Then move `turbo` to the current 2.x, check that a turbo run leaves `AGENTS.md` unchanged (`git status --short AGENTS.md` prints nothing), and remove the version-scoped ignore in `.github/dependabot.yml`. Tracked in DOR-2645.

### `grammy` — held exact at 1.46.0 (DOR-5770)

`packages/relay` declares `grammy` exactly, `"1.46.0"`. A caret would re-resolve to 1.48 on the next fresh install.

**What breaks.** From 1.47.0 (via `@grammyjs/types`), the bot's own `User.username` is optional. Two call sites in `packages/relay/src/adapters/telegram/` assume it is a string: `inbound.ts` (`addressesBot` builds `@${me.username.toLowerCase()}`) and `telegram-adapter.ts` (`getMe()` returns `username: string`). Both fail `tsc` with TS18048 and TS2322, which took down every build job of the routine bump in #6131.

**Why not 1.47.** It has the same type change; 1.47.0 and 1.48.0 shipped the same day.

**Drop condition:** decide what a bot with no username means for both call sites (a bot account always has one in practice, so narrow with a clear error rather than an empty handle), move `grammy` to the current 1.x with a caret, and remove the version-scoped ignore in `.github/dependabot.yml`. Re-test: `pnpm --filter @dorkos/relay build` and `pnpm vitest run packages/relay/src/adapters/telegram`.

## Before you add one

1. **Bump the direct dependency first.** An override is what you reach for when no reachable direct bump clears the finding.
2. **Check nothing already covers it.** A redundant override is worse than none — `electron-builder` already pins `app-builder-lib` and `builder-util-runtime` as exact direct dependencies, so pinning those again only fights the next bump (DOR-1526).
3. **Keep the override at or above every declared spec.** A stale override masks the specs it rewrites: `ws: ^8.21.0` held the tree at 8.21.0 while `apps/server` and `packages/cli` declared `^8.21.3` (DOR-1526). Nothing warns about this — the declared range simply stops meaning anything.

## What overrides cannot do

**Overrides do not reach auto-installed peer dependencies,** and pnpm resolves those to _latest_ rather than to the peer range. When a package's peer is not declared by any importer, pnpm installs it on its own and no override redirects it.

The fix is to declare the peer explicitly in the importer that needs it. Two in this repo exist for exactly that reason:

- `packages/icons` declares `react` as a devDependency. Its React peer stranded on 19.2.7 while the apps moved to 19.2.8, loading two React copies.
- `apps/desktop` declares `electron-builder-squirrel-windows`. `app-builder-lib` declares it as an exact, non-optional peer, and the auto-installed copy drifted out of lockstep with the rest of the electron-builder family.
- `apps/desktop` declares `@anthropic-ai/sdk`. See below (DOR-1784).

A scoped override does not rescue this. `a>b` selectors match a **subset** of the edges a bare `b` override already matches, so if the bare form did not reach a peer, no narrower spelling will. Declaring it in the importer is the only mechanism.

### `@anthropic-ai/sdk` — why all three importers declare it (DOR-1784)

`@anthropic-ai/claude-agent-sdk` peers on `@anthropic-ai/sdk` (`>=0.93.0`, unchanged since 0.3.168, when it stopped bundling it). The override exists for exactly one reason, in the words of the spec that added it: **"to keep one resolved version."** For a long time it did.

`apps/server` and `packages/cli` were given direct declarations at that time; **`apps/desktop` was not**, so its copy stayed an auto-installed peer. That was invisible while the tree held one version — and then PR #1407, a Dependabot group bump, put a second one in:

- It moved the `apps/server` and `packages/cli` specs to `^0.122.0`. The override **masked** both, exactly as rule 3 above warns — the tree stayed on 0.120.0 and the declared range meant nothing.
- `apps/desktop` had no spec to mask. Its auto-installed peer resolved to 0.122.0 on its own, and the lockfile carried two `@anthropic-ai/sdk` entries until DOR-1784.

The fix is the one this section already prescribes twice: `apps/desktop` declares it, all three declare it **exactly** at `0.120.0` (matching how they declare the agent SDK itself), and the specs now tell the truth.

**Why 0.120.0 and not 0.122.0.** The peer range admits both, so nothing forces the choice — which is precisely why it is a deliberate pin rather than a floor. 0.120.0 is what every code path in this repo has actually run and been tested against since DOR-1526; 0.122.0 has never executed anywhere, only sat in the desktop's node_modules. Moving it is a runtime-SDK bump governed by the `upgrading-runtime-dependencies` skill, in lockstep with the agent SDK it companions — not something a dedup inherits from an unreviewed group PR.

**Why the override stays, given rule 2.** Rule 2's warning is about an override that duplicates a declared spec and thereby **hides** it — which is precisely what happened here — and this one can no longer hide anything, because the parity test below now fails the moment the override and the three manifests disagree; it is kept for the one case the manifests cannot cover, a transitive arrival from a package we do not declare, which is the condition the `better-auth` family section above names as the reason to have an override at all. (Dropping it was measured, not assumed: with the entry removed the tree still resolves a single 0.120.0 today, because the agent SDK's peer is the only edge — so this is a deliberate belt, not a load-bearing pin.)

**The guard.** Two assertions in `scripts/__tests__/dependabot-lockstep-families.test.ts` cover this, because one is not enough:

- `@anthropic-ai/sdk` is now its own single-member family, so the version-parity test fails if any manifest **or the override** drifts off the shared version. It is a separate family from `@anthropic-ai/claude-agent-sdk` — held in lockstep with it, but on its own version line, so the two cannot share a parity assertion.
- Parity alone is blind to the shape that actually caused this: a manifest declaring **nothing**. Comparing versions across the manifests that declare a package says nothing about one that does not, so a separate assertion requires every manifest depending on `@anthropic-ai/claude-agent-sdk` to declare the `@anthropic-ai/sdk` peer as well. Deleting `apps/desktop`'s declaration — the exact pre-fix state — passes every other assertion in the file.

`.github/dependabot.yml` now ignores it too; the old `@anthropic-ai/claude-agent-sdk*` pattern never matched it.

## Related

- `contributing/desktop-app-development.md` — the electron-builder family
- `contributing/adding-a-runtime.md` — runtime SDK upgrades
