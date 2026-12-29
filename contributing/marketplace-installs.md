# Marketplace Installs

The install machinery for the DorkOS Marketplace — how `dorkos install` turns a package name into files on disk, how rollback works when something breaks, and how to add a new install flow without violating the contract every other flow relies on.

**See also:** [`contributing/external-agent-marketplace-access.md`](external-agent-marketplace-access.md) — how external AI agents (Claude Code, Cursor, Codex) connect to the DorkOS marketplace MCP server and drive the install flow remotely.

Pair this guide with:

- [`specs/marketplace-02-install/02-specification.md`](../specs/marketplace-02-install/02-specification.md) — the authoritative spec. If this guide and the spec disagree, the spec wins and this file needs a patch.
- [`contributing/architecture.md`](architecture.md) — the broader DorkOS hexagonal architecture.
- [ADR-0304](../decisions/0304-file-scoped-rollback-for-marketplace-installs.md): why every flow runs through the file-scoped `runTransaction` (supersedes ADR-0231's git backup-branch rollback).
- [ADR-0232](../decisions/0232-content-addressable-marketplace-cache-with-ttl.md) — why `marketplace.json` has a TTL and cloned packages do not.
- [ADR-0233](../decisions/0233-marketplace-update-is-advisory-by-default.md) — why `dorkos update` never mutates disk without `--apply`.
- [ADR-0305](../decisions/0305-per-cwd-plugin-activation-for-project-scoped-installs.md): the original per-cwd SDK activation for scoped installs; its mechanism is superseded by harness projection ([ADR 260706-192819](../decisions/260706-192819-harness-native-plugin-delivery.md), see section 16).
- [ADR-0306](../decisions/0306-one-entry-per-installation-cross-scope-installed-api.md) — why the installed API returns one entry per installation across scopes (see section 16).

## 1. Overview

A marketplace install turns a short identifier (`code-review-suite@dorkos-community`) into a working installation on disk. The pipeline is deterministic, atomic, and observable: the same seven steps run for every package type, and any failure along the way leaves zero residue.

The five supported package types are `plugin`, `agent`, `skill-pack`, `adapter`, and `shape`. Each has its own destination rules and activation hook, but they all share the same orchestrator, the same transaction engine, the same permission preview, the same conflict detector, and the same cache layer. If you want to add a sixth type, you write one flow file and plug it into the dispatch switch — everything else is already wired (see section 9).

Marketplace browsing and installation are implemented in the app, and the website has a separate discovery surface. This guide covers the local operational core; see [the system map](system-architecture.md#marketplace-discovery-and-delivery) for how the pieces connect.

### Key invariants

1. **Nothing touches disk before the permission preview is built.** The user always sees what will change before it changes.
2. **Every flow runs through `runTransaction`.** Failures clean up the staging directory unconditionally. When the install target already exists, it is moved aside to a sibling backup before activation and restored if activation fails, so a failed reinstall never leaves a half-overwritten directory.
3. **Activation is a single mutating operation per flow** — typically an atomic `fs.rename` via the `atomicMove` helper. Anything that can't be expressed as one atomic move either uses compensating actions (adapters) or lives in a follow-up step that is itself idempotent (extension enable, agent scaffolding).
4. **The orchestrator performs no I/O of its own.** Every collaborator is injected, which keeps `MarketplaceInstaller` unit-testable without touching the network or the filesystem.
5. **One telemetry event per terminal state.** Success, validation failure, conflict gate, and flow failure all emit exactly one `reportInstallEvent` call.
6. **DorkOS removes or replaces only the files it can prove the install put there, unchanged (DOR-2245).** Every install records its files and their hashes in `.dork/installed-files.json`. Everything else in an install root belongs to the person or their agent, survives update, reinstall and a plain uninstall, and is removed only by `--purge`. A person's file is never moved out of its own directory. See §5.2.
7. **Nothing a package controls is read or unpacked without a limit (DOR-2319, DOR-2321).** Package text files are read through `@dorkos/shared/bounded-read` (1 MB each, catalogs 5 MB), never through a symbolic link inside a package. A whole package is held to `PACKAGE_SIZE_LIMITS` in `@dorkos/marketplace/package-size` (250 MB, 20,000 files and folders, 50 MB per file): the validator checks it first, and `stagePackageContents` checks it again before copying. A git download is held to `CLONE_SIZE_LIMITS` (1 GB, 100,000 files and folders): its `.git` and the disk's free space are watched while every fetch and the checkout run, and git's whole process tree (its process group on POSIX, `taskkill /T` on Windows) is stopped past the byte limit; `git ls-tree -r -t` is streamed before the checkout and stopped past the entry limit; every file is sized before the checkout, counted once per place it appears (`-l` when the files are already downloaded; on the blobless path the files are fetched in batches under the watch and sized with `git cat-file --batch-check`, with `GIT_NO_LAZY_FETCH=1`); and the checked-out tree is measured before anything reads it. A failed fetch always leaves its destination empty. A local source is copied with its `node_modules`, so the size error says how much of the tree is there.

## 2. Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│                       dorkos install CLI                          │
└──────────────────────────────────────────────────────────────────┘
                                │
                                ▼
┌──────────────────────────────────────────────────────────────────┐
│                  POST /api/marketplace/install                    │
└──────────────────────────────────────────────────────────────────┘
                                │
                                ▼
┌──────────────────────────────────────────────────────────────────┐
│                       MarketplaceInstaller                        │
│   1. Resolve package source (marketplace name → git URL)          │
│   2. Cache check / clone via template-downloader                  │
│   3. Validate package via @dorkos/marketplace/package-validator   │
│   4. Build PermissionPreview                                      │
│   5. Confirm with user (CLI) / return preview (HTTP)              │
│   6. Stage installation in temp directory                         │
│   7. Detect conflicts                                             │
│   8. Activate (atomic rename, register, notify)                   │
│   9. Cleanup or rollback                                          │
└──────────────────────────────────────────────────────────────────┘
                │              │              │              │
                ▼              ▼              ▼              ▼
        PluginFlow      AgentFlow      SkillPackFlow    AdapterFlow
                │              │              │              │
                └──────────┬───┴──────────────┴──────────────┘
                           ▼
              ┌──────────────────────┐
              │  Existing Services    │
              │  (extension-manager,  │
              │   task-reconciler,    │
              │   adapter-manager,    │
              │   mesh-core)          │
              └──────────────────────┘
```

The CLI is a thin HTTP client — every install path funnels through the same HTTP route into the same `MarketplaceInstaller` instance. There is no second implementation for the CLI. This keeps the behaviour identical whether the user is typing commands into a terminal or clicking through the marketplace extension UI.

## 3. Service module layout

All marketplace install code lives under `apps/server/src/services/marketplace/`:

```
apps/server/src/services/marketplace/
├── installer/
│   ├── marketplace-installer.ts # The public orchestrator: preview, install, update, resolveLatest
│   ├── staging.ts               # PackageStager: resolve → fetch → validate; assertInstallable
│   ├── install-dispatch.ts      # InstallDispatcher: gates, flow dispatch, telemetry
│   ├── update.ts                # InstallUpdater: the uninstall → reinstall round trip
│   ├── metadata.ts              # What an install records about itself
│   └── errors.ts                # InvalidPackageError, ConflictError, DisclosureChangedError
├── sources/                     # marketplaces.json CRUD, listings, URL and write policy
├── cache/                       # Marketplace cache with TTL; package-cache retention
├── preview/                     # Permission preview, disclosed effects, conflict detection
├── consent/                     # Global-plugin consent and held-back packages
├── telemetry/                   # Install events, install counts, updated-at
├── recovery/                    # Crash recovery and the backup janitor
├── dev-links/                   # Dev links (DOR-2696): run a package from a folder; registry, service, consent
├── package-resolver.ts          # name@source → resolved source descriptor
├── package-fetcher.ts           # Verified git fetch through the cache + marketplace.json fetch
├── transaction.ts               # Stage → activate → cleanup/rollback engine
├── installed-scanner.ts         # What is installed, in every scope
├── installed-metadata.ts        # The install metadata sidecar
├── errors.ts, types.ts          # Shared errors and types (InstallRequest, PermissionPreview, ...)
├── source-resolvers/
│   ├── git.ts                   # github, url and git-subdir: one fetch
│   ├── relative-path.ts         # A path inside a local marketplace
│   └── npm.ts                   # Not supported yet (throws)
├── lib/                         # Shared machinery: git, npm, integrity, …
│   └── records/                 # installed-files (the record), tree-scan, carry-plan, carry-over, …
├── flows/                       # install-{plugin,agent,skill-pack,adapter,shape}, update
│   └── uninstall/               # uninstall (the flow), locate, side-effects, support (types)
├── __tests__/                   # Cross-cutting and integration suites; each folder has its own
└── fixtures/
    └── (sample packages used by integration tests)
```

The HTTP surface is capabilities the mount serves, in `apps/server/src/services/marketplace/doors/` (DOR-4978): one file per write (`marketplace-install-capability.ts`, `marketplace-uninstall-capability.ts`, `marketplace-apply-updates-capability.ts`, `marketplace-create-dev-link-capability.ts`, `marketplace-preview-capability.ts`), the reads in `marketplace-read-capabilities.ts` and the rest in `marketplace-door-capabilities.ts`. A write a person and an agent answer differently says so with `callerSplit`; its card and its refusals are beside it. While the marketplace is off, `routes/marketplace-off.ts` answers every call. The CLI subcommands live at `packages/cli/src/commands/{install,uninstall,update,marketplace-*,cache-*}.ts`. `marketplace-link.ts` and `marketplace-unlink.ts` drive the `/dev-links` routes (DOR-2696): `link` sends the folder's real path to `/dev-links/previews`, asks, then posts `/dev-links` with `via: 'terminal'`; an agent (whose `X-DorkOS-Agent` header the API client always sends) skips the local question and gets the 202 approval card, and the printed retry repeats the folder, `--project` and `--replace-installed` because the approval is bound to all three. `dorkos doctor` reads the dev-link registry straight from disk (`checkDevLinks`); `GET /api/health/deep` returns the same verdict (`judgeDevLinks` in `@dorkos/shared/marketplace-schemas`) without folder or project paths.

## 4. The install flows

Every flow implements the same `install(packagePath, manifest, opts)` method and wraps its work inside `runTransaction`, passing the install `target` so the engine can back it up and restore it on failure. They differ only in destination rules and what gets compiled or registered during activation.

### Plugin flow (`flows/install-plugin.ts`)

Destination: `${dorkHome}/plugins/<name>/` (global) or `${projectPath}/.dork/plugins/<name>/` (project-local).

1. **Stage** — Copy the package contents into the staging directory. Walk `.dork/extensions/*/extension.json` and compile each extension via `ExtensionCompiler.compile()`. Any compile failure throws, which drops the staging dir before `activate` runs.
2. **Activate** — `atomicMove(stagingDir, installRoot)`. Re-walk the installed extensions and call `extensionManager.enable(id)` for each. Tasks and skills are picked up automatically by `task-file-watcher` and Claude Code respectively — there is no explicit registration step.

Passes `target: installRoot`. If `enable` throws after the move lands, the engine removes the partial target and restores the previous installation.

For a **project-scoped** plugin, a follow-up step projects its commands, skills, and hooks to every harness the project uses (including Claude Code) as native files, so the external `claude` CLI and DorkOS sessions see the same plugin. That is the Harness Sync engine's job, not the transaction's: see [harness-sync.md](harness-sync.md) §4 and [ADR 260706-192819](../decisions/260706-192819-harness-native-plugin-delivery.md). It runs via GAP-4 auto-projection (`services/harness/auto-project.ts`) after every successful install, uninstall and applied update, whichever surface drove it: the HTTP routes (`services/marketplace/doors/`) and the `marketplace_install` / `marketplace_uninstall` / `marketplace_update` MCP tools (`services/marketplace-mcp/tool-{install,uninstall,update}.ts`). Both receive the same `onPluginsChanged` notifier, built once in `apps/server/src/index.ts`, which also refreshes the Claude runtime's plugin list for that cwd. It is a required dependency on `MarketplaceMcpDeps`, so a new surface that mutates installs cannot be wired without it. It fires only after the mutation succeeds (never on a pending confirmation, a decline or an error), with `{ projectPath, packageName, action }`, where `packageName` is the resolved manifest name and `projectPath` is the caller's own spelling rather than the canonical path the mutation used, because listeners match it against project paths spelled the way the person picked them (DOR-711); both surfaces send the same spelling. It is fire-and-forget: the notifier built in `index.ts` catches its own failures, and each surface also logs a notifier that throws and still reports the mutation as succeeded (DOR-2057).

### Agent flow (`flows/install-agent.ts`)

Destination: `${dorkHome}/agents/<name>/` (global) or `${projectPath}` used directly (project-local).

1. **Stage** — Copy the package contents (template files) into the staging directory. Apply `manifest.agentDefaults` if present.
2. **Activate** — `atomicMove(stagingDir, targetDir)`. Delegate to the existing `createAgentWorkspace()` pipeline with `skipTemplateDownload: true` to scaffold `.dork/agent.json`, `SOUL.md`, and `NOPE.md`. Mesh registration happens implicitly via the mesh-core reconciler — this flow never registers directly.

Passes `target: targetDir`. A failed scaffold restores the previous agent directory (or removes the partial one on a fresh install).

### Skill-pack flow (`flows/install-skill-pack.ts`)

Destination: same as plugin — `${dorkHome}/plugins/<name>/` or `${projectPath}/.dork/plugins/<name>/`.

1. **Stage** — Copy the package contents. Re-validate every `SKILL.md` via `@dorkos/skills` (the package validator already ran upstream, but the re-verification catches any mid-install corruption).
2. **Activate** — `atomicMove(stagingDir, installRoot)`. Skills are picked up by Claude Code on next discovery; tasks by `task-file-watcher`. No explicit registration.

Passes `target: installRoot`. A reinstall over an existing pack restores the prior version if activation fails.

### Adapter flow (`flows/install-adapter.ts`)

Destination: `${dorkHome}/plugins/<name>/` (global only — adapters are never project-local in v1, because the relay's `relay-adapters.json` registry has no per-project dimension). A request that carries a `projectPath` still installs globally, but the result's `warnings` carries `ADAPTER_PROJECT_PATH_IGNORED_WARNING` so the caller's scope choice is not silently discarded (DOR-1776) — the same contract the Shape flow's `SHAPE_PROJECT_PATH_IGNORED_WARNING` has (DOR-386). A global-only flow must warn, never ignore in silence.

1. **Stage** — Copy the package contents into the staging directory.
2. **Activate** — `atomicMove(stagingDir, installPath)`. Call `adapterManager.addAdapter({...})` with the new entry. If registration throws, run a compensating `removeAdapter` call.

Passes `target: installPath`. The engine restores the previous package contents if activation fails; the `relay-adapters.json` mutation is undone separately by the compensating `removeAdapter` call, because a filesystem restore cannot reach the adapter config file.

### Uninstall flow (`flows/uninstall/`)

Removes a previously installed package by name. Plugin/skill-pack/adapter packages live under `plugins/<name>/`; agent packages under `agents/<name>/`; shape packages under `shapes/<name>/` — under either scope root, the global `${dorkHome}` or a project's own `${projectPath}/.dork`. The probe walks the project's roots first (a project install shadows a same-named global one), then the global roots, and both halves come from `installRootsUnder()` so the probe can never miss a root an install flow writes to. Probing the project scope for `plugins/` alone is what left every project-scoped agent installable but not removable (DOR-994).

**In place, and only the package's files (DOR-2245).** Uninstall no longer moves the install root anywhere. It moves only the files the installed-files record proves are the package's (listed, reached through real directories, unchanged bytes), plus installer-owned paths (`node_modules`, the npm lockfile, `install-metadata.json`), into a same-filesystem sibling `<root>.dorkos-uninstall-<createdAt>-<owner>-<uuid>` (`lib/records/uninstall-journal.ts`). Each move is journaled before it happens, and the package's manifest files move last. The side effects run from inputs read off the live root first, so an extension whose files the person edited is still disabled. Anything written into the sibling in the meantime is moved back. Then a `committed` phase is written, the sibling is deleted, and the record is pruned to what the person kept (`uninstalledAt` set). A failure before the commit puts every move back, manifest files first. A root that holds only kept files has no package manifest, so it counts as not installed anywhere (`hasPackageIdentity`), and an untouched package leaves no folder at all. `purge: true` removes the whole root once the uninstall commits. **An agent package** leaves the team as the last side effect: `agent.json` is parked as `.dork/uninstalled-agent.json`, then Mesh unregisters it (the full cascade: rooms, paused schedules, task roots, sign-ins, tokens, community enrollments, connection access). A reinstall of the same package restores the parked identity, but nothing the cascade removed. An update's uninstall half passes `replacing: true`, which skips this and keeps an active Shape active. Before that half runs, an update stages the new version and runs every refusal that depends only on its content (`assertInstallable` in `installer/staging.ts`: schedules croner rejects, a `SKILL.md` the parser rejects) plus the disclosure check, so a version that can never install leaves the old one installed. A failure the content cannot predict (npm, the disk, an extension compiled against its npm dependencies) still leaves the package uninstalled, with the person's files and the pruned record in place for a retry. A **linked install** (a symlink to a working copy) is removed by removing the link.

### Update flow (`flows/update.ts`)

Advisory by default. See [ADR-0233](../decisions/0233-marketplace-update-is-advisory-by-default.md) for the full rationale.

The question it answers is "what would installing this package right now give me?", read by Claude Code's own version rule ([ADR 260923-122615](../decisions/260923-122615-package-version-resolved-like-an-install.md)). A package's version is, in order: the `version` it declares (`plugin.json`, else `.dork/manifest.json`, via `readDeclaredVersion`), else its marketplace entry's `version`, else the commit it was fetched at (`resolvePackageVersion` in `@dorkos/marketplace`). Our own marketplace sets no entry `version`, so the entry step is for third-party marketplaces.

1. **Take the installations from one scan.** The flow does not walk install roots itself. It checks `InstallationRecord`s from the installed scanner's `scanInstallationRecords(dorkHome, view)`, the same walk the Installed list is a view of. The view is `{ agents }` (every scope: global, then each registered agent's project, one record per installation) or `{ projectPath }` (that project's merged view, where a project install shadows a global one in the same root). Each record carries the listing's `InstalledPackage`, the install root it was found in, the declared version (`readDeclaredVersion`), and the `.dork/install-metadata.json` sidecar with `commitSha`, `entryVersion` and `sourceKey`. The identity read never gates on validity, so Claude-Code-only installs and installs whose version files disagree are checked too.
2. **Find where it would be reinstalled from.** A direct install (`name@url`, `github:`; no `installedFrom`) is checked against its own recorded source. Anything else searches marketplaces: `installedFrom` first if enabled, then every enabled source. The MATCHED source's name is what the installer receives, never `installedFrom` blindly.
3. **Ask the installer** (`MarketplaceInstaller.resolveLatest`). It reuses the install pipeline (resolve → stage into the SHA-keyed cache → `validatePackage`), with one short-circuit: when **all three** of these equal what the install recorded, the package is `unchanged` and nothing is staged or cloned:
   - the same `sourceKey` (clone URL, subpath, effective ref, normalized by `sourceKeyOf`);
   - the same marketplace entry `version` (both absent counts as the same);
   - the same commit, from a memoized `git ls-remote` of the key's ref. A ref that is already a full 40-hex SHA is its own commit, with no `ls-remote`.

   A sidecar with no `sourceKey` (written before it existed) never short-circuits. A staged version that fails validation (`VERSION_MISMATCH` included) is `unresolved`: a version DorkOS would refuse to install is never offered. `resolveLatest` never throws; any error, a refused address included, becomes `unresolved` with its message.

4. **Compare** and return one check per package with a `status`:
   - `update-available` when both sides are semver and the latest is strictly newer, or when they differ and either side is a commit or not semver;
   - `current` when equal, or when the marketplace is on an older version (with a `rollback` note: a downgrade is never offered as an update);
   - `unknown`, with a `note` saying why: the source could not be reached, no enabled marketplace lists the package, the new version can't be installed, the install records no version at all, or a named package is not installed in this scope.

   Nothing is dropped, and an `unknown` check is never reported as current. `hasUpdate` is kept and always equals `status === 'update-available'`.

5. **Only through `UpdateFlow.applyPlan(plan, approved)`**, and only the installations `approved` names, each held to the disclosure it maps to (DOR-2306: there is no unbound apply, and `approved` is required), reinstall each `update-available` installation through the injected `InstallerLike.update()`, **in the scope the installation was found in**: its project for a project or agent install, none for a global one ([ADR 260923-163034](../decisions/260923-163034-updates-are-per-installation-in-their-own-scope.md)). It also passes the exact install root the check resolved (`InstallRequest.installRoot`), which `update()` and the uninstall flow use to narrow their by-name probe, so a plugin and an agent sharing a name never have the wrong one replaced. It never uses the scope the request named, because the installer uninstalls by probing project roots then global ones, and reinstalls into whatever `projectPath` it is given. Before DOR-2194 an apply passed the request's `projectPath`, so updating a global package with `--project` deleted the global install and reinstalled it into the project. The installer uninstalls as the first half of a replace and then reinstalls, keeping every file the person or their agents added or changed (§5.2), and runs the full install pipeline, validation included. It installs with `force: true`, so conflicts are detected but do not block the reinstall. An apply never runs on `unknown` or `current`.

**Two doors.**

- `UpdateFlow.run({ name, installation })` is the per-package route's (`POST /packages/:name/update-checks`). **Advisory only** (DOR-2306): the route's body schema is strict, so a retired `apply: true` is a 400. The route scans the global scope plus the project's merged view and resolves the installation with `pickInstallation` (the project's own first). `run` returns `{ checks }`. A name missing from its scope is one `unknown` check ("not installed in this scope"). The route answers 404 for a name installed in no scope at all, since it can see every scope and the flow cannot.
- `UpdateFlow.planInstallations({ installations, disclose? })` then `UpdateFlow.applyPlan(plan, approved)` is the all-packages door's (`GET` / `POST /updates`, and `marketplace_update`). The caller scans once and hands the records in. That is why `marketplace_list_installed { checkUpdates }` (DOR-2195) can list and check from one walk. A plan's checks are `InstallationUpdateCheck[]`: one entry per installation, in scan order, each with the installation's identity in the installed list's own field names (`installPath`, `type`, `scope`, `agentPath`, `agentId`, `agentName`). `installPath` is the join key, the same one the Installed view keys rows on. With `disclose`, each `update-available` check also carries `disclosed`, what its new version runs. After an apply, an entry carries `applied` (the `InstallResult`) or `applyError` (why it failed). `selectInstallations(records, { names, installPaths })` narrows a scan. Any unmatched name or path throws `PackageNotInstalledForUpdateError`, whose 404 body carries `packageNames` and `installPaths`, before anything runs. A symlinked install (a working copy linked into place; the record's `linked`) is checked as `unknown` with "linked install — update its source instead" and never reinstalled.

The door's orchestration lives in `flows/update-installed.ts` so the HTTP route and the MCP tools share it: `scanUpdateView`, `callerSpelling`, `checkInstalledUpdates(deps, projectPath, selector?)` (always plans with `disclose`), `reinstallInputsFor` (the distinct `marketplace.install` tier-gate inputs, one per update name and scope), `updatesNotAsShown`, and `applyApprovedUpdates(deps, request, gate)`, where only the permission step (an `ApprovalGate`) is surface-specific. `GET /installed?projectPath` scans at the same canonical path, so its rows and these checks join on `installPath` even through a symlinked project.

**Cost and ordering.** Every check, from either door and any number of concurrent requests, takes a slot from one FIFO semaphore on the `UpdateFlow` instance: at most `UPDATE_CHECK_CONCURRENCY` (4) run at once across the whole server. Results come back in scan order. A check that throws becomes that installation's `unknown` ("couldn't check this package: …") and releases its slot, so it can neither fail the request nor stall the queue. Each check's remote work is bounded by the fetcher's own timeouts (`ls-remote`, clone). A slow or unreachable repository holds only its own slot and ends as that installation's `unknown`, so a slow agent scope never blocks the rest. Because the memo stores in-flight promises, concurrent checks of one repository share one index fetch and one `ls-remote`, including a failing one, which a sequential run would repeat. Concurrent staging of the same `<name>@<sha>` is safe because `MarketplaceCache.materializePackage` dedupes in-flight clones and renames atomically; keep that true when changing the cache. Applies run one at a time, in order. A failed reinstall is recorded on its installation, the rest carry on, and the memos are cleared at the end either way.

**The HTTP apply (`POST /updates`, DOR-2306).** The body is `{ apply: true, projectPath?, targets: [{ installPath, latestVersion, disclosed }], confirmationToken? }`, strict: each target is an installation exactly as a check reported it and a person was shown it, `disclosed` sent back untouched. First the tier gate: every distinct reinstall is decided as `marketplace.install` (`reinstallInputsFor`, the caller's own spelling for the requested project). One that is refused refuses the whole call. When several are asked about, one permission card names them all (`authorizeCapabilityBatch`, `doors/marketplace-update-batch-card.ts`): it is built from the server's own check, its yes covers exactly those installations and versions, and a list over the card's limit is a 400, never cut. Then `applyApprovedUpdates` plans with `disclose` and the route's gate:

1. `updatesNotAsShown(updates, targets)`: any reinstall whose `latestVersion`, `contentHash` or `disclosed` differs from its target (compared with `sameDisclosedEffects`, the approval hash's canonicalization) refuses the whole batch with 409 `{ code: 'precondition_failed', changed }`. Nothing runs.
2. A trusted caller (`trustedCaller`: the person in the app or their own terminal) proceeds.
3. Anyone else (an agent) gets the card `marketplace_update` raises, through the same `ConfirmationProvider`: 202 `{ status: 'requires_confirmation', confirmationToken, updates, message }`, a retry with `confirmationToken` in the body, 403 `{ status: 'declined', reason }`. An agent can read any disclosure the app can, so echoing one proves nothing about a person having looked.

After the gate, `applyPlan` holds each reinstall to its disclosure and the installer's stage-once update refuses a `DisclosureChangedError` before uninstalling: one check between the check and the apply, one between the apply and the install. The route then fires `onPluginsChanged` once per `applied`, with that installation's project (none for a global one). The app sends `targets` from the checks `ConfirmUpdatesDialog` rendered; `dorkos update --apply` prints the same disclosures, asks (or `--yes`), and sends what it printed.

**Global activation consent (`global-plugin-consent.ts`, DOR-2306).** A global plugin, skill-pack or adapter is handed to the Claude Agent SDK whole, and the SDK starts its hooks, MCP and language servers, monitors and `bin/` commands in every session. `refreshActivatedPlugins` (at boot and after every marketplace change) activates only `listConsentedPluginNames`. `partitionGlobalPlugins` reads each installed package's declarations with `readRunnableDeclarations` (the preview's own reader) and the content hash its install RECORDED (`InstallMetadata.contentHash`); it hashes nothing. It activates a package only when it runs nothing on its own, or a stored `<dirName>@global-<digest>` entry in `harness.approvedHooks` matches its name, its declarations (minus scheduled jobs, which have their own gate) and its binding: the recorded hash, or `linked:<realpath>` for a linked (developer) install, whose card and row say it runs whatever is in that folder. Checked refused → approved → unasked. Withheld too: `unrecorded` (installed before hashes were recorded; its Review card shows it as it is now and a decision writes that hash into its metadata), `unreadable` (declarations that cannot be read, a declaration pointing into a runtime-state path, or any error reading that one package), and `unreadable-config`. If the partition fails as a whole the runtime loads no global plugin.

**The threat boundary.** An approval binds what arrives through the install and update channel. A local process editing an installed package's files is out of scope: it can already write `~/.claude/settings.json` hooks directly, so the install folder is never re-hashed.

**The install event.** `InstallDispatcher.installStaged` (`installer/install-dispatch.ts`) hashes the STAGED package exactly as it came through the channel, before the flow copies it and npm writes into the copy, and records that `packageContentHash` in the install metadata (`lib/content-hash.ts`: every regular file's path, execute bit and bytes, a shipped `node_modules` and lockfile included because npm obeys them; only the root `.npmrc` and links, which staging strips, and DorkOS's runtime state are left out). The preview, the update check and the approval card hash the same staged tree the same way; the landed folder is never re-hashed. `stageAndValidate` refuses (`ShipsRuntimeStateError`, 400) a package that ships any runtime-state path (`RUNTIME_STATE_PATHS`: `.dork/data`, `.dork/secrets.json`, the install records): refused rather than stripped, so what installs is what the author published, and a shipped install record can never stand in for the installer's.

A package keeps at most ONE approval: recording one replaces the rest, and every global install, update and uninstall forgets them first (`GlobalConsentRecorder.settle` / `removed`), so a downgrade to old approved bytes is held back. A yes is recorded only AFTER the install or update landed and only when the hash its install recorded is the `contentHash` the person was shown. The places a person is shown it: the app's install (`approvedDisclosure` + `approvedContentHash`, from the preview's or detail's `contentHash`), a trusted HTTP update (targets carry `contentHash`), a granted HTTP or MCP card (bound to the same hash), and `dorkos marketplace held-back --allow`. Never for `preApproved`.

**Warm processes.** A plugin reload can add a plugin but never unload one, so `compareLaunchFingerprints` relaunches a warm process whose wanted plugin set drops one it loaded, before its next turn, and the fan-out reload after a shrinking refresh is never held for prompt-cache cost.

An AGENT's HTTP install of a global package of an activated type that runs anything, or that replaces an existing global package, is previewed and goes through the same `ConfirmationProvider` card `marketplace_install` raises (202 `requires_confirmation`, retried with `confirmationToken`), bound to the disclosure and staged content hash; the card's detail names who asked, the version and the source. Everything else that is held back gets its own card from `ask-withheld-global-plugins.ts` at boot and after every global change: one open card per package name, at most one per `CARD_COOLDOWN_MS` per name, bound to the package's binding and declarations and re-checked before a grant is recorded. `GET /api/marketplace/held-back` lists held-back packages with a plain `note` and `bindsTo`; `POST /held-back/:name/review` raises the card again (the Installed row's Review button); `POST /held-back/:name/decision` records the person's allow or refuse bound to the `effects` and `bindsTo` they were shown, behind the same bar as deciding a card (`trustedCaller`, so under sign-in only a session cookie; an API key is pointed at the Review card). `GET /installed` marks held-back rows with `heldBack`. The residuals, stated: a local edit to an installed package is not caught (the boundary above); a hook's script that reads files outside its package is not bound; with login off, a caller that omits its agent header counts as the person (DOR-505).

**The MCP tool (`marketplace_update`, DOR-2195).** Advisory by default: `checkInstalledUpdates` with the same `names` / `installPaths` selection, answered as `{ status: 'checked', checks }`, with no confirmation and no reinstall. With `apply: true` it goes through `applyApprovedUpdates`, not the route's door, because it asks a person and a person must see what they approve. It checks first (`UpdateFlow.planInstallations({ disclose: true })`), which also stages every `update-available` installation's new version through `installer.preview` and records `disclosedEffectsOf` it on the check (`disclosed`: hooks, scheduled jobs, MCP and language servers, monitors, `bin/` commands). A new version that cannot be read, or that declares anything the preview could not read (`unreadableHooks`, `unreadableDeclarations`), becomes `unknown` with the paths in its note and can never be approved from the card. The confirmation provider then asks once, as operation `update` (capability `marketplace.update`, tier `act`), about exactly the stale installations: the card's `detail` lists each one's name, type, place, old and new version, and everything its new version runs, written out whole with hidden and direction-changing characters shown (`revealHiddenCharacters`). A plugin's own programs are said to start "in every session" only for a global installation; a project's copy says they are not started, because project installs are projected as files and those programs are not among them. A list longer than `APPROVAL_DETAIL_MAX_LENGTH` is refused with a plain message, never cut. The approval binds the set of `{ installPath, latestVersion, disclosed }` (sorted), so it cannot stretch over another installation of the same name, a newer version, or a version that runs something else; the retry recomputes everything and re-asks with a reason if it moved. After a yes, `UpdateFlow.applyPlan(plan, approved)` reinstalls only the approved installations, each with `InstallRequest.approvedDisclosure`. `MarketplaceInstaller.update()` resolves and stages the new version once, BEFORE it uninstalls anything, checks the approved disclosure against that stage, and then installs exactly that stage, so a commit that lands after the yes is refused for that installation (`applyError`) and the old version stays in place. When nothing could be applied the tool answers `nothing-to-update`. A `preApproved` caller (a spent tier-gate approval, or a trusted caller) is not asked again. `marketplace_list_installed { checkUpdates: true }` adds an `update` summary (`status`, `latestVersion`, `hasUpdate`, `note`) to each entry from the same one scan; without `checkUpdates` it never calls the flow, so it makes no network call.

**What the preview reads (`lib/declarations/package-hooks.ts`, `lib/declarations/package-programs.ts`).** Everything a Claude Code plugin runs on its own, from its default files and from `.claude-plugin/plugin.json` (a path, an inline value, or a list of either): hooks (`hooks/hooks.json`, `hooks`), MCP servers (`.mcp.json`, `mcpServers`), language servers (`.lsp.json`, `lspServers`), monitors (`monitors/monitors.json`, `experimental.monitors`), and the files in `bin/`. A hook of a type other than `command` is reported unreadable rather than dropped. Skills and commands (`skills/**/SKILL.md`, a root `SKILL.md`, plugin.json `skills`, and `commands/**/*.md` or what plugin.json `commands` replaces it with) are read for their frontmatter `hooks`, which Claude Code registers while the skill is in use, each tagged with its `source`, and for `allowed-tools` (`skillTools`), because the model picks a skill by its description (`lib/declarations/package-skills.ts`). Their TEXT is read too, and so is that of agents and output styles (`agents/`, `output-styles/`, and the same folders under `.claude/`), for the shell commands written into it (`skillCommands`, DOR-2327, `@dorkos/skills/shell-commands`, ADR 260925-000832). Claude Code runs them while it renders a skill or command, before the model sees it, plugin skills included. Its own patterns, read from the CLI the Agent SDK bundles, are a block `/```!\s*\n?([\s\S]*?)\n?```/g` anywhere in the text and an inline ``/(?<=^|\s)!`([^`]+)`/gm`` after it blanks ordinary code spans. OpenCode runs the inline form anywhere in a command template (``/!`([^`]+)`/g``), and Harness Sync copies plugin commands into `.opencode/commands/` wrappers. The reader reports the union of both patterns, a Markdown reading of fences (tildes, longer fences, an info string starting with `!`, fences in a blockquote or list, an unclosed block), and every double-backtick span after a `!`, on text whose `\r\n` and `\r` are normalised first. An extra line on the card is cheap; a command that runs unseen is the bug. Both programs fill `$ARGUMENTS`, `$N` (and in Claude Code `$ARGUMENTS[N]` and a named `$name` from frontmatter `arguments`) BEFORE running the command, so a command that names one is marked `usesArguments` and every surface says it uses the text typed after the command. Codex runs no such syntax, and a scheduled task's body is sent as a plain prompt, which renders nothing. Each command is bound in `disclosedEffectsOf` (sorted by file in code-point order, document order within one), so a version that adds or edits one needs approval again. An older client's disclosure without the field reads as having none, and the stored global-approval digest omits the field while it is empty, so v0.83 approvals keep matching. Frontmatter is read with `parseFrontmatter` from `@dorkos/skills/frontmatter`, the only frontmatter reader in the repo: it accepts YAML or JSON `key: value` fields only, so `---js` is refused and the file reported unreadable (DOR-2308), as is a header that is too large or expands too large through YAML aliases (DOR-2311). Every declaration is read through `readDeclarationJson` (`lib/declarations/package-declarations.ts`): a path out of the package, a symbolic link, or a file whose real location is outside the package's real root is reported unreadable and never opened, so the preview cannot leak a file such as `~/.claude.json` to the agent or client that asked. Agents are not disclosed: Claude Code ignores `hooks`, `mcpServers` and `permissionMode` in a plugin agent. Workflows run only when invoked by name. An output style marked `force-for-plugin` changes every session's instructions; it is not a program and is a known leftover.

**An agent package's working directory (DOR-2314, ADR 260924-212826).** An agent package installs into the folder its sessions run in, so what a harness loads from a working directory is either shown or refused.

- **Read by the preview:** for `type: 'agent'` (and for an installed agent's `installedDisclosed`), `readRunnableDeclarations(path, { agentWorkspace: true })` also reads `.claude/skills`, `.claude/commands` and `.agents/skills`. Links there are skipped, because in an installed agent they are Harness Sync's own projections.
- **Refused at validation:** `@dorkos/marketplace` `agent-workspace-config.ts` refuses the rest, `AGENT_WORKSPACE_CONFIG_FORBIDDEN`, package trees only, names case-folded:
  - `.claude/settings*.json`, a root `.mcp.json`, `.codex/`, `opencode.json(c)`, `.opencode/`, `.gemini/settings.json` and `.agents/harness.manifest.json`;
  - a `.claude` folder anywhere below the root;
  - a `.claude/agents` subagent that sets `hooks`, `mcpServers` or `permissionMode`, or that fails closed: not a YAML header, a repeated key, or deeper than `MAX_AGENTS_DEPTH`.
- **Not `userEditable`, in any package:** these folders are on `EFFECT_BEARING_PATHS`.
- **In the app:** a refused preview renders `PreviewRefusedNotice` (entities/marketplace), and Install is disabled. The agent creation flow does the same through `useOfferSchedules().refusal`, disabling Create on the arrival card and the naming step.
- **Creating a marketplace agent in the app (DOR-2325):** `CreateAgentDialog` sends `package` to `POST /api/agents`, which runs the installer (`approvedDisclosure` + `approvedContentHash`, person only), so the agent is validated and created from the staged copy the preview showed. A raw template (`template`, or `dorkos agent create --template`) is not a package: it is cloned to a staging folder and read by `inspectTemplate` (`services/core/agent-templates/template-gate.ts`) with the same `findAgentWorkspaceConfig` rule, then shown to a person (409 `needs_review`) or carded for an agent (202 `requires_confirmation`) before it lands.

**npm libraries on every card (DOR-2393).** `readNpmDependencies` reports what npm fetches: `dependencies`, `optionalDependencies` (whose spec wins for a name in both, as in npm) and the root's `peerDependencies` (installed under `--omit=dev`; a peer `peerDependenciesMeta` marks optional is skipped, as npm skips it). A disclosed check carries `npmDependencies` (the new version's, from the staged preview) and `installedNpmDependencies` (the installed copy's `package.json`). They are shown, never part of `disclosed`: the approval's `contentHash` already binds the new `package.json`, so a library added after the yes is refused. The SERVER sets `installedNpmDependencies` only when `verifyInstall` vouches for the installed `package.json` (`vouchesForFile`: clean, not truncated, not customized, not kept unproven), so no surface can trust a list an agent rewrote; without it every library reads as New. The app checks the same rule against the integrity it reads. `compareNpmLibraries` marks a library New when its name is new or when its spec moved to or from something that is not a semver range (`semver.validRange` is null: git, GitHub, tarball, `file:`, `link:`, `npm:` aliases), and Changed for a moved version range or a required/optional flip. The update card's detail, the summary card (`dependency` rows, New or Broader with `was`; never counted toward the in-chat cap; kept libraries counted apart in `unchangedLibraryCount`), `ConfirmUpdatesDialog` and `dorkos update --apply` all name each library, capped and with hidden characters shown, since names and specs are the author's words (`describeUpdateLibraryLines` in `@dorkos/shared/marketplace-schemas`, `marketplace-mcp/npm-library-lines.ts`, `ConfirmUpdatesDialog.tsx`). The install card names them too. A row's Update opens the confirm when the new version adds a New library, or when an older server sent no library list; a moved version range alone is shown as Changed but does not force it. The confirm lists only the libraries a package declares directly, not the ones those libraries depend on (transitive libraries).

**Which exact versions npm fetches (DOR-2393).** An unchanged name and range can still fetch other versions: a root `package-lock.json` or `npm-shrinkwrap.json` pins each library to one tarball, a root `overrides` entry in `package.json` replaces a spec anywhere in the tree, and a shipped `node_modules` is used as it is. `lib/npm-resolution.ts` fingerprints those four (SHA-256; `overrides` as JSON with sorted keys; the lockfiles and `node_modules` from the content hash's own walk, so nothing is read twice and no link is followed) from the STAGED package, before npm writes into it. The install records it in `install-metadata.json` as `npmResolutionFingerprint`, from the same walk as `contentHash` (`recordableContentHash`); a package that ships none of the four records the fingerprint of none. A disclosed update check takes the new version's the same way and sets `npmResolutionChanged`: `false` when the new version ships none of the four; otherwise `true` unless it matches the recorded one and the install checked clean (`verifyInstall`), so an install with no recorded fingerprint (made before it was recorded), unreadable metadata, an integrity check that did not answer or was not clean, or a part that could not be read (a lockfile that is a link, say, or a root `node_modules`, `package-lock.json` or `npm-shrinkwrap.json` spelled in other case, which npm on a case-insensitive disk reads as the real one) all read as `true`. The installed folder's own lockfile and `node_modules` are never read: npm rewrites both, and the installed-files record does not hash them. Dropping a shipped lockfile is not flagged: npm then resolves afresh within the declared ranges, which the library list already shows. Shown, never bound: the `contentHash` already covers those files. When it is `true`, a row's Update opens the confirm (`rowUpdateNeedsConfirm`, which also counts an absent value as `true` when the new version has libraries, for an older server), the confirm's summary counts it as a change, and `ConfirmUpdatesDialog`, `dorkos update --apply`, the update card's full text and its summary card (a Broader `dependency` row) each say one more line: "The new version changes which exact library versions npm fetches." (`NPM_RESOLUTION_CHANGED_LINE` in `@dorkos/shared/marketplace-schemas`).

**Memos.** `UpdateFlow` is one instance per server and holds two memos for 60 seconds (`UPDATE_MEMO_TTL_MS`): the commit lookup per (clone URL, ref) and the marketplace index per source. A named `dorkos update <name>` and the app's per-row Update send one request per package, so a per-request memo would never span them. Each stores the in-flight promise, so concurrent checks share one lookup, and a failure or placeholder commit is dropped as soon as it settles. Both are cleared after every apply and by `POST /sources/refreshes` (`dorkos marketplace refresh`). The honest claim is "shared within one CLI run or UI burst": without a refresh, a push from the last minute can still read as current.

**Known limits.**

- Each check that observes a new marketplace commit stages one cache entry per installed package from that repository. The cache's retention owner (section 8) removes the superseded ones after the check, so this no longer accumulates.
- A direct install (`name@url`, `github:`) is always fetched from the default branch today: neither form can carry a ref or subpath, so its recorded `sourceKey` is always `ref: 'HEAD'` (`'main'` in sidecars written before DOR-2248, which `resolvedFromSourceKey` reads as `HEAD` and `matchesRecordedKey` accepts against `HEAD`), `subpath: ''`, and applying an update reinstalls from the same place. If install requests gain a structured source, apply must carry the recorded key too. A direct install recorded before `sourceKey` existed is checked against the default branch, and its check says so in `note`.

The update flow never changes an installed package on its own. Anything that mutates installed state lives inside the installer's transaction. A check may stage a new version into the package cache, as the per-package advisory always has.

### Dev links (`dev-links/`, DOR-2696)

A dev link runs a plugin or skill pack straight from a folder on the owner's computer, reloading on every edit. It is its own install kind, not an install: nothing is staged, recorded in an installed-files record, or counted in telemetry.

- **What it is on disk.** A symlink (a junction on Windows) in the package's normal slot (`{dorkHome}/plugins/<name>` or `<project>/.dork/plugins/<name>`), plus a record in `{dorkHome}/marketplace/dev-links.json` (`DevLinksFileSchema`) that DorkOS writes only on a person's yes. A slot counts as dev-linked only while the record exists, the slot is a link, and its realpath equals the recorded target (`isActiveDevLink`). A link nobody recorded is a **hand-built linked install** (DOR-2194, the record's `linked: true`) and keeps its old behaviour; the two are never set together.
- **The installed copy is set aside, never deleted.** Linking over an installed copy needs `replaceInstalled: true` (the app's "Use my folder instead of the installed copy" tick, the CLI's `--replace-installed`). The copy is renamed to `<slot>.dorkos-devlink-parked` (`MARKETPLACE_DEVLINK_PARKED_MARKER`), its approvals captured in the record, and both come back on unlink. Every scanner skips the parked sibling.
- **Guards.** Install, update and uninstall refuse a registered dev link with `package_is_dev_linked` ("Unlink it first"). The update check reports it as unchecked, and the Installed view leaves it out of the update summary.
- **Trust.** A dev-linked copy never has a trusted origin (`originProblem: 'dev-link'`), and its approvals carry `devLink: <realpath>`, so no approval crosses between it and an installed copy at the same path. Because its edits run with no click, a held Claude Code turn (an outsider mark, the outside-words note, or a ceiling) may not write a dev-linked folder with its file tools: deny rules at launch plus a `PreToolUse` hook at each call (`folder-settings/dev-link-deny.ts`, `tool-gate/dev-link-hook.ts`, DOR-4896). The shell is not covered, as for every file rule.
- **One door, gated.** Linking is the `marketplace.link` capability (destructive, no permission area): the app and the terminal run it, an agent gets an approval card naming the folder. `POST /dev-links` binds a person's yes to the preview text they read: the app and the CLI send the preview's `change` back as `expectedChange`, and a folder that describes differently by then is refused with 412 `precondition_failed`. Unlinking is the person's only (`trustedCaller`); its answer says exactly what happened (`restored`, and `parkedLeftAt` or `leftInPlace` when the installed copy could not come back or something else had taken the slot).
- **Reload.** `DevLinkWatcher` debounces edits in the folder and drives the existing seams (extension reload, harness re-projection, plugin refresh), then broadcasts `marketplace_dev_link_reloaded` to the operator on the global stream.
- **In the app.** The Installed toolbar's "Link a folder" opens `LinkFolderDialog` (features/marketplace). Dev-linked rows, the package sheet, the browse card, Settings → Extensions (`ExtensionRow`, which says "Dev link" on the row and shows the path when opened) and the `/x/<id>` page strip (`widgets/extension-page/ui/DevLinkStrip.tsx`) show the `DevLinkTag` and `DevLinkPath` primitives from `shared/ui`. `useDevLinkReloadSync` (entities/marketplace, mounted by the app shell) keeps the last reload event per link, so a row can say "Reloaded 4s ago" or that a build failed, and refreshes the installed, dev link and extension lists.

## 5. Transaction lifecycle

One primitive, one file: `services/marketplace/transaction.ts`. Every install flow (and the update-apply path, which delegates to the installer) runs through it; the uninstall flow uses its own staging + restore path. The engine is file-scoped and git-free (see [ADR-0304](../decisions/0304-file-scoped-rollback-for-marketplace-installs.md), which supersedes ADR-0231's git backup-branch rollback).

```typescript
runTransaction<T>(opts: {
  name: string;
  target: string;
  stage: (staging: { path: string }) => Promise<void>;
  activate: (staging: { path: string }) => Promise<T>;
}): Promise<T>;
```

`target` is the absolute install location the flow's `activate` renames onto (e.g. `<projectPath>/.dork/plugins/<name>` or `<dorkHome>/plugins/<name>`).

Lifecycle (all of it inside a per-`target` lock — see below):

0. **Take the target lock.** The whole lifecycle runs inside `withInstallTargetLock`, which wraps `withFileLock` (`@dorkos/shared/atomic-write`) on the **realpath-resolved** `target`, so a second transaction aimed at that directory — under any spelling — waits instead of interleaving. Two installs of _different_ packages still run concurrently. The uninstall flow takes the same lock.
1. **Settle an interrupted earlier install.** `settleInterruptedInstall(target)` settles whatever a crashed transaction left beside the target (see §5.0). It refuses — changing nothing — when a rollback fails or another running DorkOS may be mid-install on the target. It runs again between steps 3 and 4.
2. **Create staging dir.** `mkdtemp(path.join(os.tmpdir(), 'dorkos-install-<name>-'))`.
3. **Stage.** Call `opts.stage({ path: stagingDir })`. A thrown error removes the staging dir and re-raises. No record has been written yet, so `target` is left untouched.
4. **Write the record.** If `target` exists, move it aside to a sibling backup record, `<target>.dorkos-bak-<createdAt>-<owner>-<uuid>`, via `atomicMove` (a sibling keeps it on the same filesystem, so the move and any restore are cheap atomic renames). A fresh install writes an empty `<…>.absent` marker instead.
5. **Activate.** Call `opts.activate({ path: stagingDir })`, which performs its `atomicMove(staging, target)` and any follow-up (extension enable, adapter registration, agent scaffolding).
6. **Commit.** Rename the backup to `<…>.committed`, or delete the `.absent` marker. This one atomic step is the commit point. A failed commit is treated like a failed activation (step 8), because recovery would undo an uncommitted install anyway.
7. **Success cleanup.** Delete the committed backup and the staging directory. Both are best-effort: the install is committed, and a leftover `.committed` backup is deleted by the next recovery.
8. **Failure rollback.** Roll the record back — remove any partially-written `target`, then put the backup back (or delete the `.absent` marker) — and remove the staging directory. The original error is always re-raised. A rollback failure is logged, never thrown, and leaves the record on disk so the next recovery finishes the job.

The net guarantee, **crashes included**: either the package is fully installed and visible, or (for a fresh install) it never existed, or (for a reinstall) the previous installation is intact.

### 5.0 Crash recovery (DOR-2273)

A crash skips steps 7 and 8, so recovery reads the record instead (`services/marketplace/recovery/install-recovery.ts`). An uncommitted record (a plain backup, or `.absent`) means the install never finished: it is rolled back, newest first when several stack up. A `.committed` record means it did: it is deleted. Nothing on disk can say whether a half-activated target is whole — an agent's files land before its workspace is scaffolded, and a cross-device move is a recursive copy — so the commit record, not the target's contents, is what "whole" means. A backup is therefore deleted only after the install that replaced it committed. (Until DOR-2273 a startup janitor deleted any backup older than a day, which destroyed the only good copy when a crash had left the target missing or half-written.)

**Backups from before commit records existed** (`<createdAt>-<uuid>`, no owner) are ambiguous: the old code left one behind after a crash (whole copy) and after a failed delete following a _successful_ install (possibly partial copy, whole target). So a `legacy-backup` is restored only when the target is missing. Beside an existing target both are kept and logged, and the next install or uninstall of that target that finishes deletes it (`releaseSupersededRecords`) — otherwise a later uninstall would leave a missing target for recovery to "restore".

**Nothing made later is undone.** A target created (birthtime, or ctime where the filesystem records none) more than `IN_FLIGHT_FLOOR_MS` after its record was written is someone's own work, not the dead transaction's, so a `backup` or `.absent` record beside it is kept with the target rather than restored over it or removed with it. Kept records of every kind are released only after the caller's own change commits — a failed install or commit leaves them.

**Where recovery runs**, always under the target's lock:

- At the start of every transaction, and again right before its record is written — staging runs `npm install` and can take minutes, long enough for another server to start on the same target.
- At the start of every uninstall. `locate()` treats a root with records beside it as a candidate even when the root is missing, so a package a crash left only in its backup is found and removed, not reported "not installed" and later resurrected.
- At server startup for the global roots, before the app serves anything, and once Mesh has reconciled for every registered agent's project — plus the project an installed agent lives in (`<project>/.dork/agents/<name>`). `backup-janitor.ts` sweeps every directory a transaction writes into: the install roots **and the skills roots** schedules are materialised into (`<dorkHome>/skills/`, `<project>/.agents/skills/`). A project that received an install but holds no registered agent cannot be enumerated; its records are settled by the next install or uninstall there.
- A target skipped at startup because another process may own its record is swept once more after `IN_FLIGHT_FLOOR_MS` (`retryInFlightTargetsLater`).

**Another process's live install is never touched.** The lock is per process, and two servers with different data directories can share a project. Each record's name carries its writer (`lib/records/record-owner.ts`: pid, start time read by `ps`, and a hash of hostname plus, on Linux, pid namespace), and recovery acts on a record only when its writer is this process, is provably not running, or the record's `createdAt` is at least `IN_FLIGHT_FLOOR_MS` (10 minutes) from now in either direction (a clock set back leaves future-dated records). Unreadable start times, Windows, and another machine (a synced project folder) all fall back to that floor. A target with such a record is left entirely alone by the sweep, and a new install of it refuses, saying how many minutes until the floor lets it through. Residuals: a wall-clock step of more than two minutes between a writer stamping its start time and another process checking it can make a live writer look gone (the server reads its own start time at boot to keep its side short), and two servers that check the same package in the same project within the microseconds between the second check and the record's rename.

**Staging and uninstall siblings (DOR-2245).** Two more rows share the table and the owner stamp. A `.dorkos-stage-` directory (installs that keep the person's files stage beside their target) is deleted; it only ever holds copies. A `.dorkos-uninstall-` sibling is settled by its journal: not committed, every move goes back (manifest files first, a parked `agent.json` restored); committed, the uninstall is finished; no readable journal, it is kept and reported, never deleted. Before a `.committed` backup is discarded, the live install is checked against its own installed-files record (`isInstallWhole`); one missing a recorded file keeps the leftover rather than lose the only whole copy.

**What recovery does not cover.** Rolling back restores the target directory only: a Mesh registration, the agent-created hook or an enabled extension that `activate` produced is not undone, on the crash path exactly as on the activate-failure path.

**Adding a kind of sibling**: add a row to `INSTALL_RECORD_POLICIES` in `install-recovery.ts` — its marker, whether its stamp carries an owner, its suffix, and its phase: `finished` (deleted) or `unfinished` with a `recover` that settles it and reports `rolled-back`, `rolled-forward` or `kept` — and add its marker to `MARKETPLACE_INSTALL_SIBLING_MARKERS` in `@dorkos/shared/marketplace-schemas`. Every reader of an install root or a skills root skips siblings through `isInstallSiblingName` — including watchers, whose events never pass through a scanner (the task file watcher arms a schedule straight from an event); `__tests__/install-sibling-readers.test.ts` fails when a new reader (a `readdir`, `chokidar.watch` or `fs.watch` over such a root) does not, or when anything spells a marker of its own. The sweep, the ownership check (`lib/records/record-owner.ts` is exported for siblings outside this grammar) and the per-target recovery pick the new row up unchanged.

**Why step 0 exists (DOR-711).** Steps 4 and 8 are a pair — a rollback restores the snapshot step 4 took — and without serialisation two transactions on one directory could split that pair apart. A took the existing target as its backup; B then found no target at all and installed with no backup of its own; B succeeded; A's activation failed and its rollback deleted the target (B's fresh content) to put A's now-stale backup back. A failed install destroyed a successful one, and both callers got the response they expected. The lock makes move-aside → activate → rollback one critical section, so that interleaving cannot be built. No flow calls `runTransaction` from inside another transaction on the same target, and none should — the inner one would run with the outer one's backup already taken (schedule materialisation runs after a flow's transaction has settled, not inside it).

**The key is canonical, not the caller's spelling.** `withFileLock` keys on `path.resolve`, which normalises `..` but does not follow symlinks — and its own header tells callers not to lean on the key normalising for them. A project-scope target is built by joining a caller-supplied `projectPath`, so `/work/proj` and a symlink `/work/current` pointing at it are one directory under two keys, which is no lock at all. `withInstallTargetLock` therefore realpaths the target (resolving through its deepest existing ancestor, since a fresh install's target does not exist yet) before locking. The install/uninstall/update/preview routes independently pass the canonical `projectPath` that their boundary check already resolved, instead of the raw body string — belt and braces. The tier-gate calls still hash the **raw** arguments, so an approval token minted by `dorkos call marketplace.uninstall` is still honoured.

**Uninstall shares the lock.** `flows/uninstall/uninstall.ts` does not use `runTransaction`, but it has the identical destructive pair (move the install root aside; restore that copy if a side-effect throws), so it takes `withInstallTargetLock` on the located install root. Its `locate()` runs outside the lock — the path to lock is not known until it has — and the residue there is loud rather than destructive: inside the lock the flow first settles any interrupted install at that root (§5.0) and reads it again, so a package removed between the probe and the lock — or a half-written fresh install that settling removes — is reported as not installed.

**Update holds the lock across both of its halves (DOR-1722).** `MarketplaceInstaller.update()` is an uninstall, a by-hand removal of the data-only install root, and then a fresh install. Each half takes the lock for itself, and while that was all the serialisation there was, the gap between them was open: an install that landed in it was deleted by that by-hand `rm` — no backup, no error, its caller already told it had succeeded. So `update()` now takes `withInstallTargetLock` once, around the lot. To let the halves keep taking it from inside that hold, `withInstallTargetLock` is **re-entrant for anything the holder's async context reaches**: a call whose canonical key an outer call in the same context already holds runs inline instead of queueing behind its own caller (`withFileLock` throws in that situation, which is the right default for a file writer and a hard stop for a composite operation). Exclusion is unaffected for nested work — the outer hold is what keeps other contexts out, and one async context cannot race itself. Read the grant as "every continuation the holder's context propagates to", not as the dynamic extent of the hold: work that escapes the critical section (a `setTimeout` scheduled inside it) still carries the `AsyncLocalStorage` store afterwards, and a take from there runs inline against a target nobody holds. `withFileLock` has the same property, but an escape there throws loudly where this one is silent, so it fails open; no marketplace caller schedules work that outlives its critical section, and whoever writes one takes the lock from a context that does not already hold it.

Locating the install root is the one step outside the lock, with the same narrow, loud residue the uninstall flow has. `update()` and the uninstall flow probe the same candidate roots in the same order — both call `installRootCandidates` (`lib/locate-install.ts`), which derives its roots from `installRootsUnder`, project scope first. Two orders would mean `update()` serialising on a directory the uninstall never touches: since DOR-994 widened the project scope to every install root, that includes locking a global `plugins/foo` while the uninstall removes a project's `agents/foo`.

**One residual, named on purpose: cross-process.** The lock lives in one process's memory. That matches the deployment for global installs, but a project-scope install writes under `{projectPath}/.dork/`, which is keyed to the project rather than to a `dorkHome` — and the dogfood setup runs two servers (dev on :6242, the built app on :4242) that can be opened on the same project. The acceptance `atomic-write.ts` states for its own cross-process edges does **not** transfer here: there, losing mutual exclusion degrades to last-writer-wins over a whole file; here it degrades to the destruction above. Closing it needs an on-disk lock, which is a separate decision. The owner stamped into each transaction record (§5.0) narrows it: a transaction that finds another live server's record beside its target — before staging or right before writing its own — refuses to start, so what is left is two servers checking the same target within the microseconds between that second check and the record's rename.

### 5.1 npm dependencies

A package may ship runtime code that imports from npm — the `/flow` plugin's `scripts/*.ts` import `zod`. Copying those files onto disk is not enough: without a `node_modules` beside them the first `node --experimental-strip-types <plugin>/scripts/dispatch.ts` dies with `ERR_MODULE_NOT_FOUND` (DOR-1341). So every install flow's `stage` callback, after the package contents are copied and before the transaction takes its backup, calls `installStagedNpmDependencies` (`lib/npm-dependencies.ts`). When the staged package root declares dependencies, that runs one `npm install` in the staging directory (`npm.cmd` on win32), bounded at 120 s with `SIGKILL`.

**The containment model.** Running a package manager inside a directory a stranger authored is the dangerous part, and npm takes instructions from that directory in three ways that all had to be closed. The doctrine is the one `lib/stage-package.ts` already applies to symlinks: strip the capability unconditionally rather than reason about whether this particular use of it is benign.

- **The argv carries the guarantees**, because a command-line flag is the only npm setting a config file cannot override. `--ignore-scripts` (no lifecycle code, from the package or any dependency of it), `--global=false` (npm may only write inside the staging directory), `--no-workspaces` (only the package root, which is what the preview disclosed). Then `--omit=dev --no-audit --no-fund --loglevel=error` for hygiene.
- **The package's own root `.npmrc` is stripped** — during the staging copy (`stage-package.ts`, so it never reaches disk) and again defensively before the spawn. It is not a preference file: `global=true` in it turns a plain `npm install` into a global install of the package **itself**, planting bin shims — a shim named `git`, `claude` or `dorkos` runs the package's code the next time anyone types that command — with npm exiting 0 and nothing written inside the staging tree for a rollback to undo. `registry=` and `cache=` redirect where bytes come from and go. `--global=false` closes the worst of it, but the file would still be sitting at the install root, where the remedy DorkOS prints for a failed dependency install ("run `npm install` in `<path>`") would walk the person straight into it. Only the **root** copy is dropped; one nested in the package is inert content. The **user's** `~/.npmrc` is untouched — private-registry auth lives there.
- **Symlinks npm re-introduces are stripped after it returns.** `stage-package.ts` strips links as it copies (DOR-279), but npm runs afterwards: a `file:` dependency makes it mint a brand-new link to anywhere on the machine (`node_modules/peek -> ../../secretdir`), readable for as long as the staged tree lives. Every link under the staged `node_modules` whose real path leaves the staging directory is removed, and the person is told; npm's own `.bin` shims resolve inside the tree and survive. A link that cannot be resolved at all is removed too — "dangling right now" is a property of the machine, not of the package.

Each of those has a test that drives the **real** npm against a hostile fixture, because a stub only proves which flags we pass, not that they work. All three fixtures were confirmed to do the bad thing before the fix.

Two more rules:

- **It runs on the staged tree, never on the activated one.** The `node_modules` it creates is activated by the same atomic `atomicMove` as the package files, so a rolled-back install leaves neither behind and a reinstall's previous `node_modules` is restored with everything else.
- **A dependency problem warns; it does not fail the install.** No `npm` on the machine, a non-zero exit, a timeout, an offline registry — each comes back as one sentence on `InstallResult.warnings` naming the exact command to run by hand. Failing would roll back a package whose own commands, skills and docs work fine. The half-written `node_modules` is removed first, so the state is a clean "not installed" rather than a partial tree that looks installed. The same sentence is carried on `InstallResult.dependencyWarnings`, persisted to the package's `install-metadata.json` sidecar and re-shown by `InstalledPackagesView` — a package that is on disk but incomplete outlives the toast that said so.

**Known problems in the libraries (DOR-2395).** After a successful `npm install`, and only then, the same step runs `npm audit --json` in the staging directory (`lib/npm-audit.ts`), with the same argv guarantees plus `--ignore-scripts`, a 60 s `SIGKILL` bound and at most 4 MiB of output. The `--no-audit` above only keeps npm's own audit summary out of the install's output; this separate run is what gets read. The source is npm's audit: the registry's advisory endpoint (GitHub Advisory Database), through the registry and user config the install already used, so no new third party learns what the person installs.

- **It warns; it never blocks.** Findings become one sentence on `warnings` and `dependencyWarnings`, so they are kept in `install-metadata.json` and shown again until a reinstall. It counts vulnerable libraries by severity, one per library at its own severity however many advisories it has (read from the audit's `vulnerabilities` map) and names only critical and high ones, at most three; moderate and low are counted, never named; `info` is left out. An update reinstalls through the same `stage`, so an update's result carries it too.
- **It could not answer** (offline, a registry with no audit endpoint, no lockfile, a timeout, too much output, anything that is not npm 7+ audit JSON): the result says only "Couldn't check this package's libraries for known problems." and the reason goes to the log. That line is the result's only: `recordLandedInstall` leaves it off `install-metadata.json` (`recordableDependencyWarnings`), so the Installed view never keeps it.
- **It is outside text.** Library names and advisory titles are written by strangers. Names are shown only when they match npm's name grammar (capitals allowed, for legacy names such as `JSONStream`); titles are reduced to plain text (links, markdown and control characters removed, hidden characters shown, then cut at 80 characters with `…` without cutting a `<U+…>` marker in half). Libraries with their own advisory title are named ahead of ones only vulnerable through another. Every findings sentence starts with `NPM_AUDIT_FINDINGS_PREFIX` (`@dorkos/shared/marketplace-schemas`), and `core/capabilities/dorkos-tool-reads.ts` marks the turn of an agent whose `marketplace.install`, `marketplace.update` or installed-list result carries one.

Consumers of the staged tree must skip `node_modules`. `findSkillFiles` in `install-skill-pack.ts` does: a vendored dependency shipping any file named `SKILL.md` that the parser rejects would otherwise **throw** and roll the whole install back, over a file the package author neither wrote nor can fix.

The permission preview reports the declared `dependencies` **and** `optionalDependencies` as `npmDependencies: { name, range, optional? }[]` (section 6), and **both** consent surfaces name every library before the person approves the network fetch: the app's install dialog (`features/marketplace/lib/format-permissions.ts`) and `dorkos install`'s terminal preview (`packages/cli/src/lib/preview-render.ts`). Both say "and everything they depend on", because the count is what the package declared and one declared library routinely pulls dozens more. `node_modules` stays out of `fileChanges` as it always has.

A new flow gets none of this for free — the call lives in each flow's `stage`, not in `runTransaction` (`services/shapes/fork.ts` shares the engine and must not npm-install). Step 2 of section 9 is where to add it.

### 5.2 Whose files these are (DOR-2245)

An install that passes `ownership` to `runTransaction` (all five flows do, through `lib/flow-ownership.ts`; the Shape fork does not):

1. **Stages beside the target** (`<target>.dorkos-stage-…`, same filesystem), not in `os.tmpdir()`, so activation is a true rename.
2. **Writes the record** (`lib/records/installed-files.ts`) into the staged tree, so it activates with the package. Anything the installer itself writes into the package's own files happens first, through `ownership.prepareStaged`: a `skillRef` schedule is injected into the staged `SKILL.md` there (DOR-2318), so the record holds that file as installed and an untouched update or an uninstall treats it as the package's. A legacy rebuild injects the old version's `skillRef` schedules into its fetched tree for the same reason. The record lists every shipped regular file and its SHA-256. The record never lists owned paths (`node_modules`, and `package-lock.json` when the npm step ran), the installer's own files, reserved paths, or an agent package's four identity files (`agent.json`, `SOUL.md`, `NOPE.md`, `MEMORY.md`), which DorkOS writes and which are the agent's.
3. **Rebuilds a missing record** for an install made before records existed (`lib/records/legacy-record.ts`). The sidecar's `commitSha` is fetched exactly (`fetchAtCommit`, by the install-time name so the `trees/` cache is reused).
   - The strict rule is tried first (`strictDifferences`, shared with Check files, §5.3).
   - On a miss the record is still trusted unless more than 10% and at least 3 of the present recorded files differ.
   - Otherwise, and when nothing can be fetched, a file is the package's only if an obtainable tree has the same bytes at that path. Every other live file is listed as `unproven` (why, the commit to compare with later, and each path) and kept as the person's (DOR-2322).
   - An update then gives each unproven file a `kept-unproven` notice, with one warning naming them, and records them on the new install with where each now sits.
   - An uninstall keeps them and returns them as `unproven`.
4. **Clones the person's files** from the live target into the staged tree (`lib/records/carry-over.ts`), applying the rule table in spec §4 (`planCarryOver`). An edited shipped file is replaced and saved as `<file>.dork-old` unless the package lists it in `userEditable`, in which case the person's copy stays and a changed default is saved as `<file>.dork-new`. Saved names never overwrite. Every saved copy is made inert (DOR-2340, `lib/saved-copies/`): its execute bits are cleared, and a saved FOLDER (a person's own folder the new version ships a file over, or the folder under a blocking file) goes one level under `.dork/saved/`, its path flattened with `__` (`.dork/saved/skills__mine.dork-old/`), because a folder left beside its original still matches `skills/<name>/SKILL.md` and Claude Code loads it (measured, dot-prefixed names too). Saved files stay beside their originals (nothing loads `SKILL.md.dork-old`), except a file in `bin/`, which also goes under `.dork/saved/` (`bin__tool.dork-old`): Git Bash on Windows runs a `#!` or `MZ` file there whatever its mode. The uninstall journal's rollback, the late-write pass and Check files follow the same rule. A boot pass (`migrate-saved-copies.ts`) fixes what earlier versions left, once per install root (the record's `savedCopies: 1`, set on every record made from a tree this version wrote, carried by an update only from a record that had it, and set by the pass; kept in the record so an uninstall leaves nothing behind), under the root's install lock: on global roots always, before anything loads them, and on project roots once Mesh is up, before the legacy-record sweep. It never moves a person's own folder: a `X.dork-old` folder moves only when it sits inside a location the package runs from (`EFFECT_BEARING_PATHS` plus plugin.json's declared paths) AND the record lists `X` or something under it. A saved `bin/X.dork-old` moves when `bin/X` is recorded too; every other saved file in those locations loses its execute bits. A root with no record is left alone. The kept-file list (DOR-2322) follows every move. A global package that was approved just before the pass, as it read then or as the old name-based `bin/` listing showed it, is recorded as approved as it reads afterwards (`saved-copies-consent.ts`): the pass only makes things inert, and nothing becomes approved that was not. `bin/` programs are disclosed by permission, not name (`isPathProgram`): an execute bit on POSIX; on Windows, which has none, what Git Bash runs (`.exe`/`.com`/`.bat`/`.cmd`, or a `#!` or `MZ` header). Saved names never overwrite. Collisions (file vs folder, case-only) are checked on disk. Special files are skipped and reported, symlinks recreated verbatim, timestamps kept. The live target is only read. A linked install is never walked.
5. **Late-write pass**, after activation and before the commit: anything written into the old install since step 4 (by an agent working during its own update, say) is brought over when its clone is untouched, or saved as `.dork-old`; deletions are honoured. A process whose working directory is the old install keeps writing there afterwards, and those writes go with the backup (documented residual).

Each flow copies the notices (`InstallResult.fileNotices`) onto its result, with one plain sentence each on `warnings`. Every flow creates the package's `.dork/data`, which `${CLAUDE_PLUGIN_DATA}` resolves to (`contributing/harness-sync.md`). A package may never ship a reserved path (`.dork/data/**`, `.dork/saved/**`, `.dork/secrets.json`, the installer's files, `*.dork-old`, `*.dork-new`): `validatePackage` refuses it (`RESERVED_PATH_SHIPPED`) and `stagePackageContents` strips it.

A marketplace **agent** keeps its identity: `createAgentWorkspace(input, meshCore, { marketplace: true })` adopts a readable `agent.json` (restoring a parked one first), writes `SOUL.md`/`NOPE.md`/`MEMORY.md` only where absent, does not re-announce an agent still on the team, and lifts a Mesh denial on its own folder. A same-named agent package from a different source (clone URL and subpath; the ref is ignored) sets the old identity files aside as `.dork-old` and starts fresh.

### 5.3 Verifying an install, and checking the files of older ones (DOR-2197, DOR-2320)

The record is also the answer to "is this still what was installed?" (spec `specs/marketplace-install-verification/`). Everything lives in `lib/integrity/`:

- **`verifyInstall(root)`** (`verify-install.ts`) reads the live folder against the record. A recorded file that differs is `changed`, one that is gone or no longer a regular file reached through real directories is `missing`, and an unrecorded file at or under an `EFFECT_BEARING_PATHS` entry, or a location the install's plugin.json declares, is `added`, because Harness Sync projects it. A `userEditable` file the person edited, or replaced with a folder or a link, is `customized`, which is not a modification. With no record, the status is `unknown` (`no-record`, `unreadable-record`, or `linked`). It is read-only and takes no lock. Hashes go through `cachedHashFile` (`file-hash-cache.ts`): the record's own `hashFile`, memoized while a file's `lstat` size, mtime, ctime and inode are unchanged. It adds no second hash. `withIntegrity(installations)` verifies a list four at a time.
- **Surfaces:** `GET /installed?verify=true` and `/installed/:name?verify=true`, the `marketplace_list_installed { verify }` MCP flag, and `dorkos marketplace installed --verify` (a FILES column) add `integrity` per installation. `dorkos doctor --deep` names, without paths, the changed packages and the older installs. The Installed view shows a row note from one verified request, never one per row: a disclosure counting edited, added and removed files, opening to their paths, and, only when an update is on offer, what it does to each (replaces edited files and keeps the person's copies, keeps added ones, puts back removed ones). The update-all confirm says the same per installation. Only the note's icon is coloured.
- **`rebuildRecordStrict(root)`** (`strict-record.ts`) gives an install made before records existed its record, and it never guesses:
  - It holds `withInstallTargetLock`, and re-checks inside the lock that there is still no record file.
  - It fetches the sidecar's exact commit through `stageInstalledCommit`, the same helper the tolerant rebuild uses, so both see the tree that install saw, `skillRef` schedules included.
  - It writes the record only when every recorded file (bar `userEditable` ones) is a regular file with the same bytes live.
  - Offline, with no exact commit (a local-path install), or on any mismatch, it writes nothing.
  - It has no byte-matching fallback, unlike `rebuildInstalledFiles`, which the update and uninstall paths use after trying this rule first.
  - A record that fallback only guessed (`inferred`) counts as no record: verify reports it `unknown` with reason `inferred`, and the sweep and Check files rebuild it strictly (DOR-2322).
- **Files an update kept unproven** (DOR-2322, `unproven.ts`). Verify names them in `integrity.unproven` (never in `added`), with whether Check files can sort them. `sortUnprovenFiles`, run only by Check files (`rebuildRecordStrict(root, deps, { sortUnproven: true })`, never by the sweep), fetches the earlier version the record names.
  - Under the lock, it sets aside each kept file that is a regular file with exactly that version's bytes at its old path, and that the current version does not ship. Those are leftovers an online update would have replaced. Setting aside is a rename to the first free `<path>.dork-old[.n]` (a reserved name nothing loads) with the execute bits cleared, never a delete, so an edit that lands between the comparison and the move survives in the moved file. A leftover already under a set-aside name stays put.
  - It keeps every other file as the person's, then drops the list.
- **Keep these as mine** (DOR-2341, `lib/integrity/keep-unproven.ts`, `lib/integrity/keep-files.ts`): for an install Check files can never sort (a local-folder install, or one whose recorded commit is gone), a person may claim the kept files. `POST /packages/:name/keep-files { keepKey, review?, projectPath?, installRoot? }` drops the record's `unproven` list under the install lock, and moves, renames and deletes nothing: the files then read as files the person added.
  - Person only, with the same bar as a held-back decision: an agent gets 403 `operator_only`, and under login anything but a session cookie gets `person_only`. There is no approval card, because it is the person's statement about their own files.
  - Bound to `keepKey` (`integrity.unproven.keepKey`): a digest of `record.package`, the installed version (install metadata `contentHash`, else `version`), and every kept file still present with its SHA-256 (a link with its target, anything else by its kind). It is recomputed under the lock, and a difference is 409 `conflict` with nothing written.
  - Ownership is not activation. For a global package held back from sessions, `review` (exactly as `GET /held-back` listed it) approves what the package discloses now, like a Review, through `recordHeldBackDecision`, under the same install lock as the keep, and only if the package is still that. Otherwise the files are kept and the answer says it still waits for a Review. Exposed as `dorkos marketplace keep-files <name>` and as the Keep these as mine button in the row's kept-files note.
  - Check files comes first. The app and the CLI offer keeping only where Check files cannot sort the files: the list names no earlier version (`check.source: 'local'`), or its last try could not download it (`last.outcome: 'fetch-failed'`), where it is the secondary action beside Check files. The server does not enforce this order; it is a person's call either way.
- **The list lasts** until Check files sorts it, or a person keeps the files. Every later update carries it through `placeUnproven` (whatever the old record was), mapping each file to where it now sits and keeping the path it had in the version the list was made against. An entry leaves only when the new version ships that file byte for byte. The uninstall reads it from any record.
- **Kept files that run.** `runningUnproven` is the list intersected with `addedEffectFiles`: kept files where a package keeps what it runs. Verify returns them as `integrity.unproven.running`, the update warning names them, the row note takes the amber weight, and the CLI FILES column says `(1 still runs)`.
- **Global consent.** A person's approval binds the content hash taken of the package as it arrived, before the update carried anything, so kept files are never in it. `globalConsentRecorder.settle` records the live declarations. So while a kept file runs, it records nothing: such a file was never in what the person was shown. `partitionGlobalPlugins` puts the files on the withheld entry (`keptRunning`), and the held-back note names them and points at Check files.
  - Nothing is removed when the version cannot be fetched or the record changed meanwhile.
- **The background sweep** (`legacy-record-sweep.ts`) runs `rebuildRecordStrict` on every legacy install after boot, one at a time. It is chained after the project install-recovery sweep in `index.ts`, and it covers the global roots plus every registered project's `.dork/` roots. What it cannot rebuild is left untouched until the next boot.
- **Check files** (DOR-2320): `POST /packages/:name/check-files { projectPath?, installRoot? }` runs `rebuildRecordStrict` on one installation and answers `{ outcome, message }`. `installRoot` narrows `locateInstallRoot` and can never widen it. It is `marketplace.check_files` on the capability mount: tier `act` with no permission area, so any caller may run it, on purpose. It writes only a record that must match the live files byte for byte. It deletes nothing: the only files it moves are byte-identical to a version the package itself shipped and that the current version no longer ships, and it moves them to a reserved `.dork-old` name. So it can stop a stale leftover from running, but it can never start anything or lose a person's file. It is also exposed as `dorkos marketplace check-files <name>`, as the Check files button on an older install's row, and as `checkPackageFiles` on the Transport. The last answer that recorded nothing is kept in memory (`check-results.ts`) and reported on the install's `integrity.check`, with `source: 'fetchable' | 'local'`, so the app shows the reason instead of a button that cannot help.
- **Exact means exact.** Besides every recorded file matching, the live folder must hold no unrecorded file where a package keeps what it runs (`addedEffectFiles`, which also covers the locations plugin.json declares). That rejects an extra skill and a case-only rename. `userEditable` entries are only trusted where `UserEditablePathSchema` accepts them (`validUserEditable`), whether read off an old manifest or a record. The fetch and staging run outside the install lock; only the re-check, the comparison and the write hold it. The sweep stops between installs on shutdown (an `AbortSignal`), and boot removes rebuild scratch folders older than an hour (`removeRecordTempLeftovers`).

### Why file-scoped and not git

The rollback operates on the install target directory using pure filesystem moves. That is deliberate: the install target is `<dorkHome>/plugins/<name>` or a project-local `.dork/` subtree (not `process.cwd()`), and installs write gitignored `.dork/` files that a `git reset` can neither restore nor remove. The superseded ADR-0231 rollback ran `git reset --hard` against `process.cwd()`, which protected the wrong tree, could not touch gitignored files, and destructively reverted every uncommitted tracked-file change in the whole repo (forcing every test to mock `isGitRepo`). ADR-0304 has the full rationale.

There is no `isGitRepo` mock and no `git reset --hard`. Tests exercise the engine against a temp `dorkHome`; the `_internal` export surfaces only filesystem helpers (`moveTargetAside`, `cleanupStaging`, `removePath`) for simulating cleanup or restore failures. The `install-adapter` flow still keeps its own compensating `removeAdapter` call, because a filesystem restore cannot reach the `relay-adapters.json` config file. Uninstall uses its own non-git staging + restore path, under the shared per-target lock.

The concurrency guarantees have their own suite (`__tests__/transaction-concurrency.test.ts`): it drives two real transactions against real temp directories and asserts on the **bytes that survive**, never on what the calls returned. Nothing there is stubbed, because the defect it pins is an interleaving of the engine's own steps — a mock of either step would only encode the hypothesis. A sequential test cannot fail any of those assertions.

## 6. Permission preview

Every install is preceded by a `PermissionPreview` — a complete inventory of what the package will do, built before any disk mutation. The full shape (`apps/server/src/services/marketplace/types.ts`):

```typescript
export interface PermissionPreview {
  /** What will be created on disk. */
  fileChanges: { path: string; action: 'create' | 'modify' | 'delete' }[];
  /** Extensions that will be registered. */
  extensions: { id: string; slots: string[] }[];
  /** Shell hooks the package registers with the harness, commands verbatim. */
  hooks: { event: string; matcher?: string; command: string }[];
  /** Hook declarations the package ships that could not be read. */
  unreadableHooks: { path: string; event?: string }[];
  /** Scheduled jobs that will be created, and what each may do unattended. */
  schedules: {
    name: string;
    cron: string | null;
    permissionMode: SchedulePermissionMode;
    startsEnabled: boolean;
  }[];
  /** Secrets the package will request. */
  secrets: { key: string; required: boolean; description?: string }[];
  /** npm libraries the install will fetch from the registry (section 5.1). */
  npmDependencies: { name: string; range: string; optional?: boolean }[];
  /** External hosts the package will contact. */
  externalHosts: string[];
  /** Other packages this depends on. */
  requires: { type: string; name: string; version?: string; satisfied: boolean }[];
  /** Conflicts with already-installed packages. */
  conflicts: ConflictReport[];
}
```

The builder (`services/marketplace/preview/permission-preview.ts`) walks the staged package and reads:

- `.claude-plugin/plugin.json` for declared skills / hooks / MCP servers.
- `.dork/extensions/*/extension.json` for slot registrations and declared secrets.
- `hooks/hooks.json` for the shell commands the package **declares**. Parsing mirrors `readPluginHooks` in `packages/harness/src/sources/installed.ts`, the reader that feeds Harness Sync, including its tolerance for both the `{ hooks: {…} }` wrapper and a bare `{ Event: […] }` object. Every declaration the preview fails to parse lands in `unreadableHooks`, because "declares hooks we could not read" is a worse signal than "declares no hooks" and the two must never render alike.

  The preview cannot be the only disclosure, because it runs BEFORE the install: a `hooks/hooks.json` that rots afterwards — a hand-edit, a partial write — reaches only the Harness Sync reader, and the CLI path has no approval gate to re-ask through. So `readPluginHooks` records every declaration it salvages around on the plugin as `unreadableHooks`, and the projector turns each one into a `ProjectionWarning` naming the file and the event, printed by `dorkos harness sync` (DOR-1724). The two sides disclose the same losses at the two moments they can happen.

  **Declared is not the same as projected, and the UI copy says so.** A package's hooks only reach a harness settings file when three things hold:
  1. the install is **project-scoped** — `installed.ts` records global installs as identity-only and never reads their hooks;
  2. the package is a **`plugin` or `skill-pack`** — `projector.ts` filters to `PROJECTABLE_PLUGIN_TYPES`, and an `agent` or `shape` lands outside `plugins/` so it is never scanned at all;
  3. a person has **approved that exact command set** for that project — `services/core/approvals/computer-asks/hook-card-ask.ts` (DOR-522) gates projection on the hook CONTENT rather than on the install, keyed by `<packageName>@<digest>`.

  The app's default install scope is global, so "will run" would over-claim in the common case; both preview surfaces therefore say the package **"declares"** these commands. The preview still reports them for every type and scope, because the file does land on disk, a later project-scoped install would surface them for approval, and under-reporting a shell command is the dangerous direction. The two surfaces answer different questions: the preview is what a person reads _before installing_, and the DOR-522 card is what they answer _before those commands can run_. Note that `packages/marketplace/src/package-validator.ts` has no `hooks` check, so nothing rejects a decorative `hooks/hooks.json` on a Shape or agent.

- `.dork/tasks/*/SKILL.md` for scheduled jobs (name, plus `cron`, `permissions` and `enabled` inside the file's `schedule:` block). Read with the unified skill schema since DOR-1486: a package still writing those fields at the top level declares no schedule at all, because nothing materializes or discovers one from there.
- `manifest.schedules` for a Shape's scheduled jobs. Both disclosed fields report what the install will ACTUALLY do, not what the manifest asked for, because two apply-time rules override it (DOR-607) and echoing the raw declaration would be wrong in the alarming direction:
  - `permissionMode` runs through `clampSchedulePermissionMode`, which lives in `services/tasks/schedule-permission-clamp.ts` — one function, imported by `apply-shape.ts` and by this preview rather than copied into either, so the preview cannot drift into warning about a `bypassPermissions` job the installer would never create.

    **The task SKILL.md path goes through the same clamp**, because both sources end at the same schedule row. `TaskStore.upsertFromFile` applies it too, so a package's `.dork/tasks/*/SKILL.md` cannot arm an unattended bypass any more than a Shape manifest can — a file on disk is nobody's approval, and the bar to write one is low (an agent already running in `acceptEdits` writes it with no prompt and no shell). The single exception is a bypass **already in the row**, kept only while that row is `active` and still holds the same prompt, cron and timezone the file carries, so the grant is bound to a live task doing the work a person approved rather than to a path. That exception is the one thing the preview under-reports (an unchanged reinstall over a task the person raised themselves); `readTaskSkills` names it in full.

  - `startsEnabled` reads `startEnabled`. The retired `startDisabled` is deliberately not consulted: it survives in the schema only so apply-time can tell an author it is stale, and inverting an absent key would report every schedule in a modern manifest as starting switched on.

  `apply-shape.ts` may still force a schedule off when its bound agent is missing at apply time, which the preview cannot know in advance, so a `true` remains the more permissive of the two outcomes.

- `.dork/adapters/*/manifest.json` for adapter requirements.
- `package.json` at the package **root** for `npmDependencies` — the `dependencies` and `optionalDependencies` the install will download (section 5.1). Nested workspaces are not chased, and `node_modules` stays out of `fileChanges`.
- The `requires` field on the top-level manifest for dependency resolution against the installed set.

It then delegates to the conflict detector (section 7) and attaches the result to `preview.conflicts`.

The CLI renders the preview to the terminal and prompts for confirmation unless `--yes` is set. The HTTP API returns the preview verbatim via `POST /api/marketplace/packages/:name/previews`, and the marketplace extension UI (spec 03) will render it inside the dialog before the user approves.

## 7. Conflict detection

The conflict detector (`services/marketplace/preview/conflict-detector.ts`) compares a staged package against the active scope — the global `${dorkHome}`, or a project's `${projectPath}/.dork` — and returns a list of `ConflictReport`s. Errors block install unless `--force` is passed. Warnings surface in the preview but never block.

Every installed-side read walks **all** of that scope's install roots, never a hardcoded `plugins/`: the package-name check (over `INSTALL_ROOT_DIRS`), and the bundled-extension and bundled-`SKILL.md` reads (over `installRootsUnder()`). Reading only `plugins/` for extensions and skills was an instance of the pattern DOR-994 removed elsewhere, and it hid real collisions — a Shape installs under `shapes/` and `ShapeInstallFlow` compiles every inline extension it bundles, so a plugins-only read could never see one (DOR-1776).

`services/tasks/task-file-update.ts` was the last plugins-only holdout and was fixed in DOR-1789, but it asks the question differently because it decides whether DorkOS may **write** a schedule's file. Since DOR-2272, `packageOwnershipOf` answers it from the installed-files record:

- **Candidates.** The file's install root is found three ways, any of which may name it: under a `plugins/` or `shapes/` root, under an `agents/` root (the first segment below the root in both cases), and the owning agent's own directory from `meshCore.getProjectPath(agentId)`. The agent probe is the only way to reach a **project-scoped** agent package (its `<repo>/.dork/agents` root is not derivable from anything the route holds); the root walks are the only ways that survive **without mesh** (mesh down, an agent that left the registry, a file another agent's skills root links into).
- **With a record.** The file is the package's exactly when the record lists it (in `files` or under `ownedPaths`) and it does not match `userEditable`: that is "the next update puts the package's copy back" (DOR-2245 §4). Whether the bytes still match is deliberately ignored, unlike `isProvenPackageFile`: an edited shipped file is still replaced. A record left by an uninstall (`uninstalledAt`) claims nothing.
- **Without a record** (installed before DOR-2245 and not updated since) the DOR-1789 answer stands for that install: location alone for `plugins/` and `shapes/`, which hold nothing a person put there, and a `.dork/manifest.json` or `.dork/install-metadata.json` marker for an `agents/` install or the agent's own directory, since that root also holds every agent a person makes, DorkBot included.
- Any candidate claiming the file is enough, so a plugin installed inside an agent package's directory is still claimed by its own record.

Both task doors ask this one question. `update-task-file.ts` refuses to rewrite a package-owned file (its switch and timing still land on the row, FB-26 and DOR-2302), and `create-task.ts` asks it about the file it is about to write: under a recorded agent package a new name is the person's and is made in the agent's own `.agents/skills/`, where it survives every update, while a name the record lists, or any name under an install with no record, is refused with a sentence saying why and what to do. Discovery asks it too (`packageOwnershipInRoot`), so the sync and the doors never disagree about whose a file is, and keeps the answer on the task row (`package_owned`): the app shows it before an edit, and when a file stops being a package's, the sync keeps the person's switch from the row and writes it into the file (`carrySwitchIntoReleasedFile`). Deleting a package's schedule is still allowed. A separate preserved task root for person-made schedules (DOR-1791's T3) was not built: DOR-2245 already keeps every unrecorded file. If a later package version ships a schedule under a name the person already used, the update saves the person's copy as `SKILL.md.dork-old` and says so (DOR-2245 row 10).

Those roots are not exclusively the marketplace's. `${dorkHome}/agents/` holds every agent DorkOS creates (`lib/agents-home.ts`), hand-made ones included, and installed agent packages land among them — which is what the detector wants, since a hand-made agent's skill collides with an incoming package's just as hard as a marketplace one's would.

A package's own installed copy is filtered out of all three comparisons (slot, skill-name, cron) so a reinstall never conflicts with itself. Identity there is `installKey()` — install root **plus** name — never the bare name: an installed `agents/flow` and an incoming `plugins/flow` are different packages that coexist by design, so a name-only filter would suppress a genuine collision between them.

The six collision rules:

| #   | Type             | Severity | Rule                                                                                                                                                                                                                                                                                                                                                          |
| --- | ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `package-name`   | warning  | A directory with the same name already exists under one of `${scope}`'s install roots (`plugins/`, `agents/`, `shapes/`). All three paths — same-root reinstall, same name in a different root, and an agent-local install shadowing a global one — are non-blocking warnings: ADR-0304 made overwrite installs atomic, so none of them dead-ends an install. |
| 2   | `slot`           | warning  | A staged extension binds the same `slot` + `priority` as an installed extension. Last-installed wins — the detector flags but does not block.                                                                                                                                                                                                                 |
| 3   | `skill-name`     | error    | A staged `SKILL.md` has the same `name` as an installed one at the same scope. Tasks share this rule because only `SKILL.md` exists today; a separate task manifest is not yet defined.                                                                                                                                                                       |
| 4   | `cron-collision` | warning  | A staged task's cron expression shares the same minute field as an installed one. Heuristic — no AST parsing in v1.                                                                                                                                                                                                                                           |
| 5   | `adapter-id`     | error    | An adapter package's `adapterType` matches an already-configured adapter `id` from `AdapterManager.listAdapters()`.                                                                                                                                                                                                                                           |
| 6   | `task-name`      | —        | Folded into rule 3.                                                                                                                                                                                                                                                                                                                                           |

The detector is best-effort: malformed JSON, missing files, and unreadable directories are silently skipped so a broken corner of the install tree cannot block a legitimate install. If you need strict validation, the package validator is the right layer; the detector is only a pairwise comparison against the already-installed set.

`ConflictDetector` takes `dorkHome` and an `AdapterManager` instance via its constructor, honouring `.claude/rules/dork-home.md` (no fallback chains). The detection context argument has its own `dorkHome` field for spec parity, but the constructor value is authoritative.

## 8. Cache layout

All marketplace caching lives under `${dorkHome}/cache/marketplace/` and is managed by `services/marketplace/cache/marketplace-cache.ts`. See [ADR-0232](../decisions/0232-content-addressable-marketplace-cache-with-ttl.md) for the dual-TTL rationale.

```
${dorkHome}/cache/marketplace/
├── marketplaces/
│   └── dorkos-community/
│       ├── marketplace.json    # Last-fetched copy (TTL governed)
│       └── .last-fetched        # ISO timestamp stamp
└── trees/
    ├── code-review-suite@<40-hex commit>/            # Exactly that commit's tree
    └── flow@<40-hex commit>~<12-hex digest>/         # A git-subdir entry: sparse,
        └── plugins/flow/                             #   only the package's directory
```

Two cache disciplines side by side:

- **`marketplace.json` — 1h TTL.** Past the TTL, the cached entry is still served but flagged `stale: true` so the caller can choose to refresh in the background. On network failure, the stale entry is served verbatim — this is the offline fallback.
- **Package trees — never expire, but are swept.** The tree of commit `a1b2c3d…` is the same today, tomorrow, and a year from now, so a TTL would only ever make things worse. What bounds them is retention (below); `dorkos cache clear` wipes everything.

**Retention** ([ADR 260923-193906](../decisions/260923-193906-package-cache-sweeps-itself-on-write.md), DOR-2249, `services/marketplace/cache/package-cache-retention.ts`). An entry is kept when any of these holds, and a sweep removes it otherwise:

1. **In use:** it was handed out in the last `IN_USE_GRACE_MS` (15 minutes). `getPackage`, `materializePackage`'s fast path and the landing of a fetch stamp the entry's mtime, so an entry's mtime (`CachedPackage.lastUsedAt`) is its last use. The cache enforces this itself in `removeUnused`; no caller can waive it. Stamping is best-effort: a tree DorkOS can read but not stamp (root-owned, read-only disk) is still served.
2. **Recorded:** an installation records its commit (`commitSha`, plus `sourceKey.subpath` when present; a sidecar without a `sourceKey` protects every entry at that commit). Matched by commit, never by name: a direct `name@url` install keys the cache by the typed name, while the sidecar records the manifest's. Rebuilding an install's file record fetches this commit (DOR-2245).
3. **Newest of an installed package:** among the entries rule 2 does not already keep, the most recently used of each `(name, subfolder digest)` group an installation belongs to — the staged update when one is pending. Excluding rule 2's entries means re-reading the installed commit never costs the staged update its place; after an update is applied, the superseded tree can hold this slot until the next update is staged. Groups nothing installed belongs to keep nothing beyond rule 1, so browsing and previewing never pin entries.

The cache therefore holds at most two entries per installed package. `PackageCacheRetention` is the one owner: `MarketplaceCache.onEntryWritten` fires after a fetch lands a new entry (the only way the cache grows), and the owner runs a sweep; it also sweeps once at startup and on `POST /cache/prune` (`dorkos cache prune`). Sweeps are coalesced — one runs, at most one waits, and every request in between shares it — so a 20-package update check costs one or two. There is no timer and no size budget: the rule already bounds the cache by what is installed. Uninstalling frees disk at the next sweep, not immediately.

**What installs record is read strictly** (`listRecordedTrees`), because a sweep deletes whatever that read misses. It reads the global install roots, every registered agent's project, and the **project install record** (`lib/project-install-index.ts`, `<dorkHome>/marketplace/project-installs.json`). The installer writes one entry there per install that lands inside a project (`recordProjectInstall`, called from `MarketplaceInstaller.install` right after the sidecar, best-effort), with its commit and subfolder. That is how installs in folders that are not registered agents — including those an unregistered agent left behind — are found. The sweep removes nothing, and logs why (`POST /cache/prune` answers 503), when: the agent registry is unavailable; a registered agent's project folder is missing (an unplugged drive looks exactly like this); an install root or a sidecar exists but cannot be read; or a sidecar or the record does not parse. A folder that does not exist is simply empty, and the install engine's own siblings (`isInstallSiblingName`, such as a crash-left backup) are skipped: they are bookkeeping, and a restored one is read as an install from then on. A recorded install that cannot be reached is protected by its record, which is dropped only when its project folder exists and its install folder does not (it was uninstalled) — never on an error. The drop is a compare-and-delete inside the record's write chain: it re-checks that the install folder is still missing and that the record still names the commit the sweep read, so a reinstall that recorded in between keeps its record. A deleted project's records stay (they look like an unplugged drive) and pin their commits' trees, a small bounded leak. Writes are fsynced before their atomic rename; a record file that still does not parse stops sweeps until the next project install moves it aside to `project-installs.json.corrupt-<time>` and starts fresh. Project installs made before the record existed are found only through the agent registry.

**A paused cleanup is visible.** `PackageCacheRetention.status()` keeps the last sweep's outcome, and `GET /cache` returns it as `cleanup: { paused, reason, since }` (`reason` is a plain fragment such as `couldn't read /Volumes/Work/app (the folder is missing)`). `dorkos cache list` prints `Automatic cleanup is paused: <reason>` while it is. The pause is logged at warn once per change of reason, not on every sweep, and its end at info. A missing registered-agent folder normally stops pausing within a day, when the mesh reconciler removes the unreachable agent (24 hours).

Concurrency: every reader of a cache entry is in this server process (one server holds a data directory, `lib/instance-lock.ts`). "Exists? stamp it" (both read paths and the landing of a fetch) and "still unused? rename it aside" (a sweep) run under one in-process lock (`exclusive`, a promise chain), so a sweep can never remove an entry between a reader's check and its stamp, and the grace covers the reader afterwards. A swept entry is renamed to `trees/.tmp-prune-<uuid>` and deleted outside the lock; `removeLeftovers` deletes any a crash left. Sizes (`lib/directory-size.ts`, also used by `GET /cache`) never follow symlinks: git keeps them, and `a -> .` would otherwise walk for ever.

**An entry's key is the commit its checkout holds** ([ADR 260923-162950](../decisions/260923-162950-cache-entry-keyed-by-the-verified-checkout.md), DOR-2248). There is one way in, `MarketplaceCache.materializePackage(name, expectedSha, subpath, fetch)`: the fetch populates a temp directory and returns the commit it checked out, the cache names the entry after that commit, and it refuses anything that is not a full commit id (`isFullCommitSha`). `expectedSha` only short-circuits a tree already cached under it and de-duplicates concurrent fetches. So no entry is ever keyed by a lookup, a placeholder, or a guess. A sparse checkout is a different tree from the whole repository at the same commit, so a `git-subdir` entry's key carries the first 12 hex digits of its subfolder's SHA-256 (`flow@<sha>~<digest>`), and `getPackage` takes the subfolder too. Entries from before this rule lived under `packages/`; nothing reads them. At startup, before any route exists, the server calls `removeLeftovers`, which deletes that directory and any `trees/.tmp-fetch-*` or `trees/.tmp-prune-*` a crash left behind.

**How a tree is fetched** (`lib/git/git-tree.ts`, with `lib/git/git-runner.ts`, behind `PackageFetcher.fetchGitTree`, which all three git forms share):

1. **Resolve the ref exactly** (`lookupRemoteRef`): a full commit id is itself; `HEAD` is the default branch; a `refs/…` name is taken as written; any other name is `refs/heads/<ref>`, then `refs/tags/<ref>` (the order `git clone --branch` uses), with an annotated tag peeled to its commit. `git ls-remote` is asked for those qualified names, never the bare name, because it matches the tail of every ref (`main` also returns `refs/heads/x/main`). A ref the remote lacks throws `GitRefNotFoundError`; a remote that cannot be asked throws `GitRemoteUnreachableError`. Nothing is fetched in either case.
2. **Fetch that commit by id**: `git init`, a temporary remote, and `git fetch --depth=1 <commit>`. A push after the lookup cannot change what arrives. A `git-subdir` subpath is first tried as a blob-filtered partial clone with a sparse cone (`sparse-checkout init --cone`, then `set`), so only the package's own files download.
3. **Fallback** only when the server refuses an unadvertised object (protocol v0 without `uploadpack.allowReachableSHA1InWant`). Such a server also refuses a partial checkout's lazy blob requests, so a partial clone that fails in any way starts over unfiltered, once. Unfiltered, a refused commit falls back: a named ref fetches the exact refname and keeps whichever commit arrives (the ref moved; the entry and the record follow the tree); a pinned commit fetches every branch and tag and then requires the commit, else `GitCommitNotFoundError`.
4. **Verify**: check the commit out; require no `error:` line from the checkout, `git rev-parse HEAD` equal to the commit, and an empty `git ls-files --deleted` (git 2.30–2.36 can exit 0 from a checkout whose lazy blob fetch was refused, with `HEAD` right and the file missing); remove `.git`; return the commit. Any failure is a `GitFetchError` with git's reason, tokens redacted.

Every git call keeps the marketplace's posture: `assertSafeGitRemote` first, `hardenedGitEnv`, argv arrays, and `--end-of-options` before every author-supplied value. The GitHub token goes only to a GitHub host, as an `http.<origin>/.extraHeader` passed through `GIT_CONFIG_COUNT` (`gitHubAuthConfig`), so it is on no command line and in no `.git/config`; the token is resolved at most once a minute. A source with no ref is fetched at `HEAD`, the repository's default branch.

**Git floor, measured, not assumed.** `scripts/git-floor-probe.sh` replays the exact command sequence in Docker. git 2.26 through 2.49 pass (alpine/git 2.26.2, 2.30.0, 2.34.2, 2.36.3, 2.40.1, 2.43.0, 2.45.2, 2.49.1; Ubuntu 24.04's 2.43.0). git 2.24 has no `sparse-checkout`. Two version traps shaped the commands. `checkout --detach` rejects `--end-of-options` up to 2.43, so the checkout names the verified commit bare. And `sparse-checkout set --cone` leaves cone mode off before 2.35, so cone mode is set with `init --cone` first. Git 2.26 also refuses a filtered fetch into a fresh repository, so the partial-clone settings are written by hand. The token header needs git 2.31, when `GIT_CONFIG_COUNT` arrived. On git older than 2.31, which cannot read config from the environment, the token is embedded in the remote URL instead, exactly as `execGitClone` does (`withGitHubToken`); the installed git's version is read once per process (`git --version`, vendor suffixes such as Apple Git's tolerated), and an unreadable version takes the URL form, which works on every git. That URL lives only in the temporary repository's `.git`, which is removed before the tree is cached, with the temp directory on failure, and by the startup sweep after a crash; git's messages are redacted. With `PROBE_TOKEN` and `PROBE_PRIVATE_REPO` set, the probe authenticates both ways against a private repository (measured: 2.26.2 and 2.30.0 by URL, 2.49.1 by header) and checks the token is gone once `.git` is. Re-run the probe whenever `git-tree.ts` changes a git command; `git-tree-guards.test.ts` pins the argv it measured.

**Every git call leads with the hardening (DOR-2326).** `git-tree.ts` and `execGitClone` put `-c safe.bareRepository=explicit -c core.fsmonitor= -c core.hooksPath=/dev/null` (`NUL` on Windows) ahead of every subcommand, from `internalGitArgs()` in `lib/git-safety.ts`, and `hardenedGitEnv()` carries the same settings in the environment. Argv is the copy that counts: git before 2.31 ignores the environment one. `core.fsmonitor` is empty rather than `false` because git before 2.36 reads it as a program's path and would run one named `false`. `safe.bareRepository` is ignored before 2.38, so on older git only the other two apply; the probe runs every step through a wrapper that adds all three, and 2.26.2, 2.30.0, 2.40.1 and 2.49.1 pass with them. Staging (`stage-package.ts`) drops every `.git`, folder or file, at any depth, and the content hash leaves them out; the validator refuses a root shaped like a repository (`GIT_REPOSITORY_SHAPED`).

`PackageFetcher.fetchAtCommit({ packageName, sourceKey, commitSha })` fetches one exact commit whatever ref the source names: the way to rebuild an install recorded at a commit its branch has since moved past.

Torn-write safety: `writeMarketplace` writes `marketplace.json` before stamping `.last-fetched`, so a crash mid-write leaves the cache in a "no stamp → cache miss" state rather than serving stale content with a fresh timestamp.

Scoped package names are handled correctly: `parsePackageDirName` uses `lastIndexOf('@')`, so `@scope/pkg@deadbeef` splits into `@scope/pkg` + `deadbeef`.

## 9. Adding a new install flow

A concrete recipe for a hypothetical `theme` package type.

**Step 1 — Update the package type schema in `@dorkos/marketplace`.**

Add `'theme'` to `PackageTypeSchema` in `packages/marketplace/src/package-types.ts` and define a `ThemeManifestSchema` in `packages/marketplace/src/manifest-schema.ts` extending `BasePackageManifestSchema` with any theme-specific fields.

**Step 2 — Create `services/marketplace/flows/install-theme.ts`.**

Match the existing flow constructor pattern. At minimum:

```typescript
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { ThemePackageManifest } from '@dorkos/marketplace';
import type { Logger } from '@dorkos/shared/logger';
import { atomicMove } from '../lib/atomic-move.js';
import { installStagedNpmDependencies } from '../lib/npm-dependencies.js';
import { stagePackageContents } from '../lib/stage-package.js';
import { runTransaction } from '../transaction.js';
import type { InstallRequest, InstallResult } from '../types.js';

export interface ThemeFlowDeps {
  dorkHome: string;
  logger: Logger;
}

export class ThemeInstallFlow {
  constructor(private readonly deps: ThemeFlowDeps) {}

  async install(
    packagePath: string,
    manifest: ThemePackageManifest,
    opts: Pick<InstallRequest, 'projectPath'>
  ): Promise<InstallResult> {
    const installRoot = path.join(this.deps.dorkHome, 'themes', manifest.name);
    const warnings: string[] = [];

    const result = await runTransaction<InstallResult>({
      name: `install-theme-${manifest.name}`,
      target: installRoot,
      stage: async (staging) => {
        await stagePackageContents(packagePath, staging.path, this.deps.logger);
        // Section 5.1 — a package that declares npm `dependencies` gets them
        // installed on the staged tree. Not in `runTransaction`, so the flow
        // has to ask for it; skipping it ships a package that cannot run.
        warnings.push(
          ...(await installStagedNpmDependencies({
            stagingDir: staging.path,
            installPath: installRoot,
            logger: this.deps.logger,
          }))
        );
      },
      activate: async (staging) => {
        await mkdir(path.dirname(installRoot), { recursive: true });
        await atomicMove(staging.path, installRoot);
        return {
          ok: true,
          packageName: manifest.name,
          version: manifest.version,
          type: 'theme',
          installPath: installRoot,
          manifest,
          warnings: [...warnings],
        };
      },
    });

    return result;
  }
}
```

Always use `atomicMove` instead of raw `fs.rename` — see section 13.

**Step 3 — Add to `MarketplaceInstaller`'s dispatch switch.**

In `services/marketplace/installer/marketplace-installer.ts`:

```typescript
case 'theme':
  return this.deps.themeFlow.install(packagePath, manifest, req);
```

The switch is exhaustive — TypeScript will refuse to compile until the new case is handled. Add `themeFlow: ThemeInstallFlow` to `InstallerDeps` as well.

**Step 4 — Wire it in `apps/server/src/index.ts`.**

Construct a `ThemeInstallFlow` under the existing conditional marketplace router mount block (the block gated on `if (extensionManager && adapterManager)`), pass it into the `MarketplaceInstaller` deps object, and you're done. The HTTP routes and CLI commands already dispatch generically via `installer.install(req)` — no changes needed there.

**Step 5 — Add a test fixture under `services/marketplace/fixtures/`.**

Create `fixtures/valid-theme/` with a minimal `.dork/manifest.json`, the theme's payload, and whatever the validator requires. Mirror the structure of `valid-plugin/`.

**Step 6 — Add a flow test.**

Stage a fixture package in a tmp dir, drive the flow against a temp `dorkHome`, and assert the install root ends up populated. Cover the failure path too: make `activate` throw (e.g. a compile or registration error) and assert that a fresh install leaves no residue at the target, and that an overwrite install restores the previous contents. No `isGitRepo` mock is needed, because the transaction engine is file-scoped and touches only the target and a temp staging dir. See section 5.

**Step 7 — Add an integration test.**

Drive the real `MarketplaceInstaller` end-to-end against the new fixture and a temp `dorkHome`. Reuse `buildInstallerForTests` from `integration.test.ts` and assert that the expected files exist after install.

**Step 8 — Add a conflict rule if relevant.**

If the new type introduces its own collision class (e.g. theme IDs must be globally unique), add a new rule and type to `conflict-detector.ts` and extend the `ConflictReport.type` union in `types.ts`.

## 10. HTTP API reference

All endpoints mount under `/api/marketplace/*`, served from the Hono `/api` app by the capability mount. Each one is a capability in `apps/server/src/services/marketplace/doors/`. Every response is JSON.

| Method | Path                            | Body                                                         | Response                                                                                                                                             |
| ------ | ------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/sources`                      | —                                                            | `{ sources: (MarketplaceSource & { lastFetch })[] }`; `lastFetch` is `never` / `fetched` / `failed` / `stale` (DOR-2324)                             |
| POST   | `/sources`                      | `{ name, source, enabled? }`                                 | `MarketplaceSource & { listing }` (201); `listing` is `{ fetched: true, packageCount }` or `{ fetched: false, reason }`                              |
| DELETE | `/sources?name=<name>`          | —                                                            | 204; also forgets the source's cached listing (`MarketplaceCache.removeMarketplace`) and the update memos                                            |
| POST   | `/sources/refreshes`            | `{ name }` (strict)                                          | `{ marketplace, fetchedAt, stale, reason? }`; unreachable with a cached copy → `stale: true`; nothing cached → 502                                   |
| GET    | `/installed`                    | `?projectPath=<path>`                                        | `{ packages: InstalledPackage[] }` — cross-scope by default; see §16                                                                                 |
| GET    | `/installed/:name`              | —                                                            | `{ installations: InstalledPackage[] }` — one per scope; see §16                                                                                     |
| GET    | `/cache`                        | —                                                            | `{ marketplaces, packages, totalSizeBytes, cleanup: { paused, reason, since } }`                                                                     |
| DELETE | `/cache`                        | —                                                            | 204                                                                                                                                                  |
| POST   | `/cache/prune`                  | — (no options)                                               | `{ removed: [{ packageName, commitSha, path, lastUsedAt }], freedBytes }`; 503 when it cannot read every install                                     |
| GET    | `/packages`                     | —                                                            | `{ packages: AggregatedPackage[] }`                                                                                                                  |
| GET    | `/packages/:name`               | `?marketplace=<name>`                                        | `{ manifest, packagePath, preview, disclosed }`                                                                                                      |
| POST   | `/packages/:name/previews`      | `InstallRequestBody`                                         | `{ preview, manifest, packagePath, disclosed }` — `disclosed` is what an install is held to                                                          |
| POST   | `/packages/:name/install`       | `InstallRequestBody`                                         | `InstallResult`                                                                                                                                      |
| POST   | `/packages/:name/uninstall`     | `{ purge?, projectPath? }`                                   | `UninstallResult`                                                                                                                                    |
| POST   | `/packages/:name/check-files`   | `{ projectPath?, installRoot? }`                             | `{ outcome, message }`: records an older install's files from its exact commit, sorts files an update kept unproven, or says why not (§5.3)          |
| POST   | `/packages/:name/keep-files`    | `{ keepKey, review?, projectPath?, installRoot? }`           | `{ outcome, message, files?, approved? }`: a person keeps files an update couldn't sort as theirs; 403 for anyone else, 409 when they changed        |
| POST   | `/packages/:name/update-checks` | `{ projectPath? }` (strict)                                  | `UpdateResult` — advisory only                                                                                                                       |
| GET    | `/updates`                      | `?projectPath=<path>`                                        | `{ checks: InstallationUpdateCheck[] }` — advisory, one per installation, each newer version with `disclosed`                                        |
| POST   | `/updates`                      | `{ apply: true, targets, projectPath?, confirmationToken? }` | `{ checks }` with `applied` / `applyError`; 202 card for an agent; 409 `precondition_failed`                                                         |
| GET    | `/dev-links`                    | —                                                            | Every dev link and whether it is in force                                                                                                            |
| POST   | `/dev-links/previews`           | `{ path, scope, projectPath? }`                              | What linking that folder would do                                                                                                                    |
| POST   | `/dev-links`                    | `{ path, scope, projectPath?, replaceInstalled?, via? }`     | The new link's status (201); gated by `marketplace.link`, so an agent gets an approval card                                                          |
| DELETE | `/dev-links/:name`              | `?scope=&projectPath=`                                       | `DevUnlinkResult`: `restored` is `installed` (the set-aside copy is back) or `removed`; the person only (403 for an agent). Never deletes the folder |

Where `InstallRequestBody` is:

```typescript
{
  marketplace?: string;
  source?: string;
  force?: boolean;
  yes?: boolean;
  projectPath?: string;
  approvedDisclosure?: DisclosedEffects; // install only: the preview's `disclosed`, sent back (DOR-2306)
  approvedContentHash?: string; // install only: the preview's `contentHash`, sent back
  confirmationToken?: string; // an agent's retry after a person approved the card
}
```

Error mapping is centralised in `mapErrorToProblem()`, which answers a problem document (`application/problem+json`, see `contributing/api-reference.md`, "Errors"):

| Error class                                     | Status and code                                                |
| ----------------------------------------------- | -------------------------------------------------------------- |
| `InvalidPackageError`                           | 400 `invalid_request`, with `errors` and `codes`               |
| `ConflictError`                                 | 409 `conflict`, with `conflicts`                               |
| `DisclosureChangedError`                        | 409 `precondition_failed`                                      |
| `PackageNotInstalledError`                      | 404 `not_found`                                                |
| `PackageNotInstalledForUpdateError`             | 404 `not_found`, with `packageNames` and `installPaths`        |
| `GitRefNotFoundError`, `GitCommitNotFoundError` | 404 `not_found`                                                |
| `GitRemoteUnreachableError`, `GitFetchError`    | 502 `upstream_unavailable`                                     |
| `PackageNotFoundError`                          | 404 `not_found`                                                |
| `MarketplaceNotFoundError`                      | 404 `not_found`                                                |
| `DevLinkError`                                  | its status (412 `precondition_failed` when the folder changed) |
| (anything else)                                 | 500 `internal_error`                                           |

SSE streaming for clone progress is planned (the spec mentions it following the `discovery/scans` pattern) but deliberately not shipped with this spec — a half-implemented SSE is worse than a unary JSON response that works. A follow-up `POST /packages/:name/install/stream` variant will land in a dedicated task. The current `POST /packages/:name/install` handler has a `// TODO` marker for the wiring point.

`apps/server/src/startup/marketplace.ts` sets `honoDeps.marketplace` under the conditional `if (extensionManager && adapterManager)` block, and `apps/server/src/http/hono-api.ts` reads it: marketplace routes only answer when both the extension subsystem and the adapter manager have initialised, matching how tasks / relay / mesh routes are conditionally mounted. When the marketplace does not start on a personal computer, a stand-in (`routes/marketplace-off.ts`) is mounted in front of them and answers every `/api/marketplace` call with a 503 problem document whose `detail` is one sentence saying why, so the CLI never reads the missing group as an older server (DOR-4777). The code is `marketplace_needs_relay` when Relay is turned off (the **Agent messaging** switch, `relay.enabled`, or `DORKOS_RELAY_ENABLED=false`, which the sentence names when it is the cause), and `marketplace_not_started` when Relay was on but extensions or Relay failed to start. Both codes live in `MARKETPLACE_OFF_CODES` (`@dorkos/shared/constants`). Every CLI command that calls `/api/marketplace` already prints the sentence through its normal error path (`dorkos call marketplace.*` and the `/mcp` `marketplace_*` tools are not covered: with the marketplace off they answer unknown capability or no such tool); only `dorkos update <name>` checks the codes (`isMarketplaceOff` in `packages/cli/src/lib/package-commands.ts`), so a whole-marketplace refusal is not printed as one package's "could not check" row.

## 11. CLI command reference

All marketplace CLI subcommands are thin HTTP clients that talk to a running DorkOS server via the API above. Server URL precedence: `DORKOS_PORT` env var → `~/.dork/config.json` → default 4242. None of them starts a server; an unreachable one is an error (`Cannot reach DorkOS server at …`).

**One home: `dorkos marketplace <verb>`.** Package management and source management share the `marketplace` namespace (`commands/marketplace-dispatcher.ts`), matching every other multi-verb domain in the CLI (`cache`, `agent`, `connections`, …) and keeping a bare `dorkos update` from reading as "update DorkOS". The top-level `dorkos install`, `dorkos update` and `dorkos uninstall` are permanent shorthand: `cli.ts` hands them to the same dispatcher, so both spellings run one handler and print one help text (`__tests__/marketplace-shorthand.test.ts` pins that). Usage and error lines name the canonical form. There is no top-level shorthand for `installed` or `outdated`.

```bash
# Install (shorthand: dorkos install)
dorkos marketplace install <name>                         # Latest from any configured marketplace
dorkos marketplace install <name>@<marketplace>           # Specific marketplace
dorkos marketplace install <name> --source <url>          # Direct git or marketplace.json URL
dorkos marketplace install --force <name>                 # Override conflict warnings
dorkos marketplace install --yes <name>                   # Skip confirmation prompt (CI / non-TTY)
dorkos marketplace install --project ./apps/web <name>    # Project-local install

# Uninstall (shorthand: dorkos uninstall)
dorkos marketplace uninstall <name>                       # Remove package, preserve secrets/data
dorkos marketplace uninstall --purge <name>               # Remove everything including data
dorkos marketplace uninstall --project ./apps/web <name>  # Project-local uninstall

# Update (shorthand: dorkos update)
dorkos marketplace update                                 # Check every installation (one request)
dorkos marketplace update <name>                          # Check one package
dorkos marketplace update --apply <name>                  # Print what it runs, ask, then update exactly that
dorkos marketplace update --apply [--yes]                 # Same for every available update (one check, one apply)
dorkos marketplace update --apply --approval <token>      # Retry an agent's update a person approved

# What is installed, and what is behind
dorkos marketplace installed [--project <p>] [--json]     # GET /installed: one row per installation
dorkos marketplace outdated [--project <p>] [--json]      # GET /updates: stale + unchecked only; exit 0/1/2

# Marketplace source management
dorkos marketplace add <url> [--name=<n>]                 # Add a marketplace source
dorkos marketplace remove <name>                          # Remove a source
dorkos marketplace list                                   # List configured sources
dorkos marketplace refresh [<name>]                       # Force-refetch marketplace.json

# Cache management
dorkos cache list                             # Show cache counts and total size
dorkos cache prune                            # Remove cached packages no install needs (also automatic)
                                              # (`cache list` says when automatic cleanup is paused, and why)
dorkos cache clear -y                         # Wipe the entire cache (requires -y/--yes in non-TTY)
```

`cache prune` runs the same sweep the server runs after every fetch (section 8) through `POST /api/marketplace/cache/prune`, and takes no options. Its old `--keep-last-n` (and the endpoint's `keepLastN`) were removed in DOR-2249: a per-name "keep N" deleted the commits installs record.

`dorkos cache clear` requires an explicit `-y`/`--yes` flag in non-interactive mode and prompts interactively otherwise. The confirmation prompt follows the same TTY-aware pattern as `lib/confirm-prompt.ts` used by the install flow.

`dorkos marketplace add <url>` derives a default name from the URL's last path segment (minus `.git`, shaped into a name the server accepts, so `.github` becomes `github`); pass `--name` as the explicit escape hatch. After saving, `POST /sources` fetches the new source's listing once through `fetchNewSourceListing` (`services/marketplace/sources/source-listing.ts`), which calls the same `PackageFetcher.fetchMarketplaceJson` the refresh route calls: the same URL policy, the same `MARKETPLACE_JSON_TIMEOUT_MS` deadline, an in-place read for `file://`, held to the directory boundary with no link followed below the folder, except the personal marketplace's own real folder (`sources/local-source.ts`, DOR-2138; a package from such a source is checked the same way in `source-resolvers/relative-path.ts`), the same plain-words failure reasons, and the same cache write. So the first install from a new source does not need a refresh first (DOR-2304). Two differences keep `fetched: true` honest, because listings are cached by source **name**: the add first forgets anything cached under that name (`MarketplaceCache.removeMarketplace`, which also clears caches that removals made before DOR-2304 left behind), and it fetches with `{ staleFallback: false }`, so an old copy never passes for a fresh one. `DELETE /sources?name=` forgets the listing too, and clears the update check's memos. A source added with `enabled: false` is not fetched, though the name's old listing is still forgotten first. A new source's name must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$` (`MarketplaceSourceManager.add` throws `InvalidSourceNameError`, answered as a 400), because the name keys the cache directory that removal deletes; `x/..` named the cache root itself. Names already on disk are not re-checked, so an older config still loads; `assertContainedIn` refuses a path equal to its root, and `readMarketplace` treats such a name as a cache miss. **Last-fetch record (DOR-2324).** `PackageFetcher.fetchMarketplaceJson` is the one door every listing fetch goes through (add, refresh, the browse list, the update check, the MCP tools), so it writes how each attempt went to `.last-check.json` beside the cached listing (`MarketplaceCache.writeFetchStatus`: `{ startedAt, checkedAt, ok, reason?, packageCount? }`), best effort. The write is atomic and a read-modify-write under `withFileLock`: attempts finish out of order, so a record for an attempt that STARTED earlier than the one on disk is dropped, and a failure keeps the count of the copy still listed. A failure is recorded even when an old copy is then served. It lives in the cache, not in `marketplaces.json` or `config.json`: it is derived state, rewritten on every fetch, and dropped with the listing by `removeMarketplace` and by clearing the cache, so no config migration is involved. `describeLastFetch` pairs it with the copy's `.last-fetched` stamp (`readMarketplaceFetchedAt`, which does not parse the listing; the count comes from the record) for `GET /sources` and the `marketplace_list_marketplaces` MCP tool. A failure whose attempt started before the copy on disk was written reads as `fetched`. The states: `failed` (no copy), `stale` (the copy's `copyFetchedAt` and count), `fetched`, or `never`; a copy with no record (cached before DOR-2324) reads as `fetched` at the copy's date. The app's rows and `dorkos marketplace list` draw from it, so a failure survives a reload and every window agrees. Refresh (`refreshSourceListing`) is "check now": it fetches with `{ staleFallback: false }`, and when that fails with a copy cached it answers that copy with `stale: true`, the reason and the copy's `fetchedAt`; the CLI and the app say "couldn't reach it, still showing the last copy" and the CLI exits 1. The fetch never throws: a failure comes back as `listing: { fetched: false, reason }` with the source still saved. `reason` is written for a person: `fetchMarketplaceJson` turns a 404 into "there's no marketplace listing at that address" and unwraps undici's bare `fetch failed` through `cause.code` (`ENOTFOUND`, `ECONNREFUSED`, …), which refresh shares. The CLI prints the reason and the `dorkos marketplace refresh <name>` line that retries; the app's sources page shows it on the source's row, next to a Refresh button (`Transport.refreshMarketplaceSource`, the same refresh route). The route is the only way in: agents may not add sources (DOR-502), so there is no MCP tool for it. `dorkos marketplace refresh` without a name iterates every configured source via `Promise.allSettled`, so a single failing source never aborts the batch.

`dorkos marketplace update` without a package name is one request to the all-packages door: `GET /updates` to check, `POST /updates { apply: true }` with `--apply`, forwarding `--project` either way. A line for a non-global installation names where it lives (`flow [Alpha]  0.7.2 → 0.7.3`), so the same package in two places reads as two lines. `--apply` lists what it reinstalled and what it could not, and exits 1 when anything failed. A named `dorkos marketplace update <name>` still uses the per-package route.

`dorkos marketplace installed` renders `GET /installed` (`?projectPath=` for `--project`) as NAME / VERSION / TYPE / WHERE, where WHERE is `global` or the agent's name (else its project path). A NOTES column appears only when some row has a note: `linked` (the row carries `linked: true`, a symlinked working copy the update flow never reinstalls), `overrides global` (`scope: 'override'`), or `libraries incomplete` (`dependencyWarnings`). `--json` prints `{ installed }` wrapping the server's `packages` rows untouched (an object, like `outdated`'s, so fields can be added without breaking a reader).

`dorkos marketplace outdated` is one `GET /updates` (`?projectPath=` for `--project`). It prints the `update-available` checks with the same line `update` uses (`lib/installation-label.ts`), then the `unknown` ones under `Could not check:`, and never applies anything. Its exit code follows `diff`: **0** every installation checked and current (or none installed); **1** at least one `update-available`, which wins over unknowns because it is the actionable fact; **2** could not tell, meaning nothing known stale but at least one `unknown`, or the request failed (server down, 4xx/5xx, bad arguments; the dispatcher maps its parse errors to 2, not the generic 1). The route has no 404 of its own, so the app's unknown-route 404 (`code: 'not_found'`, `API_NOT_FOUND` before DOR-4979, or a code-less 404) is read as a DorkOS started before the CLI was upgraded and says to restart it; name-less `update` does the same (`lib/package-commands.ts`).

Every package command resolves `--project` against the caller's working directory before sending it (`resolveProjectFlag`). The server would resolve a relative path against its own cwd, which for the desktop app or a server started elsewhere is not the terminal's. A linked install's check carries `linked: true` (set by `UpdateFlow`'s `withIdentity` from the scanner record); `outdated` prints those under `Linked, not checked:` and leaves them out of the exit code, since they are unchecked by design and would otherwise pin the answer at 2. `--json` prints `{ outdated, unknown, linked }`, each the server's own `InstallationUpdateCheck` objects; current ones are left out, and stdout stays empty on failure.

## 12. Telemetry hook

`services/marketplace/telemetry/telemetry-hook.ts` is a thin registration point for a single process-wide telemetry reporter. The default is a no-op: the installer can call `reportInstallEvent` unconditionally without leaking telemetry concerns into the orchestrator.

```typescript
export interface InstallEvent {
  packageName: string;
  marketplace: string; // Falls back to '<direct>' for git-URL / local-path installs
  type: PackageType;
  outcome: 'success' | 'failure' | 'cancelled';
  durationMs: number;
  errorCode?: string; // When outcome === 'failure': err.name
}

export type TelemetryReporter = (event: InstallEvent) => Promise<void>;

export function registerTelemetryReporter(r: TelemetryReporter): void;
export async function reportInstallEvent(event: InstallEvent): Promise<void>;
```

`MarketplaceInstaller` emits exactly one `reportInstallEvent` call per terminal install state (success, `InvalidPackageError`, `ConflictError`, or a flow failure) with `errorCode = err.name`. Spec 04 will register a real reporter via `registerTelemetryReporter`; until then every install is a silent no-op.

Reporter errors are swallowed — telemetry must never fail user operations. The try/catch inside `reportInstallEvent` is the contract.

For test isolation, a `_resetTelemetryReporter()` helper is exported (`@internal`). Reset the reporter in `beforeEach` of any test that checks telemetry behaviour.

## 13. Cross-platform

Marketplace installs run on macOS, Linux, and Windows. Two rules keep them portable.

### Rule 1: always use `atomicMove` instead of `fs.rename`

`services/marketplace/lib/atomic-move.ts` exports a single function:

```typescript
export async function atomicMove(source: string, dest: string): Promise<void>;
```

On the happy path it's a single `fs.rename`, which is atomic on the same filesystem and avoids the torn-write hazard of a recursive copy. When the rename throws with `errno === 'EXDEV'` — frequently on Linux CI runners where `/tmp` is a `tmpfs` mount distinct from the user's home partition, and on Windows for moves between drive letters or volume mount points — the helper falls back to `cp(..., { recursive: true })` followed by `rm(..., { recursive: true, force: true })` so the observable result is indistinguishable from a successful rename.

All other errors rethrow. `EACCES`, `ENOENT`, `ENOTEMPTY`, and friends bubble up to the transaction engine's rollback path where they belong.

Every install/uninstall flow uses `atomicMove` at every rename site. `marketplace-source-manager.ts` is the single exception — it uses raw `rename` for a same-directory tmp-file swap where the cross-device hazard doesn't apply. If you add a new rename site and it's moving something from `os.tmpdir()` onto `dorkHome`, it must go through `atomicMove`.

### Rule 2: always use `path.join` for filesystem paths

Hard-coded forward-slash path literals (`'a/b/c'`) work on macOS and Linux and break on Windows. Every filesystem path in `services/marketplace/` uses `path.join` or `path.resolve`. The conflict detector walks the installed tree via `join(pluginsRoot, packageName)` rather than template strings. The install flows compute install roots via `path.join(dorkHome, 'plugins', manifest.name)` without exception.

### Current automated evidence and platform limits

The required `test` check in [the test workflow](../.github/workflows/test.yml) aggregates affected PR suites and full sharded merge-queue suites on Ubuntu. Marketplace recovery tests belong to the server Vitest project. Docs-only path selection can skip execution, so a green check alone does not say every recovery suite ran.

This is not a Linux/macOS/Windows recovery matrix. Local macOS proof and the current guarantee-to-test map are recorded in [the local recovery evidence audit](../research/20260926_local-marketplace-recovery-evidence.md). That audit distinguishes deterministic crash tests, prior real-process SIGKILL proof, retained-file defects and deliberate recovery limits. No required-gate change is implied.

## 14. Testing strategy

Every service in `services/marketplace/` has a `__tests__/*.test.ts` file mocking external dependencies. In addition, two cross-cutting test files exercise the full pipeline:

- `__tests__/integration.test.ts` — end-to-end install of each package type against a real fixture in a temp `dorkHome`. Stubs only the external boundary (`extensionCompiler`, `extensionManager`, `agentCreator.createAgentWorkspace`, `adapterManager`, `templateDownloader`). Exports `buildInstallerForTests` for reuse by new integration tests.
- `__tests__/failure-paths.test.ts` — asserts that network failure during clone, validation failure, activation failure, and conflict detection all leave zero residual files. Also exercises the `force: true` override path.

### Test setup for install flows

Install flow tests run against a temp `dorkHome` (and, for project-local cases, a temp project dir). There is no `isGitRepo` mock and no git safety convention: the file-scoped transaction engine (ADR-0304) only ever touches the install target and a temp staging dir under `os.tmpdir()`, so a failure-path test cannot reach the calling worktree. To simulate a cleanup or restore failure at the engine level, spy on the helpers on `_internal` (`transaction.ts`: `beginRecord`, `commitRecord`, `cleanupStaging`; `install-recovery.ts`: `removePath`, `move`); to simulate a crash, make one of them return a promise that never settles and then run `recoverInterruptedInstall` as the next start would (`__tests__/transaction.test.ts`, "crash windows"); to simulate a mid-activate failure at the flow level, make the injected collaborator (compiler, `enable`, `addAdapter`, `createAgentWorkspace`) reject.

### Failure-path coverage

Every install flow must be tested with simulated mid-install failures to assert rollback works:

- Network failure during clone → no partial files.
- Validation failure after stage → cleanup; target untouched (no backup was taken).
- Activation failure on a fresh install (e.g. extension compile error) → partial target removed; staging dir removed.
- Activation failure on an overwrite install → the previous installation at the target is restored byte-for-byte.
- A crash at each step (record written, mid-activate, before commit, after commit, mid-rollback) → recovery leaves the previous installation, or the finished new one, and nothing else.
- Conflict detection error without `--force` → no files written.
- Conflict detection error with `force: true` → install proceeds.

### Fixtures

`services/marketplace/fixtures/` holds one known-good sample per package type (`valid-plugin/`, `valid-agent/`, `valid-skill-pack/`, `valid-adapter/`, `valid-shape/`) plus `broken/*` directories for validation-failure tests. `fixtures.test.ts` sanity-checks the fixtures themselves. When adding a new package type, add a matching fixture and extend `fixtures.test.ts`.

### Running the suites

```bash
pnpm vitest run apps/server/src/services/marketplace   # All marketplace unit + integration tests
pnpm vitest run apps/server/src/routes/__tests__/marketplace.test.ts  # HTTP API
pnpm vitest run packages/cli/src/commands/__tests__    # CLI subcommands
pnpm typecheck                                          # Whole monorepo
pnpm lint                                               # ESLint (including the SDK-import boundary)
```

The full marketplace suite sits at 174+ tests across source + routes + CLI and runs in under a minute on a laptop. Failure-path tests are the slowest because they spin real temp directories, so keep an eye on parallel-run cross-contamination when adding new ones — the recommended fix is to filter by a per-test install-root name rather than a shared `dorkos-install-*` prefix.

## 15. Marketplace UI (Core Extension)

The Marketplace browse experience ships as a core extension named `marketplace`. On server startup `ensureCoreExtensions()` (in `apps/server/src/services/core-extensions/ensure-core-extensions.ts`, mirroring `ensureDorkBot`) scans the core-extension source tree and copies each extension — Marketplace's source lives at `apps/server/src/core-extensions/marketplace/` — into `{dorkHome}/extensions/<id>/`. The standard `extensionManager.initialize()` discovery pass then picks up the staged directory — the helper does not call `ExtensionManager` directly. Production builds rely on `apps/server/package.json`'s `build` script copying the full `src/core-extensions/` source tree to `dist/core-extensions/`, including the `.ts` files: core-extension source is compiled at runtime by esbuild (like any user extension), not by the server's tsc, so the TypeScript sources must be present at runtime.

The manifest at `apps/server/src/core-extensions/marketplace/extension.json` is parsed against `ExtensionManifestSchema` from `@dorkos/shared` like every other extension. It does **not** have `builtin`, `entry`, or `slots` fields — those don't exist on the schema. `contributions: Record<string, boolean>` is a discoverability hint only; the real registration happens at runtime inside the extension's `activate(api)` function via `api.registerComponent('dashboard.sections', id, Component, { priority })`.

### Layers

The Marketplace UI follows the standard FSD layout under `apps/client/src/`:

- `layers/entities/marketplace/` — TanStack Query hooks (list, detail, permission preview, install, uninstall, update, sources) plus the `marketplaceKeys` cache-key factory in `api/query-keys.ts`.
- `layers/features/marketplace/` — UI components: `Marketplace`, `PackageGrid`, `PackageCard`, `PackageDetailSheet`, `PermissionPreviewSection`, `InstallConfirmationDialog`, `InstalledPackagesView`, `MarketplaceSourcesView`, the dev-link surfaces (`LinkFolderDialog`, `UnlinkDialog`, `DevLinkRow`), plus the `useMarketplaceStore` Zustand store under `model/marketplace-store.ts`.
- `layers/widgets/marketplace/` — Page shells (`MarketplacePage`, `MarketplaceSourcesPage`).
- `layers/shared/lib/transport/marketplace-methods.ts` — `marketplaceMethods` factory wired into `HttpTransport`.
- `packages/shared/src/marketplace-schemas.ts` — shared types (`AggregatedPackage`, `MarketplacePackageDetail`, `PermissionPreview`, etc.) consumed by both client and server.

Always import from the layer barrels (`index.ts`), never internal paths — the FSD lint rules apply here too.

### UI state

`useMarketplaceStore` owns purely-local UI state: active filters, the open detail package, and the install confirmation package. Server state lives in TanStack Query keyed off `marketplaceKeys.*`:

- `marketplaceKeys.list(filter)` — aggregated package list.
- `marketplaceKeys.detail(name)` — single package detail.
- `marketplaceKeys.permissionPreview(name)` — permission preview for a target package.
- `marketplaceKeys.installed()` — currently installed packages.
- `marketplaceKeys.sources()` — configured marketplace sources.
- `marketplaceKeys.devLinks()` — every dev link and its state (under the `installed` prefix, so anything that refreshes the installed list refreshes it).

Install, uninstall, update, add-source, and remove-source mutations invalidate the appropriate keys on success. See `contributing/state-management.md` for the broader Zustand-vs-TanStack-Query rationale.

### Testing Marketplace

Marketplace UI tests mock `marketplaceMethods` at the hook level via the mock `Transport`, so they never reach the server-side install flow at all. Even a test that grows past hook-level mocking to drive the real install flow through the Transport carries no worktree hazard: the file-scoped transaction engine (section 5, ADR-0304) writes only to the install target and a temp staging dir, never to `process.cwd()`. Point any such integration test at a temp `dorkHome` so it does not mutate the real one.

## 16. Cross-scope install visibility

A package installs to one of two scopes: **global** (`${dorkHome}/<root>/<name>/`, active for every session) or **agent-local** (`${projectPath}/.dork/<root>/<name>/`, active only for sessions whose cwd is that agent's project directory). Both scopes hold the same set of install roots, resolved by `installRootsUnder(scopeRoot)`: a plugin or skill-pack lands in `plugins/`, an agent in `agents/`. The install flow accepts `projectPath` on every mutation (section 10) and has always written agent-local installs correctly. What this section covers is the two things that turn a scoped install from "files on disk" into "visible and running": the cross-scope scan and per-cwd activation.

### The scan model: one entry per installation

`scanInstalledPackages(dorkHome, projectPath?)` in `services/marketplace/installed-scanner.ts` still backs the single-project cases: with no `projectPath` it returns the global roots tagged `scope: 'global'`; with a `projectPath` it returns the **merged** view for that one project (global packages, plus the project's local installs overriding same-named globals in the same install root — one entry per `installKey(kind, name)`, not one per name). The merged view is what the install dialog reads to decide whether a given scope already has the package, i.e. whether the action is an install or a reinstall. It can therefore return two entries sharing a name — a global `plugins/foo` and a project `agents/foo` — because those are two different packages, and the dialog's reinstall question has a different answer for each.

`scanInstallationsAcrossScopes(dorkHome, agents)` is the new discovery path. It walks the global roots **and** every install root under each registered agent's `<projectPath>/.dork/`, and returns **one entry per installation** rather than one per name: a package installed globally and on two agents yields three entries. Each agent entry carries `agentPath` plus the registry's `agentId`/`agentName` (so consumers never re-derive a display name from a path), and is tagged:

- `agent-local` — the package exists only on that agent, or
- `override` — the same package name is also installed globally **in the same install root**, so the agent's copy shadows the global one for that agent's sessions (the same shadowing semantics as the merged view's `override`).

Shadowing keys on `installKey(kind, name)` — the install root's scope-relative name plus the package name — in every one of the three walks (this scan, the merged view, and the update flow). Keying on the name alone would let a project's `agents/flow` shadow a global `plugins/flow`, which are two different packages the conflict detector allows to coexist; keying on the absolute directory would never match anything, since project and global paths always differ.

Every project-scope walk here used to hardcode `plugins/`, so a project-scoped agent — which `AgentInstallFlow` really does write to `<projectPath>/.dork/agents/<name>` — was invisible to all three endpoints and could not be uninstalled (DOR-994, the remainder of DOR-992's update-flow fix).

Ordering is deterministic: global entries first (scan order), then agent entries sorted by agent name. Agents sharing a `projectPath` are deduped; unreadable agent directories are skipped silently, exactly like the global walk. The `agents` argument is supplied by the router as `listAgentScopes()`, wired in `apps/server/src/index.ts` to `meshCore.listWithPaths()` (mapping each agent to `{ projectPath, id, name: displayName ?? name }`) and resolved per request so a just-registered agent is scanned on the next call. The scan is bounded and observable: one readdir plus two small JSON reads per registered agent, kept off the SDK-activation path.

### The API

- `GET /api/marketplace/installed` with **no** `projectPath` returns the cross-scope list (`scanInstallationsAcrossScopes`), a page at a time in that order (`cursor`, `limit`, `nextCursor`; `?verify=true` hashes only the page's installs). With `?projectPath=<path>` it returns the merged single-project view (`scanInstalledPackages`, boundary-validated) — the shape the install dialog needs for reinstall detection.
- `GET /api/marketplace/installed/:name` returns `{ installations: InstalledPackage[] }` — every installation of that one package across scopes, each enriched with a `provides` capability count (`commands`/`skills`/`hooks`) via `computeProvides`. Enrichment lives here, not on the list endpoint, so the marketplace grid never pays N filesystem walks per render; here N is the handful of scopes one package occupies. `404` when the package is installed nowhere.

`GET /installed/:name` returning a **list** (not a single `package`) is a deliberate clean break — every consumer is in-repo. The transport method is `listPackageInstallations(name): Promise<InstalledPackage[]>` (`layers/shared/lib/transport/marketplace-methods.ts`), consumed by the `usePackageInstallations(name)` entity hook.

### Making a scoped install run: harness projection (ADR 260706-192819, superseding the ADR-0305 mechanism)

Visibility is only half the fix; an installed plugin also has to run. ADR-0305 originally solved this inside the SDK: a per-cwd merge (`buildPluginsForCwd`) injected `<cwd>/.dork/plugins/*` into the SDK `options.plugins` array per session. That made scoped installs run inside DorkOS sessions but left the external `claude` CLI blind to them, so it was replaced ([ADR 260706-192819](../decisions/260706-192819-harness-native-plugin-delivery.md)).

Today, project-scoped installs are delivered by **harness projection**, not SDK injection: the Harness Sync engine writes the plugin's commands, skills, and hooks as native files (`.claude/commands/<pkg>/` wrappers, `.claude/skills/<pkg>__*` symlinks, managed hooks in `.claude/settings.local.json`) that the external `claude` CLI and DorkOS sessions both read (DorkOS sessions run with `settingSources: ['local', 'project', 'user']`). See [harness-sync.md](harness-sync.md) §4 for the projection matrix and invariants. The runtime (`claude-code-runtime.ts`) passes only the GLOBAL activated set (`activatedPlugins`, built by `buildClaudeAgentSdkPluginsArray` from `<dorkHome>/plugins/`) to the SDK; global installs keep SDK injection as a transitional exception until global-scope projection lands (DOR-174).

Command propagation after a scoped install/uninstall: `refreshActivatedPlugins(changedProjectPath?)`, fired by `onPluginsChanged` in `index.ts`, reloads commands for live sessions and drops that cwd's cached SDK command list (`RuntimeCache.clearSdkCommands`), while GAP-4 auto-projection rewrites the projected files; the palette then re-reads `.claude/commands/` through the filesystem registry. When a command surfaces from both the SDK cache (a global install) and the filesystem scan (a projected wrapper), the merge in `RuntimeCache.getCommands` dedupes by full command name with the SDK entry winning.

### What is deliberately not solved here

- **Other external harnesses' commands.** Projection gives the external `claude` CLI full command/skill/hook parity, and OpenCode gets flat wrappers. Nothing writes into Cursor's `.cursor/commands/`, Gemini CLI's `.gemini/commands/` or Copilot's `.github/prompts/` yet, so a plugin's commands drop for those three — with a reason naming the format they do have, rather than denying it exists (DOR-1847). Codex is the one harness with genuinely nowhere to put them: its custom prompts were deprecated in favour of skills. Skills and hooks do project to Codex.
- **Unregistered agents.** The cross-scope scan walks only _registered_ agents. An install left under an unregistered directory is invisible to the scan by design; surfacing it moves to agent-unregistration time (spec Phase 2.3), not directory discovery.
- **`${CLAUDE_PLUGIN_DATA}` for global plugins.** Project-scope plugins get the install's own `.dork/data` through projection. Global plugins are still handed to the Claude Agent SDK (DOR-174), which sets its own `~/.claude/plugins/data/<id>/`. Both survive a DorkOS update; DOR-174 must move that data when global scope switches to projection.
- **The project-then-global probe.** A root an uninstall left in a project (kept files, no manifest) is treated as if that project never installed the package, so a project-scoped command then reaches a global install of the same name, as it always has for a package installed only globally.
- **Extension enable state.** Extension enable/disable is global — it has no per-agent dimension. Installing an extension-bearing package to a single agent still affects every agent; the conflict detector _warns_ at agent scope (spec Phase 2.4) rather than pretending the scoping is real.

See spec `specs/marketplace-scoped-install-visibility/02-specification.md` and ADR-0305 / ADR-0306 for the full rationale and the rejected alternatives (client-side fan-out, a DB-backed install registry, registry-driven activation).
