# Extension Authoring

Extensions add UI components, commands, and behavior to DorkOS. This guide covers everything you need to create, install, and debug a custom extension.

## Concepts & naming

DorkOS reuses a few words that sound interchangeable but name different things. Keep them straight:

- **Extension** (what this guide is about) — a runtime module: a flat directory with an `extension.json` manifest and an `index.ts` exporting `activate()`, compiled on demand by esbuild and discovered by scanning. Identified by its manifest **`id`**, never an npm package name. It is **not** a workspace package and never lives in `packages/`.
- **Mini app**: the product-story name for an extension, above all one an agent builds for a person (the first of the three differentiators in `AGENTS.md`). The code, the API and this guide keep the word **extension** (`create_extension`, `/x/<id>` pages); docs say "mini apps (the app calls them extensions)". Built today: an agent builds one and, on a Trusted install, it runs at once (on Careful a person approves it first). A **Shape** is a different thing: a setup bundle that can carry extensions (see `contributing/shapes.md`).
- **Package** — a build-time npm unit in `packages/` (e.g. `@dorkos/extension-api`, `@dorkos/relay`). Extensions _import_ packages; they are not packages. The shared contract every extension imports is **`@dorkos/extension-api`**.
- **Core extension** — a first-party extension that ships in the repo at `apps/server/src/core-extensions/<id>/` and is staged to `~/.dork/extensions/<id>/` at startup (ADR-0271). Same manifest, compiler, and lifecycle as a user extension — only the origin differs. Today: `hello-world`, `linear-issues`, `marketplace`.
- **Marketplace package** — a _distributable_ unit with a `.dork/manifest.json` whose `type` is one of five: `agent`, `plugin`, `skill-pack`, `adapter`, `shape` (ADR-0230). **"Extension" is not one of the five.** A `plugin`-type package can _bundle_ extensions, declared via the `.claude-plugin/dorkos.json` sidecar (ADR-0236) — so an extension is a _layer inside_ a plugin, not a package type.

Rule of thumb: **extensions are flat directories keyed by manifest `id`; the things they `import` are the npm packages.**

Two name collisions worth flagging:

- **"marketplace"** names three things — the **`@dorkos/marketplace`** library (schemas / validator / scaffolder), the **`marketplace` core extension** (display name **"Marketplace"**, the browse UI), and the **install runtime** at `apps/server/src/services/marketplace/`. This guide's "marketplace" is the extension; the package and the install runtime are separate layers it sits on top of.
- **"Linear Loop"** is the _display name_ of the **`linear-issues`** core extension — not to be confused with the `linear-loop` _skill_ bundle retired in spec #257. Both the display name and the `linear-issues` id are provisional and may be renamed.

## Is this a mini app or a core feature?

Before you add a feature to the DorkOS server, ask three questions (ADR `261124-150519`):

1. Does the core itself act on it?
2. Can only the core see what it needs?
3. Would a mini app get it wrong, even with care?

If one answer is yes, it may go in the core. If all three are no, build it as a mini app (this guide), or as a schedule with a skill. Some repeated code between mini apps is an accepted price.

**A watcher is a mini app.** Something that watches a pull request, a pipeline or an outside app and tells an agent when it changes belongs here, built on the same author API as everyone else's. A watcher can poll with `ctx.schedule()`, message an agent with [`ctx.agent`](#ctxagent), and wake the chat that asked it to watch with [`ctx.wakes`](#ctxwakes). Do not build your own wake in the server.

## Quick Start

**See a live example.** Hello World ships with DorkOS as a core extension (source at `apps/server/src/core-extensions/hello-world/`). It is staged automatically at server startup but ships disabled:

1. Open DorkOS Settings > Extensions
2. Under **Core extensions**, enable "Hello World" and reload the page
3. The Activity tab shows a new section under "From your extensions"; the command palette has a "Hello World: Show Greeting" command

Hello World is the canonical authoring skeleton — read its `extension.json`, `index.ts`, and `server.ts` to see the smallest working extension.

**Create your own.** New extensions are scaffolded with the `create_extension` MCP tool (see [Agent-Built Extensions](#agent-built-extensions)), which writes the directory, compiles, and enables it in one step. The extension lands in one of two locations:

- **Global** — `~/.dork/extensions/{id}/` (available in every project)
- **Local** — `{cwd}/.dork/extensions/{id}/` (scoped to the current project; overrides global when IDs match)

> **No server restart required.** The extension system discovers new directories on page reload. For extensions with `server.ts`, the server side initializes automatically when the client activates the extension.

## Directory Structure

An extension is a directory with at least two files:

```
my-extension/
├── extension.json   # Required — manifest
├── index.ts         # Required — client entry point (or index.js for pre-compiled)
└── server.ts        # Optional — server-side data provider (see Server-Side Data Providers)
```

**Global extensions** live in `~/.dork/extensions/{id}/`. **Local extensions** (project-scoped) live in `{projectDir}/.dork/extensions/{id}/`. Local overrides global when IDs match.

**Extensions inside a plugin.** A marketplace plugin can carry extensions in its own `.dork/extensions/{id}/`. Discovery reads them where the installer put the plugin: `~/.dork/plugins/{plugin}/.dork/extensions/{id}/` (global) and `{projectDir}/.dork/plugins/{plugin}/.dork/extensions/{id}/` (project). The record's `sourcePlugin` names the plugin. When one id turns up in more than one place, precedence is: a core extension, then one installed directly under `~/.dork/extensions/`, then the copy a person approved to run, then a plugin-carried copy by sorted plugin name (global plugins before project ones), with one warning. A project copy never takes a core id or an id approved for another copy (DOR-2383, `extension-discovery.ts`).

**Every known project, not just the working folder (spec `flow-multiproject` §9.2).** Discovery scans `.dork/extensions` and `.dork/plugins/*/.dork/extensions` in the server's working folder **and** in every project the project registry has seen (sessions, agents, workspaces, installs), plus every project the installer put a package into. A root only an extension reported through `ctx.projects.report` is never a scan root, so an extension cannot widen where core looks for code. The scan is bounded to those two folders per root, a gone folder is skipped silently, and every re-scan runs one at a time and, where it can, off the request path: debounced when the registry learns a project, and after `POST /api/extensions/rescans`, an install, or a trust change has already answered (clients learn what changed from `extension_reloaded`). `POST /api/extensions/cwd-changed` still waits for its scan, because its answer (which extensions the new folder added or removed) is what the app remounts from. Every re-scan, including that one, moves an id whose running copy changed onto the new copy: its server half is stopped and started again there, and one that may no longer run is stopped. An extension's server `register()` gets 15 seconds (`REGISTER_TIMEOUT_MS`): one that never finishes is marked as unable to start (`serverError.code: 'server_start_timeout'`), everything it set up is released, and the queue moves on, so one hung extension cannot stall every later scan or install. So which copy runs no longer depends on the folder the server started in.

**Newest copy from one trusted source wins.** A plugin-carried copy has a _trusted origin_ only when this machine's installer can prove where it came from: a plugin under `~/.dork/plugins/` from its own install sidecar's `sourceRepo`, or a project plugin from the `source` the installer wrote into `~/.dork/marketplace/project-installs.json` at install time, used only while the install's own metadata names the same source and commit. It is the GitHub `owner/repo`, lowercased (https, ssh and bare forms all reduce to it; `installedFrom` is never used). A sidecar inside a project proves nothing: anyone can commit one. More conditions hold (two security reviews of DOR-2527). **The whole plugin folder is what is vouched for**, because a bundle can import any file in its plugin (flow imports `../../../../scripts/*`): the installer digests the whole staged install folder (every file, `.git` and DorkOS's own runtime state left out) just before moving it into place, and keeps that `installDigest` in a project install's record; a project copy has an origin only while its plugin folder still hashes to it, so an agent, a `git pull` or a re-clone changing any file in the plugin gets no origin. **No symbolic link that leaves the folder**, global or project: a loader follows one (`index.js → /elsewhere/evil.js`) to files the digest never saw. Since DOR-3068 a link that stays inside the folder by a relative path (npm's `node_modules/.bin`) is digested by the text it points to, so a folder with dependencies can be pinned and approved; one that points outside, or by an absolute path, still means no digest. The installer strips links while staging, so an installed plugin with a link has changed since it was installed. Such a copy is marked `originProblem` (`changed` for a project copy, `linked` for a global plugin), and its Settings card says so. **Only a branch or tag counts**: the install must have been fetched at the default branch, a branch or a tag, never at another `refs/…` name or a bare commit id, because GitHub serves every pull request's head (`refs/pull/N/head`) and any fork's commits through the parent repository's URL (`isTrustableRef` in `lib/trusted-source.ts`). Uninstalling a project install forgets its record.

**The code that runs is the code that was checked** (`extension-plugin-guard.ts`). A plugin-carried extension's bundle may import only files inside its own plugin folder: an import that resolves anywhere else, including a bare package found in the project's `node_modules` rather than the plugin's own, fails the build (host externals and Node built-ins excepted). A copy whose trust was judged against a folder digest carries it as `pinnedDigest`, and the compiler re-hashes the plugin folder immediately before every client or server bundle is built or served and again right after, so files swapped between the scan and the load, or during the build (`reload_extensions --id` included), never run; the record loses its origin on the spot. What runs is the bundle held in memory and the cache, so later edits on disk do nothing until the next checked load.

**A changed copy never keeps running on an old yes.** A project copy whose plugin changed after DorkOS installed it is not approved by its path alone: a person's yes to it records the folder's digest (`approvedSources[id].digest`), so it runs as those exact files, and any further change asks again. A changed copy of an id the person approved for a different copy is not listed at all and never runs. Approving a copy with a trusted origin records it (`extensions.approvedSources[id].origin`) beside the digest of its files, and every other copy with the same plugin, source **and files** counts as approved too, so the same version installed into four repos asks once. A newer version from that source is other files: it waits for its own yes (DOR-4895), unless that yes is the update card's. An update a person approves on its card binds the new version's files, so an app they already allowed, whose files had not changed since, keeps running on the new files with nothing more to click (DOR-4987, see **Approved updates** below); the card says so for each app it brings. Among the copies from the approved origin, the **highest manifest version** is the one listed; a tie goes to the global copy, then the sorted project root. When it is a newer version that arrived any other way, the app is paused everywhere until a person approves it in Activity. Each older copy is still listed by `GET /api/extensions` with `shadowedBy` set to the path of the copy that runs (the app's own lists hide it), so an extension can tell a person "this project has an older copy, update it". A clone that carries a copy claiming the same source has no trusted origin, so it never joins that family and must be approved by its own path. Copies from different sources keep the rules above. Full table: `apps/server/src/services/extensions/extension-precedence.ts`.

**A copy that runs by origin runs from a snapshot** (`extension-snapshots.ts`, third security review of DOR-2527). A project copy that runs because of its trusted origin — the person approved another copy from the same source, or trusts that source — was never approved in its own folder, and its server half may run plugin files at runtime (flow runs `<extensionDir>/../../../scripts/*.ts` with node) long after the load was checked. So it never runs from the project: DorkOS copies its whole plugin folder (what the digest covers) into `{dorkHome}/extension-snapshots/<digest>/`, re-hashes the copy, and moves it into place atomically only if it matches. The record's `runPath` points into the snapshot, and compiling, the server half and `ctx.extensionDir` all use it, so everything the extension reaches relative to itself (`scripts/`, `node_modules/`) is the snapshot's; later edits in the project never run, and the next scan sees them and takes the origin away. Snapshots are content-addressed (shared by identical copies, and re-hashed before each reuse and each build since DOR-3068, so one edited after it was made is rebuilt or refused), read-only by convention (an extension's data, settings and secrets live elsewhere under `{dorkHome}`, keyed by its id), and removed once no discovered copy runs from them. Every yes pinned to a digest runs from a snapshot in the same way, at any scope, a direct copy's own folder included (DOR-3068), and the snapshot of an approved digest is kept so a changed copy's row can name what changed. A copy that keeps path trust runs from a snapshot too, of its files as they are at each scan and load (`pin/extension-snapshot-placement.ts`): its edits still need no click, but a build only ever reads bytes that were copied and verified first. A dev link and a global plugin running by its origin run where they are. **An extension that writes into its own folder (`ctx.extensionDir`) changes the files it was approved for, so it stops itself and waits for a person: keep data in `ctx.storage` (`loadData`/`saveData`) or `ctx.filesDir`, never beside your code.**

**What it costs.** Whole-folder digests are cached per file by `(inode, size, mtime, ctime)` and per folder by the whole walk (every stamp plus every directory listing): a file's bytes are read again only when one of those changes, so a warm scan walks and `lstat`s and reads nothing. Each plugin folder is inspected once per scan however many extensions it carries, and a global plugin is only walked for links, never digested. On a laptop, a warm scan of five flow-sized copies (about 1,200 files each) takes about 150ms.

**A server half that never finishes starting is let go completely.** On the `register()` timeout its context is disposed: what it scheduled is cancelled, what it registered is released, and any later `ctx.schedule` or listener registration from the still-running `register()` is a no-op, logged once. A retry starts a fresh instance; nothing of the abandoned one keeps running beside it.

## Manifest (`extension.json`)

```json
{
  "id": "my-extension",
  "name": "My Extension",
  "version": "1.0.0",
  "description": "What this extension does",
  "summary": "One line on what it is for",
  "author": "Your Name",
  "minHostVersion": "0.1.0",
  "contributions": {
    "dashboard.sections": true,
    "command-palette.items": true
  },
  "permissions": []
}
```

| Field                | Required | Description                                                                                                                                                                                                         |
| -------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                 | Yes      | Unique kebab-case identifier. Must match the directory name.                                                                                                                                                        |
| `name`               | Yes      | Display name shown in Settings. DorkOS's own names are refused for non-core apps; see [Declaring places](#declaring-places).                                                                                        |
| `version`            | Yes      | Semver string (e.g. `1.0.0`).                                                                                                                                                                                       |
| `description`        | No       | Short description for the settings UI. Shown in full when a person opens the extension's row in Settings → Extensions.                                                                                              |
| `summary`            | No       | One line, at most 80 characters, that says what it is for on its own ("Tracks spending across your projects."). Shown beside the name in Settings → Extensions; without it, the first sentence of `description` is. |
| `author`             | No       | Author name or identifier.                                                                                                                                                                                          |
| `minHostVersion`     | No       | Minimum DorkOS version. Extension won't load on older hosts; a development build (`0.0.0`) loads it regardless.                                                                                                     |
| `contributions`      | No       | The places the app shows in, each key `true`. **Binding** (DOR-4282): every other registration is refused. See [Declaring places](#declaring-places).                                                               |
| `permissions`        | No       | Reserved for future use.                                                                                                                                                                                            |
| `capabilities`       | No       | Client-side capability declarations. Today: `capabilities.events` — the host events this extension may subscribe to. See [Events](#events).                                                                         |
| `defaultEnabled`     | No       | **Core extensions only.** Whether the extension ships enabled. Omitted or `true` = ships on; `false` = ships off (user opts in). Ignored for user/marketplace extensions. See [Core Extensions](#core-extensions).  |
| `canDisable`         | No       | **Core extensions only.** Defaults to `true`. `false` = always on, renders no toggle ("Required"); `marketplace` is the one core extension that uses it. See [Core Extensions](#core-extensions).                   |
| `serverCapabilities` | No       | Server-side declarations: entry point, external hosts, secrets, settings. See [Secrets](#secrets) and [Settings Declaration](#settings-declaration).                                                                |
| `dataProxy`          | No       | Declarative API proxy config. See [Declarative Proxy](#declarative-proxy).                                                                                                                                          |
| `tools`              | No       | Tools the extension gives the person's agents while it runs. Needs `serverCapabilities`. See [`ctx.tools`](#ctxtools).                                                                                              |
| `skills`             | No       | Skill folder names under `<extension>/skills/`. See [Shipping skills](#shipping-skills).                                                                                                                            |

### Declaring places

`contributions` is the list of places the app shows in, and DorkOS holds the app to it (DOR-4282). The keys are `EXTENSION_CONTRIBUTION_KEYS` in `@dorkos/extension-api`:

| Key                     | Registration it allows                       |
| ----------------------- | -------------------------------------------- |
| `pages`                 | `registerPage`                               |
| `right-panel`           | `registerComponent('right-panel', …)`        |
| `dashboard.sections`    | `registerComponent('dashboard.sections', …)` |
| `settings.tabs`         | `registerSettingsTab`                        |
| `status-bar`            | `registerStatusBarItem`                      |
| `command-palette.items` | `registerCommand`                            |
| `dialog`                | `registerDialog`                             |
| `sidebar.footer`        | `registerComponent('sidebar.footer', …)`     |
| `canvas`                | `api.openCanvas`                             |
| `inbox`                 | `ctx.inbox` (server half)                    |

- **Refusal.** The client API factory (`features/extensions/model/slot-gate.ts`) allows a registration only for a key in the record's `allowedSlots`, which the server computes from the stored approval (`allowedPlacesOf` in `isolation/place-grace.ts`), never from the manifest alone; a record without it allows nothing. For v1 bundles and v2 frames alike, a refused one logs a console warning, registers nothing and returns a no-op. An undeclared place is also listed on the app's Settings row; a declared place that waits for a person is not. `ctx.inbox` without `inbox` rejects `raise`, `resolve`, `record` and `list`, while `onAction` registers nothing, returns a no-op disposer and logs once per app per server start, and a declared inbox a person has not allowed refuses `raise`, `resolve`, `record` and `list`, read live from the stored approval on each call. Never auto-declare a place for an app.
- **The approval set.** Declared places are part of the approved permission set (`ApprovedPermissionSet.slots`, `isolation/permission-coverage.ts`). An approval recorded before `slots` existed covers only the two places its card named then (`right-panel`, `settings.tabs`).
- **New places alone never stop an app (option C).** `isWithinApprovedPermissions` uses `isCoveredApartFromPlaces`: when new places are all `addedSince` finds (`addsOnlyPlaces`, fail-closed on any other non-empty field), the app keeps running with the places its approval covered, and the rest wait (`waitingPlacesOf`). The approval queue lists such a copy with `placesOnly: true`; Allow stores exactly the declared set the card showed, and "Not now" leaves it running without them (Settings still offers Allow on the app's row). A new host, program, agent access, runtime or called app still stops the whole app.
- **Updates (option C2).** If an update only adds places, the app keeps running and only the new places wait for your OK. Any other change to its files asks again, unless a person approved the update on its card (next item). The server decides it from the files (`pin/places-only-update.ts`), reading two verified snapshots, never the live folder: the approved one and a fresh copy checked against the scanned digest. It needs the same file set with the same executable bits, both manifests passing the loader's parser and schema with no repeated or `__proto__` key and equal apart from `contributions` (a changed `version` counts as changed), at least one new place added, each exactly `true`, and every other file byte-identical. The one exception is a dork-apps rebuild (a `BUILD.json` beside the manifest, `pin/places-only-rebuild.ts`): `version` may also change, never downward (compared part by part as numbers), line 1 of `index.js` and `server.js` may change only to that side's exact build banner (its id, version and a short commit, printable ASCII, every later byte identical), and `BUILD.json` must hold exactly `app`, `version`, `commit` and `sha256`, agree with the manifest and banners, and hash the new files' real bytes, listing exactly every file in the app's folder but itself. `BUILD.json` is only checked, never trusted to decide what runs. The audit line names both digests, both versions and, for a rebuild, both commits. Then the content pin (DOR-3068) moves to the new files with the stored approval unchanged; allowing a place later updates the approval, not the pin. If an app's files change while it is running, it pauses until DorkOS checks the update, then either keeps running with its new places waiting or asks again.
- **Approved updates (DOR-4987).** A marketplace update a person approves on its card binds the new version's content hash, so for an app they already allowed it is the yes to the new files: the approval's content pin moves to them, and the app keeps running instead of asking again in Activity. It holds only when the plugin folder still matched the approved pin when the update started, the approval names this copy or another from the same trusted origin, and every landed file is byte-identical to one the approved package shipped or one the person kept (npm's output aside). The approved permission set and places never move, so a new host, program or place still waits. Planning, the files check and the move are `marketplace/flows/approval-carry.ts`; the approval decision and write are `extensions/pin/update-carry.ts`; both run between scans, so no scan raises a row for files the person just approved, and an install that rolls back puts the old pin back.
- **The card.** `contributedNouns` in `extension-approval-queue.ts` names every declared place; the marketplace preview uses the same words (`CONTRIBUTION_WORDS`).
- **Names.** DorkOS draws the app's name, from its record, on its dialogs and ⌘K rows, so leave it out of their titles. A non-core app's name may not start with "DorkOS" or equal a DorkOS page name (Settings, Inbox, Activity, Connections, Marketplace, Security, Tasks, Team, Apps, Workspaces, Channels, DorkBot). Look-alike and mixed-script names are refused (`reservedAppNameProblem` in `@dorkos/extension-api`). Discovery, `create_extension` and the marketplace install all refuse such a name.

## Entry Point (`activate`)

The entry point must export an `activate` function:

```typescript
import type { ExtensionAPI } from '@dorkos/extension-api';

export function activate(api: ExtensionAPI): void | (() => void) {
  // Register UI components, commands, subscriptions...

  // Optionally return a cleanup function
  return () => {
    // Called when the extension is disabled or the page unloads
  };
}
```

Cleanup is automatic: any registrations made through `api.registerComponent`, `api.registerCommand`, etc. are unregistered when the extension deactivates, whether or not you return a cleanup function.

## API Reference

### UI Registration

```typescript
// Add a React component to a UI slot
api.registerComponent(slot, id, Component, { priority?, label?, icon?, visibleWhen? }): () => void

// Add a command palette item
api.registerCommand(id, label, callback, { icon?, shortcut? }): () => void

// Register a dialog, closed until you call open()
api.registerDialog(id, Dialog): { open: () => void; close: () => void }

// Add a tab to the settings dialog
api.registerSettingsTab(id, label, Component, { group? }): () => void

// Mount a full page at /x/<your-id>/<path>
api.registerPage(path, Page, { title, icon?, menu? }): () => void

// Add an item to the chat status bar
api.registerStatusBarItem(id, Item, { label, priority?, when?, urgent? }): () => void
```

`registerComponent` options:

- **`priority?`** — orders the contribution within its slot; lower sorts earlier (leftward in a tab strip). Defaults to a mid value.
- **`label?`** — the human name shown where the slot has a label or tab (the `right-panel` tab strip, `settings.tabs`, `sidebar.footer`). Defaults to the namespaced id, so set it for any tabbed or labelled slot.
- **`icon?`** — the tab-strip glyph for slots that render one (today, `right-panel`). It is any component the host renders with a `className` (a `{ className?: string }` component). Omit it and the strip falls back to a default puzzle-piece. Note: extensions can only import `react`, `react-dom`, and `@dorkos/extension-api` at runtime, so you cannot import a `lucide-react` icon here — supply your own inline-SVG component instead.
- **`showIn?`** — `right-panel` only: where the tab shows by default, as `{ agents?, rooms?, pages? }`. See [Where a tab shows](#where-a-tab-shows). Omit it and the tab shows everywhere.
- **`visibleWhen?`** — `dashboard.sections` only: a predicate the host re-evaluates on every render. Return false to hide your section without unregistering it (useful when it has nothing to say). Omit it and the section is always visible.
- **`group?`** — `settings.tabs` only: names the sidebar section the tab sits under in the Settings dialog. The built-in sections are `'You'`, `'Agents'` and `'This computer'`, and naming one adds your tab to the end of it. `'Advanced'` puts your tab behind the folded Advanced disclosure at the bottom, with Server, Tools, Room limits, Experiments and Danger zone; use it for something most people set once or never. Any other name makes a section of its own, below the built-in ones and above Advanced. Omit it and the tab lands under "Add-ons", the section reserved for contributed tabs, so a tab written before this field existed still files itself somewhere honest. Same option on `registerSettingsTab`.

`registerPage`, `registerStatusBarItem` and `registerDialog` have sections of their own under [UI Slots](#ui-slots): [Pages](#pages-x), [The status bar](#the-status-bar) and [Dialogs](#dialogs).

### UI Control

Client API version 2 (`"clientApiVersion": 2`, DOR-3293) runs every bundle in a sandboxed frame with no origin, so `executeCommand` and `openCanvas` are not offered to extensions (`FrameExtensionAPI` in `packages/extension-api/src/frame-api.ts`). Migration notes for authors: `docs/integrations/extension-frame-migration.mdx`.

```typescript
// Navigate in-app: a core route, or one of your own pages
api.navigate(path: string): void

// Put a dot on one of your right-panel tabs, or clear it
api.setTabMarker(tabId: string, marker: 'attention' | null): void

// Put a status, count or sentence on your page's tab, or clear it
api.setPageBadge(path: string, badge: ExtensionPageBadge | null): void
```

**`setPageBadge`** is described under [Your page's tab badge](#your-pages-tab-badge).

**`navigate`** takes a core route (`/team`, `/session?dir=…`) or one of **your own** pages (`/x/<your-id>/p/dorkos?view=list`). Anything else is refused with a console warning: another extension's page, another origin (`https://…`, `//host`), or a scheme like `javascript:`.

To send a person to one of your open asks, open the Inbox on it: `api.navigate('/activity?inbox=' + encodeURIComponent(view.id))`, where `view` is the row from `api.listDecisions()` (`view.id` is core's id, not your key). The Inbox opens with that row focused, a bottom sheet on a phone. An id that is no longer waiting opens the Inbox with nothing singled out; `?inbox=open` opens it plain. Naming `/activity` keeps the link working on a DorkOS too old to answer `?inbox=`: there it lands on the Activity page, as such links always have. Once your `minHostVersion` is a release that answers `?inbox=`, prefer the search-only form, `api.navigate('?inbox=' + encodeURIComponent(view.id))`, which opens the Inbox over the page the person is already on.

**`setTabMarker`** marks a tab you registered with `registerComponent('right-panel', tabId, …)`. Core draws a small amber dot after the tab's label and adds "something needs you" to its accessible name ("Flow, something needs you"). You choose only whether the tab is marked; you cannot change how the dot looks. Marking a tab you did not register does nothing and logs a warning. Marks clear when your extension deactivates. Use it for "something here needs the person", not for "something changed": no counts, and clear it once the person has seen what needed them.

```typescript
api.registerComponent('right-panel', 'flow-tab', FlowTab, { label: 'Flow' });
api.subscribe(
  (state) => state.currentProject?.name ?? null,
  () => api.setTabMarker('flow-tab', decisionsWaiting() > 0 ? 'attention' : null)
);
```

### State

```typescript
// Read-only snapshot: { currentCwd, activeSessionId, agentId, currentProject, requireLogin }
api.getState(): ExtensionReadableState

// Subscribe to state changes (returns unsubscribe function)
api.subscribe(selector, callback): () => void
```

**`currentProject`** is the project the selected folder belongs to: `{ root, name }`, where `root` is the git main checkout (a worktree or a subfolder belongs to its main checkout) and `name` is a short name that is safe in a URL and never changes once given. It is `null` when the folder is in no repository, and **also `null` while core is still asking**, so treat `null` as "not known yet or none" rather than "definitely none". Subscribe to it the same way as `currentCwd`:

```typescript
api.subscribe(
  (state) => state.currentProject,
  (project) => console.log('Now in', project?.name ?? 'no project')
);
```

The server half has the same registry as `ctx.projects` (see [`ctx.projects`](#ctxprojects)).

`requireLogin` is whether Require login is on. When it is false, anyone on this computer can pass the person bar, so a setting only a person should change says so under it: "Anyone on this computer can change this. Turn on Require login so only you can."

### Inbox decisions and per-project settings

```typescript
// This extension's open decisions (the ones its server half raised with ctx.inbox)
api.listDecisions(): Promise<ExtensionDecisionView[]>

// Answer one from your own page. Recorded as "answered in <your name>", never as the person.
api.answerDecision(decisionId, { action: 'approve' }): Promise<DecisionAnswerResult>

// Settings only a person writes, per project (an autonomy dial lives here)
api.projectSettings.get(projectRoot): Promise<T | null>
api.projectSettings.set(projectRoot, value): Promise<void> // JSON, at most 16 KiB
```

- **Scoped to you.** Every call goes to `/api/extensions/<your id>/…`, and the server answers only your own rows: another extension's decision is a 404.
- **Attributed to the extension.** An answer given on your page is history's "… · answered in Flow at 2:14pm". Only an answer in DorkOS's own inbox is credited to the person, and only that one can carry a one-time "next time, on its own?" offer.
- **`projectSettings.set` is the only writer.** Your server half reads them (`ctx.projectSettings`) and has no way to write them, so neither it nor any agent it runs can turn a dial up. It sits behind the person bar, with the residual the bar documents: your own page code can call it too, so it is recorded as written from the extension's page.
- **A refusal throws** an `Error` carrying the server's sentence and `code` (`not_running`, `already_resolved` for a settled question or a lapsed offer, `precondition_failed` when the question changed, `temporarily_unavailable` when your extension did not answer in time).

### Starting work in a new chat

A button should name the outcome ("Sort them", "Set up flow here"), never a command. One click starts the work in a **new** chat; the chat the person is in, and anything they typed there, is left alone. The click is the only confirmation.

```typescript
const { sessionId } = await api.startWork({
  project: project.root, // any folder inside the project; the chat runs in its root
  prompt: 'Sort the new ideas in the tracker.', // sent at once as the first message, at most 20,000
  title: 'Sorting 12 new ideas in dorkos', // the chat's title, 1 to 80 characters
  reason: '12 new ideas were waiting to be sorted', // its first line, 1 to 200
});
// It never navigates. Turn the row into "Sorting 12 ideas… · Watch" and open the chat on Watch:
api.navigate(`/session?session=${sessionId}`);
```

- **What the person sees.** The chat's title is yours, and its first line says "Started by the Flow extension: 12 new ideas were waiting to be sorted". The prompt is folded under "What it was asked ▸", so write the title and reason for the person and the prompt for the agent.
- **Where it can run.** A folder inside a project that holds a copy of your extension, one your server half reported (`ctx.projects.report`), or one the person works in. Anything else is refused with `not_a_project`.
- **Limits.** At most 10 starts in a rolling hour and 3 of your chats working at once, counted together across `api.startWork` and `ctx.sessions.start`, and including chats your chats start with `session_start`. Over either one is `start_limit`. Both counts survive a restart, and a chat whose first message is still waiting (for a free slot, or for a paused agent) counts as working. When too many chats nobody typed into are running on the computer, the start is not refused: the chat is made and its first message waits for a free slot.
- **A paused agent.** A start to a paused agent is refused at once with `agent_paused`, and nothing is kept for later. Ask the person to resume the agent, then start again. From `ctx.sessions.start` the message names the agent; from `api.startWork` it is a fixed sentence.
- **An answer is not a promise it runs.** `startWork` answers with the chat's id before its first turn starts. A start can still never run after that (DorkOS refuses it at the door, or the agent's chat is gone). Your app is not told; the person who owns the computer gets one notice naming your app and why, and the chat stays empty. A restart before the turn is handed to the agent does not lose it: the first message, and the title, are saved with the start.
- **Accounts.** A start picks an account the same way any new chat does. When no account may work in the project it is refused with `account_not_allowed_here`; until account rules exist, this cannot happen, but handle it now.
- **A refusal throws `StartWorkError`** with `code` and a plain `message` you can show as it is. Nothing was started. Match on `err.code` rather than `instanceof`: your bundle carries its own copy of the class. It sits behind the person bar with the residual the bar documents, so the chat is always recorded as started by your extension, click or not.

### Discussing an item in a room thread

`api.rooms` lets a mini app read a room thread and reply to it **as the person signed in** (DOR-3017): "discuss this post" without leaving the page. Declare it in the manifest, and the person picks the rooms it may use in Settings → Extensions:

```json
{ "capabilities": { "rooms": true } }
```

```typescript
const thread = await api.rooms.readThread(roomId, post.threadId);
// thread.root, thread.replies (oldest first, newest 200), thread.unreadCount
const stop = api.rooms.subscribeThread(roomId, post.threadId, (reply) => add(reply));
await api.rooms.reply(roomId, post.threadId, 'Looks good');
await api.rooms.markRead(roomId, post.threadId);
const counts = await api.rooms.unreadCounts(
  roomId,
  posts.map((p) => p.threadId)
);
```

- **Scoped twice.** Only rooms the person picked for your mini app (`api.rooms.listRooms()` lists them), and inside those only what the person can read. With none picked, every call is refused with `room_not_allowed`, and so is every call from a mini app whose manifest does not ask for rooms. Rooms bridged to another chat app can't be picked, and a reply into one is refused. Turning a mini app's code off, or replacing it with another copy, drops its rooms.
- **Replies are the person's.** A reply is stored under the person's own author id, shows under their name, and wakes mentioned agents as if they had typed it. Nothing in the call names an author. Every reply, and every refused one, is in the audit trail as `extension.room_reply`, with the mini app named.
- **Only from the person's own window.** A reply or mark-read needs DorkOS's own page origin, the window's client id, and the person's browser session (or, with no password on this computer, no credential at all). An agent that names itself, a script, another site, anything relayed and a server half that runs in its own process (`"runtime": "subprocess"`) are refused with `person_required`.
- **What it cannot stop, stated.** Your page code runs in the person's window, with their access: it can reply without a click, call any room route directly, and change its own room list, so the room choice bounds a well-behaved mini app and is not a sandbox, and the mini app named in the audit is the one the request claimed to be (the `startWork` residual). A server half that runs inside DorkOS (the default) has DorkOS's own access and can do the same. With no password on this computer, a program on it that copies the app's headers reads as the person (DOR-505); turning on "Ask for a password on this computer too" closes that.
- **Unread** counts replies from anyone but the person, above the higher of where they read the room and where `markRead` left the thread.
- **Live replies** arrive through `subscribeThread`, yours included, and replies written while the connection was down arrive once it is back. The stream stops when the person takes the room away. It closes when your mini app deactivates.
- **A refusal throws `RoomAccessError`** with `code` (`room_not_allowed`, `not_found`, `person_required`, `extension_off`, `invalid_input`, `unavailable`) and a plain `message`. Match on `err.code`, not `instanceof`.

### Forwarding a comment to an agent as the person

`api.forward` sends what the person typed in your mini app to an agent, **as their own words** (DOR-3325): a comment on an item, a "yes, go ahead". It lands in the person's Direct chat with that agent, and the agent treats it exactly as if they had typed it there. Declare it in the manifest:

```json
{ "capabilities": { "forward": true } }
```

```typescript
const sent = await api.forward.send({
  text: comment,
  itemId: item.id,
  itemTitle: item.title,
  agentId: ownerAgentId, // optional when the person allowed exactly one
});
// later, to show the agent's answer under the comment:
const replies = await api.forward.replies(sent.id); // [{ agent, markdown, createdAt }]
const agents = await api.forward.agents(); // [{ id, name }]
```

- **Not `ctx.agent.send`.** A server half's `ctx.agent.send` is your app talking: the agent reads it as app data, and its turn runs no looser than its default and asks before each step. `api.forward` is the person talking, so use it for words they typed and for nothing else.
- **DorkOS reads the words itself.** The page POSTs straight to `/api/extensions/:id/forward`; no server half code sits in between. There is deliberately no server-side "send as the person" helper: DorkOS could not tell what the person typed from what code made up.
- **Only agents the person allowed.** You may name an agent by id, but the forward reaches it only once the person allowed it for your mini app (`extensions.forwardAgents`, operator-only, ids never names). The first time, DorkOS keeps the typed text and shows its own prompt, outside your page: "Send {app} comments to {agent}? Allow", with the agent's name and the handle it was registered under (which an agent cannot change). Allow works only from the window that sent the comment, adds that one id and sends the text DorkOS kept; `send` then resolves. Not now rejects with `no_agent` and sends nothing. Naming no agent works only when exactly one is allowed. The person changes the list later in Settings → Extensions.
- **Only the typed text is theirs.** Name the item by `itemId` (letters, digits and `. _ : / -`). An `itemTitle` shows above the message in a muted "via {app} · {item}" line, quoted as text from your app; the agent sees your app's name and the item id, never the title.
- **Text only.** At most 8,000 characters. No attachments, no thread, no delivery mode, no steer or interrupt; any other field is refused.
- **Only from the person's own window, signed in.** The settings route and the reads too. The room-write bar's rules, plus: DorkOS must have checked a password for this request, and the caller must own this DorkOS. With no password on this computer, every forward is refused, because DorkOS can't tell the person from a program there.
- **Replies are the agent's.** `replies` returns the agent's own posts that answer the forward, under its name. Every `&` and `<` is escaped, and every link target that is not `http(s)://`, `mailto:`, an anchor or a same-host path becomes `#`. The result is parsed again, and a reply with any link still unsafe loses all its links. Render them as markdown, never as HTML.
- **"You" comes from DorkOS, not your data.** `api.forward.stamps(ids)` returns DorkOS's own record of each forward's author, read from the message it posted. Draw a comment as the person's own only when it has a stamp. An `author` your mini app saved in its own data can be edited by whoever edits the app, so it never counts.
- **Audited.** Every forward, and every refused one, is `extension.person_forward` in the audit trail, with your mini app, the agent and the item named.
- **What it cannot stop, stated.** Your page code runs in the person's window with their access, so it could forward without a click, call the settings route itself, or reach the prompt's button. The person's list bounds a well-behaved mini app; it is not a sandbox (the `api.rooms` residual). Until the client pin (DOR-3068 (b)) lands, the same is true of any same-origin code.
- **A refusal throws `ForwardError`** with `code` (`no_agent`, `not_found`, `person_required`, `extension_off`, `invalid_input`, `unavailable`) and a plain `message`. Match on `err.code`, not `instanceof`.

### Feature detection

Hosts gain seams over time, and one build of your extension should run on hosts from before and after each one. **Probe for a seam; never compare host versions:**

```typescript
if (typeof api.registerPage === 'function') api.registerPage('', Home, { title: 'Flow' });
if (api.isSlotAvailable('status-bar'))
  api.registerStatusBarItem('run', RunChip, { label: 'Flow run' });
if (typeof api.setTabMarker === 'function') api.setTabMarker('flow-tab', 'attention');
const project = 'currentProject' in api.getState() ? api.getState().currentProject : null;
```

On the server half, probe `ctx.projects !== undefined` the same way. The inbox seams probe the same way: `typeof api.answerDecision === 'function'`, `'requireLogin' in api.getState()`, and `ctx.inbox !== undefined`. Starting work probes with `typeof api.startWork === 'function'` and `ctx.sessions !== undefined`. Room threads probe with `api.rooms !== undefined`, and forwarding with `api.forward !== undefined`.

### Events

`api.events.subscribe(kinds, handler)` pushes a **curated, privacy-safe** subset of host activity to your extension — no more polling for "did a turn finish?". This is deliberately **not** the raw session stream.

```typescript
// Subscribe to specific event kinds (returns unsubscribe function)
const unsub = api.events.subscribe(['turn.completed', 'tool.activity'], (event) => {
  if (event.kind === 'turn.completed') {
    console.log(`Turn took ${event.durationMs}ms and made ${event.toolCallCount} tool calls`);
  }
});
```

**Event kinds** (grouped by category):

| Kind               | Category  | Payload (beyond `kind`)                                          |
| ------------------ | --------- | ---------------------------------------------------------------- |
| `session.started`  | `session` | `sessionId`                                                      |
| `session.ended`    | `session` | `sessionId`                                                      |
| `session.switched` | `session` | `sessionId`, `previousSessionId` (either may be `null`)          |
| `turn.started`     | `turn`    | `sessionId`                                                      |
| `turn.completed`   | `turn`    | `sessionId`, `durationMs`, `toolCallCount`, `terminalReason?`    |
| `tool.activity`    | `tool`    | `sessionId`, `toolName`, `status` (`'started'` \| `'completed'`) |
| `relay.message`    | `relay`   | `messageId`, `from`, `subject`                                   |

**Scoping** differs per category:

- `turn.*` and `tool.*` are delivered for the **active (foreground) session** only — a background agent's activity is not pushed to your extension.
- `session.started` / `session.ended` are **global**: session lifecycle spans the whole host, so they fire for every session the host observes, foreground or not. Note that `session.started` means _first observed_, not _created_ — every pre-existing session fires one `session.started` when the client's session-list stream connects, so expect a burst at startup.
- `session.switched` describes the foreground itself: which session the operator has active.
- `relay.message` is **global**: declaring `relay` means you observe routing metadata for all relay traffic on the console stream, not just your own.

**Privacy boundary (by design):** these events carry **no conversation content**. There is no message text, no thinking output, no tool **arguments** or **results**, and no relay message **body**. An extension learns _that_ a tool ran and _which_ tool — never _what it did_. This boundary is intentional and enforced host-side; do not expect it to widen.

**You must declare what you listen to.** Add a `capabilities.events` array to your manifest listing the kinds (or whole categories) you subscribe to. A `subscribe` call for an undeclared kind is rejected (logged as a warning, silently dropped) — declaring a category grants every kind under it:

```json
{
  "id": "turn-timer",
  "name": "Turn Timer",
  "version": "1.0.0",
  "capabilities": {
    "events": ["turn", "tool.activity"]
  }
}
```

Subscriptions are cleaned up automatically when your extension deactivates, like every other `api.*` registration.

### Storage

```typescript
// Load persistent data (returns null if nothing saved)
const data = await api.loadData<MyData>();

// Save persistent data (scoped to this extension)
await api.saveData({ key: 'value' });
```

Storage is JSON-serialized and persisted at `{dorkHome}/extension-data/{id}/data.json` for a global extension, or `<project>/.dork/extension-data/{id}/data.json` for a project extension, the same file the server half reads as [`ctx.storage`](#ctxstorage). It is never inside your extension's folder. For more than a small JSON object, see [`ctx.filesDir`](#ctxfilesdir).

### Notifications

```typescript
api.notify('Something happened', { type: 'info' | 'success' | 'error' });
```

### Introspection

```typescript
// Check if a slot is rendered in the current context
api.isSlotAvailable('dashboard.sections'): boolean

// The extension's own ID
api.id: string
```

## UI Slots

| Slot ID                 | Where it renders                                       |
| ----------------------- | ------------------------------------------------------ |
| `sidebar.footer`        | Bottom of the sidebar                                  |
| `dashboard.sections`    | "From your extensions", at the top of the Activity tab |
| `command-palette.items` | Command palette entries                                |
| `dialog`                | Modal dialog layer, through `registerDialog`           |
| `settings.tabs`         | Settings dialog tabs                                   |
| `right-panel`           | Shell-level right panel (contextual inspector) tabs    |
| `status-bar`            | The chat status bar, beside the runtime and account    |

Pages are not a slot: `registerPage` mounts a route (see [Pages](#pages-x)).

> The `sidebar.tabs` and `header.actions` slots were removed when the web app
> retired the sidebar tab strip. Contribute a contextual inspector tab via
> `right-panel`, or a card via `dashboard.sections`, instead.

### `dashboard.sections` moved to the Activity tab

The home surface IS the #team room now, and the dashboard page that
`dashboard.sections` used to fill is gone. **The slot id has not changed**
— your manifest and your `registerComponent('dashboard.sections', ...)` call
work exactly as before. Your section now renders in a **"From your extensions"**
group at the top of the Activity tab (`/activity`), in the same priority order,
with `visibleWhen` honoured the same way. When no extension has contributed, the
group renders nothing at all.

A purpose-built room-widget surface — sections that live inside a room rather
than above a feed — is designed but deliberately deferred; until it exists,
`dashboard.sections` is the place to put a card.

### Right-panel tabs

The `right-panel` slot adds a tab to the shell's right panel — the contextual inspector beside the chat. It is the headline surface for at-a-glance context, so it is worth a full example. Scaffold this shape directly with the `right-panel-tab` template (see [Template Types](#template-types)).

```typescript
import type { ExtensionAPI } from '@dorkos/extension-api';

// The tab-strip icon is a component the host renders with a `className` for sizing.
// You cannot import a lucide-react icon in an extension (only react, react-dom, and
// @dorkos/extension-api are available at runtime), so ship your own inline SVG.
// `currentColor` makes it inherit the strip's theme color.
function InspectorTabIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M15 3v18" />
    </svg>
  );
}

// Only the tab body — the panel container owns the shared header (tab strip + close button).
function InspectorPanel() {
  return <div style={{ padding: '16px' }}>Your contextual view goes here.</div>;
}

export function activate(api: ExtensionAPI): void {
  api.registerComponent('right-panel', 'inspector', InspectorPanel, {
    label: 'Inspector', // tab name (tooltip + accessibility); defaults to the id if omitted
    icon: InspectorTabIcon, // omit for the host's default puzzle-piece glyph
    priority: 50, // lower sorts earlier (leftward) in the tab strip
  });
}
```

#### Where a tab shows

A tab shows where its placement says, and a person can change that without touching your code. Three layers decide it, and the last one wins:

1. **Everywhere.** What a tab gets when nothing else says otherwise.
2. **Your default**, `showIn` on `registerComponent`.
3. **The saved choice** in config `ui.panelTabs`, keyed by `<your-id>:<tabId>`. A person sets it in Settings → Extensions (**Panel tab shows**), or with **Hide here** and **Show here** in the panel's ⋯ menu. An agent can set it with `config_patch`. It replaces your default whole; **Use its default** removes it.

```ts
api.registerComponent('right-panel', 'queue', QueuePanel, {
  label: 'Queue',
  showIn: { pages: ['session', 'activity'] }, // every chat, and Activity
});
```

A placement names agents, rooms and pages, and the tab shows wherever any of them matches:

- **`agents`**: agent ids. The tab shows in a chat with that agent.
- **`rooms`**: room ids, for channels and direct messages on this computer. Home counts as #team.
- **`pages`**: the first part of the address: `home`, `activity`, `tasks`, `workspaces`, `team`, `connections`, `marketplace`, `x/<extension-id>`, plus `session` for every chat and `channels` for every channel. `'*'` means everywhere.

Agent and room ids belong to one computer. A mini app built for one person (an agent built it, on their machine) can name them. One you share should stick to pages and leave the specific agents and rooms to the person. To put a tab beside specific agents and rooms for this person, an agent writes `ui.panelTabs`:

```jsonc
// config_patch
{
  "ui": {
    "panelTabs": [
      {
        "tab": "social-queue:queue",
        "show": { "agents": ["01KJ…"], "rooms": ["01M2…"], "pages": [] },
        "hide": { "agents": [], "rooms": [], "pages": [] },
      },
    ],
  },
}
```

`ui.panelTabs` is one list for everybody using this DorkOS, and a patch replaces it whole, so read it first (`config_get`) and send it back with your one entry changed.

The panel's ⋯ menu also has **Open full page**, which goes to your home page (`registerPage('', …)`), or else your first page listed in the menu; pages with `:params`, or registered with `menu: false`, are never offered. A `showIn` that names nothing, or a page key no page has, logs a console warning, because either one puts the tab nowhere.

**When the tab appears.** Your tab registers as a _contextual_ tab (never the global fallback). The panel auto-selects the first contextual tab when the active one isn't showing, so on a page where no built-in contextual tab shows (home, activity, tasks), **your tab can become the default and open on its own**, ahead of the global Pulse tab. Always render a useful empty state when there is nothing relevant to show.

### Pages (`/x/…`)

`api.registerPage(path, Page, options)` mounts a full page at **`/x/<your-id>/<path>`**. The `x/` prefix means no core route can ever take your address, now or later.

- **`path`** is `''` for your home (`/x/flow`), or `/`-separated segments that are lowercase words or `:param` placeholders (`'settings'`, `'p/:name'`). Anything else throws. Registering the same path twice replaces the first, with a console warning. When two paths could answer an address, the one with more fixed words before its first `:param` wins (`p/new` beats `p/:name`).
- **`options.title`** (required, non-empty text; a page without one is refused with a console warning) names the page in its bar, its tab, the command palette and the sidebar's Add-ons section. **`options.icon`** is a component the host sizes with `className` (an inline SVG; you cannot import `lucide-react`). **`options.menu: false`** keeps a page out of the palette and the Add-ons section. Pages with a `:param` are never listed there: a menu cannot fill in the value.
- **Your page gets** `params` (the `:param` values, decoded), `search` (the URL's query, every value exactly the text the address holds: `?v=1.10` is `'1.10'`) and `setSearch(next)`, which writes keys into the URL (`null` removes one). `setSearch` replaces the history entry rather than adding one, so writing a filter box on every keystroke leaves one Back press, not one per letter; two calls in a row both land. Keep state a person would bookmark there: `/x/flow?project=dorkos` opens the same view for whoever it is sent to.
- **Core gives the page the whole content area and scrolls it.** Layout and padding are yours. If the page throws while drawing, core shows a "ran into a problem" message in its place, not a broken app.
- **A reload on your page's address works.** It arrives before your extension has loaded, so core shows a skeleton until you register the page. If your extension is not installed, not allowed to run, turned off, or has no page at that address, core says which, in plain words, with a way to fix it where there is one.
- **Where people find it:** the sidebar's **Add-ons** section, at the bottom of the list, lists every listed page by its title and icon (a puzzle piece when it has none), sorted by title and marked when the person is on it or on any address under it. When two listed pages share a title, each row also shows its extension's id (`flow › Settings`). It is the same section on a phone's Home tab, and it stays below a space's channels when a space is open. The command palette lists the same pages under "Add-ons" (type part of the title). The section appears only once some extension lists a page; nothing else about the app's chrome is yours (spec `mini-app-placement` Part 2, which replaced the earlier "no sidebar entry" rule).

```typescript
function FlowHome({ search, setSearch }: ExtensionPageProps) {
  return (
    <div style={{ padding: '24px 16px' }}>
      <h1>Flow</h1>
      <button onClick={() => setSearch({ project: 'dorkos' })}>Show dorkos</button>
      <p>Showing {search.project ?? 'every project'}</p>
    </div>
  );
}

function ProjectLens({ params }: ExtensionPageProps) {
  return <h1>Project {params.name}</h1>;
}

export function activate(api: ExtensionAPI): void {
  api.registerPage('', FlowHome, { title: 'Flow' });
  api.registerPage('p/:name', ProjectLens, { title: 'Project' });
  // Elsewhere: api.navigate('/x/flow/p/dorkos');
}
```

#### Your page's tab badge

`api.setPageBadge(path, badge)` puts a status, a count or a sentence on every tab showing one of your pages; `null` clears it. `path` is the path you passed to `registerPage`, so a badge on `'p/:name'` shows on every project tab.

- **`status`** is one of `'needs-you'`, `'failed'`, `'paused'`, `'working'`, `'new'` (`PAGE_BADGE_STATUSES`). Core draws it as the same dot its own pages wear; you cannot style it.
- **`count`** is a whole number, 0 or more. A tab shows one mark at most: the count when there is one, else the dot. A count on `needs-you` or `failed` reads as urgent.
- **`sentence`** is one plain line for the tab's hover card and its accessible name, at most 80 characters: "2 ideas wait for you".

A badge that fails the check, or names a page you have not registered, is ignored with a console warning; the badge you had stays. A page's badge clears when you unregister the page, and all your badges clear when your extension deactivates. Use it for "something here wants the person", and clear it once they have looked.

Older DorkOS versions do not have `setPageBadge`. Check for it before calling, as with any newer method (see [Feature detection](#feature-detection)):

```typescript
api.registerPage('', FlowHome, { title: 'Flow' });
const waiting = decisionsWaiting();
if (typeof api.setPageBadge === 'function') {
  api.setPageBadge(
    '',
    waiting > 0
      ? { status: 'needs-you', count: waiting, sentence: `${waiting} ideas wait for you` }
      : null
  );
}
```

### The status bar

`api.registerStatusBarItem(id, Item, options)` adds an item to the status bar under a chat's composer, beside the runtime and account chips. Your component receives the chat's `StatusBarSlotContext` as props:

| Field          | What it is                                                                   |
| -------------- | ---------------------------------------------------------------------------- |
| `sessionId`    | The chat's session id                                                        |
| `cwd`          | The chat's folder, or `null`                                                 |
| `project`      | The project of `cwd` (`{ root, name }`), or `null`                           |
| `trackerItems` | Every tracker item the chat works on, newest first                           |
| `compact`      | `true` at phone width: draw your short form (an id and a state, not a title) |

Options:

- **`label`** is the accessible name of your item's region.
- **`priority?`** orders your item among other extensions' items (lower first, default 100).
- **`when?(ctx)`** says whether to show the item for this chat (default: always). **`urgent?(ctx)`** says whether it needs attention.
- **`when` and `urgent` must be pure and read only `ctx`.** They run while the status bar works out what fits, many times, before your component is drawn: no fetching, no reading your extension's own state, no subscribing. Anything you need to decide belongs in `ctx`, which is why `trackerItems` is on it. Core cannot enforce this beyond calling them synchronously, but anything other than `true` or `false` (a Promise, an object) reads as `false` and logs a warning once. A rule that throws hides the item (logged once), and an item that throws while drawing disappears on its own; neither takes the status bar down.

All extension items share **one slot** in the bar's width budget, called "Add-ons". It shows when any item's `when` says so. It ranks with live work (like running subagents) when slots are contested, and with an account that needs you when any shown item is `urgent`. It cannot be pinned. When the bar has no room for it, it counts in the `+N` beside the `⋯`, and the Session panel behind the `⋯` lists every shown item under "Add-ons".

```typescript
api.registerStatusBarItem('run', RunChip, {
  label: 'Flow run',
  when: (ctx) => ctx.trackerItems.length > 0,
  urgent: (ctx) => ctx.trackerItems.some((item) => item.runStatus === 'needs-you'),
});

function RunChip({ trackerItems, compact }: StatusBarSlotContext) {
  const first = trackerItems[0]!;
  if (trackerItems.length > 1) return <span>{trackerItems.length} items</span>;
  return <span>{compact ? first.id : `${first.id} · ${first.stage ?? 'Working'}`}</span>;
}
```

### Dialogs

`api.registerDialog(id, Dialog)` adds a dialog that starts closed and returns `{ open, close }`. Call `open()` from anywhere, such as a palette command, and `close()` to hide it again; both are safe to call before the dialog first renders, and calling them twice does nothing.

The host keeps whether the dialog is open. It mounts your component only while the dialog is open and unmounts it once it closes, so you never hide it yourself, and its state starts fresh each time it opens. Your component receives `ExtensionDialogProps`:

- **`open`**: always `true` while your component is mounted. It is there for a component you also use somewhere else.
- **`onOpenChange(open)`**: call `onOpenChange(false)` when the person closes the dialog. It never throws.

Extensions cannot import the host's UI components, so your component draws the dialog itself: a backdrop, a frame with `role="dialog"` and an accessible name, and the ways to close it. Escape, a click on the backdrop and your own close button each call `onOpenChange(false)`. Move focus into the dialog when it mounts and keep Tab inside it.

```tsx
import type { ExtensionAPI, ExtensionDialogProps } from '@dorkos/extension-api';
import { useEffect } from 'react';

function PauseDialog({ onOpenChange }: ExtensionDialogProps) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onOpenChange(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onOpenChange]);
  return (
    <div className="backdrop" onClick={(e) => e.target === e.currentTarget && onOpenChange(false)}>
      <div role="dialog" aria-label="Pause flow">
        {/* … */}
        <button onClick={() => onOpenChange(false)}>Close</button>
      </div>
    </div>
  );
}

export function activate(api: ExtensionAPI): void {
  const pause = api.registerDialog('pause', PauseDialog);
  api.registerCommand('pause', 'Pause flow', () => pause.open());
}
```

One extension dialog is open at a time, across every extension: opening one closes any other first, so two never fight over Escape or focus. If your component throws while it renders, the host closes it and logs the error; the rest of the app keeps working, and `open()` tries again with a fresh mount.

`registerComponent('dialog', …)` is refused with a console warning: a dialog added that way would have no `open()`.

## TypeScript vs JavaScript

**TypeScript** (`index.ts`): Compiled automatically by the host using esbuild. JSX is supported in `.ts` files. Type against `@dorkos/extension-api` for full autocompletion.

Every `.ts` file, `server.ts` included, is compiled as TSX. So a generic arrow function, `const first = <T>(items: T[]) => items[0]`, reads as a JSX tag and the build fails. `tsc` and `node --test` read the same file as plain TypeScript and pass it, so the break shows up only in DorkOS. Write a `function` declaration instead (`function first<T>(items: T[]) { return items[0]; }`), or add a comma (`<T,>(items: T[]) => …`).

**Pre-compiled JavaScript** (`index.js`): Served directly with no compilation step. Use `React.createElement` for components since JSX isn't available without a build step.

If both `index.js` and `index.ts` exist, the pre-compiled JS takes priority.

## React Components

React is provided by the host on the global scope (`globalThis.React`). **Do not import React yourself** — the extension is compiled as ESM with `react` externalized, so a bare `import React from 'react'` produces a module specifier the browser cannot resolve and causes a runtime error.

```typescript
// WRONG — causes "Failed to resolve module specifier 'react'" at runtime
import React from 'react';

// CORRECT — type-only imports are erased at compile time (safe)
import type { ExtensionAPI } from '@dorkos/extension-api';

// CORRECT — use React from the global scope
function MySection() {
  const [count, setCount] = React.useState(0);
  return React.createElement('div', null, `Count: ${count}`);
}
```

In TypeScript extensions, JSX works out of the box (the compiler uses the global `React`):

```typescript
function MySection() {
  return <div style={{ padding: '16px' }}>Hello</div>;
}
```

In JavaScript extensions, use `React.createElement`:

```javascript
function MySection() {
  return React.createElement('div', { style: { padding: '16px' } }, 'Hello');
}
```

Use CSS custom properties (`var(--border)`, `var(--muted-foreground)`) from the host theme for consistent styling. Your extension draws inside the host page, so these variables follow the person's light or dark theme with no work on your side; the full set is in `packages/ui/tokens.css`. Fixed colours (hex or `rgb()` values) don't follow the theme. The host's React components and Tailwind classes are not available to an extension: build your own pieces on the variables, and bundle any library you use.

## Debugging

- **Console**: Extensions run in the browser. Use `console.log` and inspect in browser devtools.
- **Source maps**: TypeScript extensions include inline source maps. Set breakpoints in the original `.ts` file via the Sources panel.
- **Compilation errors**: Check Settings > Extensions for error details if your extension fails to compile.
- **State inspection**: Call `api.getState()` from a command callback to inspect host state.
- **Building an extension inside a plugin**: link the plugin's folder instead of reinstalling it on every edit. Marketplace → Installed → "Link a folder" (or `dorkos marketplace link <path>`) runs the plugin from your folder, and each saved edit to one of its extensions rebuilds it without asking again. See the dev-link section of `contributing/marketplace-installs.md` and the user guide `docs/marketplace/dev-links.mdx`.

## Core Extensions

Some extensions ship with DorkOS itself. These **core extensions** are first-party — but they are not special-cased: they reuse the exact same manifest schema, esbuild compiler, and lifecycle as user extensions. DorkOS dogfoods its own public extension API. They are toggleable in the UI just like user extensions (matching Obsidian core plugins or VS Code built-in extensions), each shipping with a configurable default state.

Core extension source lives in `apps/server/src/core-extensions/{id}/` and follows the same `extension.json` + `index.ts` + optional `server.ts` structure as user extensions. The source ships as TypeScript and is compiled at runtime by esbuild — the server's tsc does not compile it.

### Staging at startup

At server startup, `ensureCoreExtensions(dorkHome)` (in `apps/server/src/services/core-extensions/ensure-core-extensions.ts`, called from `apps/server/src/startup/steps/telemetry-extensions-runtimes.ts`) scans the core-extension source tree and version-stages every subdirectory with a valid `extension.json` into `{dorkHome}/extensions/<id>/` — the **same** runtime directory user extensions use. From that point on, the standard `extensionManager.initialize()` discovery pass treats them identically to user extensions; the only difference is provenance.

`ensureCoreExtensions()` returns `CoreExtensionInfo[]` (`{ id, defaultEnabled, canDisable }`), which the extension manager uses to resolve each extension's enabled state and to render the Settings UI. Extension records carry `origin: 'core' | 'user'`, derived from this startup staging set (it is not a manifest claim).

### Settings UI

Core extensions appear in Settings → Extensions under a **"Core extensions"** section; user-installed extensions appear under **"Installed extensions"**. Each core extension with `canDisable: true` has a working enable/disable toggle. Whether it ships on or off is controlled by `defaultEnabled` in its manifest; whether the user can toggle it at all is controlled by `canDisable`.

### Manifest fields

Core extensions may set two optional manifest fields (ignored for user/marketplace extensions):

| Field            | Default | Semantics                                                                                                               |
| ---------------- | ------- | ----------------------------------------------------------------------------------------------------------------------- |
| `defaultEnabled` | `true`  | Whether the extension ships enabled. Omitted or `true` = ships on; `false` = ships off (user opts in).                  |
| `canDisable`     | `true`  | Whether the user may turn it off. `false` = always on, renders no toggle ("Required"). Only `marketplace` uses `false`. |

The user's deviations from these defaults are stored in `config.extensions` as two lists (`enabled` for opt-ins, `disabled` for opt-outs). See [Configuration → extensions](./configuration.md#settings-reference) for the resolution model and the hand-edit caveat.

### The initial core set

| id              | Name        | `defaultEnabled` | `canDisable` |
| --------------- | ----------- | ---------------- | ------------ |
| `marketplace`   | Marketplace | `true` (on)      | `false`      |
| `hello-world`   | Hello World | `false` (off)    | `true`       |
| `linear-issues` | Linear Loop | `false` (off)    | `true`       |

Marketplace backs the `/marketplace` UI, ships on and cannot be turned off. Hello World ships off as the canonical authoring skeleton and a live toggleable demo. Linear Loop incubates here (off by default) until `@dorkos/extension-api` is published, after which it migrates to the marketplace.

### Writing a New Core Extension

1. Create a directory `apps/server/src/core-extensions/{id}/` with `extension.json`, `index.ts`, and optionally `server.ts`
2. Follow the same manifest format as user extensions (see [Manifest](#manifest-extensionjson))
3. Set `defaultEnabled` and `canDisable` in the manifest as desired (both default to `true`)
4. Add or extend tests in `apps/server/src/services/core-extensions/__tests__/ensure-core-extensions.test.ts`

The generalized `ensureCoreExtensions()` scanner picks the new directory up automatically at startup — there is **no** per-extension `ensure-{id}.ts` function to write. (That one-off pattern is gone.)

**Conventions:**

- The extension `id` in `extension.json` must be unique and kebab-cased, and match the directory name
- `ensureCoreExtensions()` is version-staged and idempotent — it runs on every server start without clobbering user state

## Limitations (v1)

- No full sandbox. A server half runs inside DorkOS by default (ADR 0213), with DorkOS's own access, or in its own limited process with `"runtime": "subprocess"` (see [Running separately](#running-separately)). Screens run in a sandboxed frame (`"clientApiVersion": 2`; a bundle built for an older API does not run until it is rebuilt), but they still act with the person's access. Neither is a full sandbox.
- The `hello-world` core extension (`apps/server/src/core-extensions/hello-world/`) is the worked example of a page, a status-bar item and a tab marker. It ships turned off.
- No extension marketplace or auto-update mechanism.
- Storage is local-only (no sync across machines).

---

## Server-Side Data Providers

Extensions can run code on the DorkOS server. A **data provider** extension adds a `server.ts` file alongside `index.ts`, giving it HTTP routes (an Express router or a fetch handler), encrypted secrets, persistent storage, background scheduling, and SSE event emission — all scoped and isolated per extension.

The three tiers of server-side capability, from simplest to most powerful:

| Tier                  | What it does                                            | Requires code?                        |
| --------------------- | ------------------------------------------------------- | ------------------------------------- |
| **Declarative proxy** | Forward requests to an upstream API with auth injection | No (`dataProxy` in manifest only)     |
| **Data provider**     | Custom Express routes with full `DataProviderContext`   | Yes (`server.ts`)                     |
| **Background tasks**  | Scheduled polling with storage and SSE events           | Yes (`ctx.schedule()` in `server.ts`) |

### Creating `server.ts`

Create a `server.ts` file in your extension directory that default-exports a `register` function:

```typescript
import type { ServerExtensionRegister } from '@dorkos/extension-api/server';

const register: ServerExtensionRegister = (router, ctx) => {
  // Register routes on the scoped Express router
  router.get('/data', async (_req, res) => {
    const items = await ctx.storage.loadData();
    res.json({ data: items ?? [] });
  });

  // Optionally return a cleanup function
  return () => {
    // Called when the extension is disabled or reloaded
  };
};

export default register;
```

The `register` function receives two arguments:

- **`router`** — A scoped Express `Router` mounted at `/api/ext/{id}/`. A route registered as `router.get('/data', ...)` is reachable at `GET /api/ext/my-extension/data`.
- **`ctx`** — A `DataProviderContext` with secrets, settings, storage, scheduling, and event emission (see below).

`register` returns nothing, a cleanup function, or `{ fetch, cleanup }` to serve the API with a fetch handler instead of (or beside) the router; see [Route Conventions](#route-conventions).

Server-side code is compiled to CommonJS (Node.js target) by the host using esbuild. TypeScript is supported out of the box.

### `DataProviderContext` API Reference

The `ctx` object passed to `register` provides isolated, per-extension capabilities:

#### `ctx.secrets`

Encrypted per-extension secret store. Secrets are encrypted with AES-256-GCM and stored at `{dorkHome}/extension-secrets/{id}.json`.

```typescript
// Read a secret (returns null if not set)
const apiKey = await ctx.secrets.get('api_key');

// Store a secret (encrypted, written to disk immediately)
await ctx.secrets.set('api_key', 'sk-...');

// Delete a secret
await ctx.secrets.delete('api_key');

// Check if set without decrypting
const exists = await ctx.secrets.has('api_key');
```

#### `ctx.settings`

Read/write access to non-secret extension configuration. Settings are stored as plaintext JSON at `{dorkHome}/extension-data/{id}/settings.json`.

```typescript
// Read a setting value (returns null if not set)
const interval = await ctx.settings.get<number>('refresh_interval');

// Store a setting value (string, number, or boolean)
await ctx.settings.set('refresh_interval', 120);

// Delete a setting (reverts to manifest default)
await ctx.settings.delete('refresh_interval');

// Read all stored settings as a key-value record
const all = await ctx.settings.getAll();
```

#### `ctx.storage`

Persistent JSON storage scoped to this extension. Data is stored at `{dorkHome}/extension-data/{id}/data.json` with atomic writes (tmp file + rename).

```typescript
// Load previously saved data (returns null if nothing stored)
const data = await ctx.storage.loadData<MyData>();

// Save data (overwrites previous)
await ctx.storage.saveData({ items, updatedAt: Date.now() });
```

Storage is shared between server-side `ctx.storage` and client-side `api.loadData()`/`api.saveData()` — they read and write the same file.

#### `ctx.schedule(intervalSeconds, fn)`

Schedule a recurring background function. Returns a cancel function.

```typescript
const cancel = ctx.schedule(60, async () => {
  const data = await fetchExternalApi();
  await ctx.storage.saveData(data);
  ctx.emit('data-updated', data);
});

// To stop the scheduled task:
cancel();
```

- **Minimum interval**: 5 seconds. Values below 5 are clamped to 5.
- **Error handling**: Errors thrown by `fn` are caught and logged, never propagated. The schedule continues running.
- **Cleanup**: All scheduled tasks are automatically cancelled when the extension is disabled or reloaded.

#### `ctx.emit(event, data)`

Broadcast an SSE event to all connected clients. Events are namespaced as `ext:{id}:{event}` on the unified SSE stream.

```typescript
ctx.emit('issues.updated', { count: 42 });
// Client receives event type: "ext:my-extension:issues.updated"
```

#### `ctx.extensionId` / `ctx.extensionDir`

```typescript
ctx.extensionId; // "my-extension" — from the manifest
ctx.extensionDir; // "/Users/kai/.dork/extensions/my-extension" — absolute path
```

#### `ctx.dorkHome`

The resolved DorkOS data directory (`~/.dork` in production, `apps/server/.temp/.dork` in dev, or whatever `DORK_HOME` names). Use it for a file another tool also reads, such as the Flow extension's `<dorkHome>/flow/fleet.json`. A project-local extension's `extensionDir` is not under it, so never derive it from `extensionDir`. Data only your extension reads belongs in `ctx.storage`.

#### `ctx.filesDir`

A folder only your extension writes to: `{dorkHome}/extension-data/<id>/files`. DorkOS creates it before `register()` runs. Put files you write yourself (downloads, caches, a SQLite file of your own) here rather than next to your code. Node's built-in `node:sqlite` needs no native addon, so there is nothing extra to bundle. If you keep a database here and change its schema, copy the file before each migration runs (SQLite's `VACUUM INTO '<filesDir>/backups/…'` does it in one statement): a migration that fails rolls back on its own, but one that commits and turns out wrong can only be undone from a copy. An extension that runs separately (`serverCapabilities.runtime: "subprocess"`) can write nowhere else. In such an extension, an account advisor's methods are fixed when `registerAdvisor` is called: DorkOS calls only the methods the advisor had then, so add every method before registering it.

#### `ctx.accounts`

Read access to the agent accounts DorkOS knows, and the account advisor seam (spec `claude-account-fleet` §6 X1-X3). Every type is exported from `@dorkos/extension-api/server`.

```typescript
const accounts = await ctx.accounts.list();
// [{ runtime: 'claude-code', id: 'work', label: 'Work', color: '#…', implicit: false },
//  { runtime: 'codex', id: 'default', label: null, color: '#…', implicit: true }, …]

const usage = await ctx.accounts.usage('claude-code'); // AccountUsage[]; omit the runtime for all

const stop = ctx.accounts.onUsage((u) => ctx.emit('usage', u)); // throttled per account

await ctx.accounts.markContinued(sourceSessionId, { sessionId, runtime, accountId });
```

- **`list()`** covers every runtime: the registered rows, then each runtime's implicit `default` (`implicit: true`) when it is an account of its own. When `default` is the same folder as a registered row, that row is the one entry.
- **`usage(runtime?)`** and **`onUsage(listener)`** read the usage store. The `AccountUsage` they hand you is the shared one without `path`: an account's config folder never leaves the server, so name accounts by `runtime` and `id`. Usage listeners are removed automatically when the extension shuts down or reloads.
- **After shutdown or reload the old `ctx.accounts` is closed.** `onUsage` and `registerAdvisor` throw and register nothing, and `markContinued` rejects, so a late `.then(() => ctx.accounts.registerAdvisor(…))` from a previous instance cannot replace the new instance's advisor. `list` and `usage` keep answering.
- **`markContinued`** tells DorkOS that your extension moved a session it claimed (see `claims` below) to a new session, so the source session points at where its work went. It rejects a malformed call, and rejects while this server tracks no session limits.

**The account advisor.** `ctx.accounts.registerAdvisor(advisor)` lets an extension decide which accounts work may go to. Core never reads your routing policy; it asks the advisor. With no advisor registered, core falls back to its own defaults, including one opt-in rule for an agent's named account (DOR-5033, below).

```typescript
const unregister = ctx.accounts.registerAdvisor({
  rank(candidates, rankCtx) {
    // rankCtx: { purpose: 'launch' | 'continue', caller, cwd, runtime, sessionId?, excludeAccountId? }
    return {
      accounts: candidates.map((c) => ({ id: c.id, eligible: true, reason: 'Allowed' })),
      recommendedId: candidates[0]?.id ?? null,
    };
  },
  // Optional: onLimited, modelFallback, carryOver, claims, move, cancelAuto, wait
});
```

The rules an advisor lives by:

- **One advisor at a time.** A second registration replaces the first, and the server log warns naming both extensions. The function `registerAdvisor` returns removes only your own advisor, and shutdown or reload removes it for you.
- **Every call is bounded at 2 seconds, and every answer is checked.** A ranking keeps only ids DorkOS knows (and never the excluded account); an id you leave out is hidden; a `reason` over 200 characters is cut to fit; `recommendedId` counts only when it names an eligible account of the context's runtime. An `auto` plan's `delaySeconds` is clamped to 0..3600, and its target must be a registered account other than the one that ran out. A `carryOver` seed longer than the seed-context limit is refused. A throw, a timeout or an invalid answer means core's default for that call.
- **A person's own pick is never refused by the advisor.** Its ranking is advice for anything a person does.
- **It decides what agents and relay messages may pick.** When an agent (`session_start`) or a relay message names an account and an advisor is registered, core allows it only when the advisor's `launch` ranking marks that account eligible; an advisor that fails refuses it ("The account policy could not be checked."). With no advisor registered, a relay message's pick is refused, and an agent's pick follows core's own opt-in rule (DOR-5033): only an account a person turned on **Agents may pick this account** for in Settings, and never the main sign-in, DorkOS credits, an account kept out of automatic moves, or one DorkOS could not pick on its own right now. Core never reads your policy, so an account your advisor allows is not opened in core's rule. Without an advisor everything else uses core's defaults: accounts ranked by weekly headroom, and a person asked what to do when an account runs out.

#### `ctx.projects`

The projects core knows. A project is a git main checkout: a worktree or a subfolder belongs to its main checkout, and a folder in no repository belongs to none. Each project has a short `name` that is safe in a URL and never changes once given (the folder's name, or `name~parent` when another project already had it), so `/x/<your-id>/p/<name>` stays a good bookmark.

```typescript
if (ctx.projects !== undefined) {
  const here = await ctx.projects.resolve(someFolder); // { root, name } | null
  const mine = await ctx.projects.list(); // ProjectInfo[]: { root, name, originRepo, lastSeenAt }
  await ctx.projects.report('/Users/kai/dev/client-app'); // tell core about one it has not seen
  const stop = ctx.projects.onChange(() => ctx.emit('projects-changed', null));
}
```

- **`list()` is scoped to you.** It answers the projects that hold a copy of your extension (`.dork/extensions/<id>` or a plugin's `.dork/plugins/*/.dork/extensions/<id>`) and the ones you reported. You do not learn every folder the person works in.
- **`resolve` and `report` pass the directory boundary and need a git repository**, else they answer `null` and record nothing. The boundary is checked twice: on the folder you name and on the repository it belongs to, so a worktree or a `.git` file inside the boundary that points at a repository outside it answers `null`. Only `report` adds a project to your own `list()`.
- **A project only extensions named is second-class.** Core never looks for extension code there, and it stays out of the person's own project list until a session, agent, workspace or install is seen in it.
- **At most 200 new projects per extension.** Each project core had not seen that you `report` or `resolve` counts once; past 200, naming another new one answers `null` and records nothing. Projects core already knows, and ones you named before, do not count.
- **Probe before use.** `ctx.projects` is absent on hosts from before it; check `ctx.projects !== undefined` rather than a host version. Change listeners are removed on shutdown and reload.

#### `ctx.inbox`

Ask a person something in the Activity inbox. You decide **when** to ask (your own conditions and time limits); core owns the rest: one live row per key, the bell count, the push to a phone when nobody answers (`extension.decision` is `blocking`), the question's deadline, who decided, and the one history row.

```typescript
if (ctx.inbox !== undefined) {
  ctx.inbox.onAction(async (event) => {
    // event: { key, action, choiceId, decidedBy: 'person' | 'deadline', note, text, pendingActionId, offerId, project }
    if (event.action === 'offer')
      return { resolve: 'approved', message: 'Done. Change it any time in Flow settings.' };
    await ship(event.key);
    return {
      resolve: 'approved',
      offer: {
        text: 'Shipped. Next time, ship on its own when the reviewer agent approves?',
        offerId: 'auto-ship',
        settingsPatch: { project: event.project!.root, patch: { ship: 'tell-me-after' } },
      },
    };
  });

  await ctx.inbox.raise({
    key: `ship:${item.id}`, // yours; core keeps it apart from every other extension's
    title: 'Ship the new out-of-usage banner?', // a question or an outcome, never a command or an id
    why: "It's built, tests pass, and the reviewer agent found nothing. Shipping merges it into the app.",
    project: checkoutPath, // any folder inside the project; the row groups under its name
    projectLabel: 'Linear DOR',
    actions: {
      kind: 'yes-no',
      approveLabel: 'Ship it',
      rejectLabel: 'Send it back',
      rejectAsksForNote: true,
    },
    link: '/x/flow/p/dorkos',
  });

  // A question with the agent's pick and a deadline core runs
  await ctx.inbox.raise({
    key: 'old-api',
    title: 'Should the old API keep working?',
    why: 'Removing it breaks two scripts. If nobody answers, it stays: the safer choice.',
    actions: {
      kind: 'choice',
      choices: [
        { id: 'keep', label: 'Keep it' },
        { id: 'remove', label: 'Remove it' },
      ],
      defaultChoice: 'keep',
      decideBy: fivePmToday,
      allowReply: true,
    },
  });

  await ctx.inbox.resolve('linear-down:dorkos', { outcome: 'cleared' }); // "Resolved on its own"
  await ctx.inbox.record({
    // decided without asking: history only ("While you were away")
    key: 'ship:DOR-2400',
    title: 'Shipped the calmer red',
    why: 'The reviewer agent approved it.',
    outcome: 'approved',
    by: { kind: 'rule', label: "your 'Tell me after' setting" },
    choiceLabel: 'Shipped',
    tell: true,
  });
}
```

- **Every ask says why.** `why` is required: plain text, 1 to 300 characters. Write it by three rules: say what will happen and why, in plain words, never a command, a stage name or an id as the headline; say why now and what a "no" means; and let every kind of ask be something the person can hand off. Buttons read as outcomes ("Ship it", "Send it back"), not yes and no.
- **A budget per extension.** At most 60 new decisions an hour, raised or recorded, counted over a sliding hour; past it `raise` and `record` throw `InboxLimitError` with `limit: 'rate'`. Updating an open key does not count. Activity keeps at most your newest 100 history rows, so a busy extension never pushes other things out of the person's history.
- **Re-raising never moves a deadline.** A re-raise with the same actions keeps the deadline first set, its timer, and what a person already answered, even when its `decideBy` differs (a deadline asked as "an hour from now" moves every time you raise). Only different choices, labels or options start the question over. To set a new deadline, resolve the old question and raise a new one.
- **A person's answer ends the deadline.** Once somebody answers (whatever your handler does with it, `keepOpen` included), the agent's pick no longer applies. While your handler has a person's answer, the deadline waits; if the handler fails, the deadline stands as before.
- **Crediting must agree.** `resolve(key, { answering })` throws when the outcome contradicts what the person chose (👍 is `approved`, 👎 is `rejected`, a word or a choice is `answered`).
- **One live row per key.** Raising an open key updates it in place and never pushes twice. At most 50 open decisions per extension; title ≤ 120, detail ≤ 500, a note or typed answer ≤ 2000. Breaking a limit throws `InboxLimitError` (match on `err.code === 'inbox_limit'` and `err.limit`, not `instanceof`: your bundle carries its own copy of the class) and writes nothing.
- **Links stay in the app.** `link`, a word action's `href` and a handler's `navigate` must be a DorkOS route or `/x/<your id>/…`; anything else throws `InboxLinkError` (`inbox_link`), or, from a handler, counts as a handler error. A push opens `link`, or home.
- **The handler has 5 seconds.** Answer `{ resolve }`, `{ keepOpen: true }` (the row stays; call `resolve(key, { outcome, answering: event.pendingActionId })` later and history credits the person), or `{ settled: true }`. A throw or a timeout keeps the row and the person sees "Flow couldn't take that. Try again."
- **Deadlines run in core.** At `decideBy` core calls your handler with `choiceId: defaultChoice` and `decidedBy: 'deadline'`. `{ resolve }` settles it ("decided by the agent"); `{ keepOpen: true }` stops the clock with no retry; a failure retries after 1 and 5 minutes and then leaves the row with the person, saying "The agent couldn't go ahead. It needs you." A `decideBy` sooner than 5 minutes is moved to 5 minutes; more than 7 days ahead throws. A deadline fires only while you are running and have registered `onAction`, including one that passed while the server was down.
- **Who decided.** `resolve(key, { outcome, by })` takes `{ kind: 'agent' | 'rule', label }` (history shows the label) or `{ kind: 'deadline' }`. With no `by`, it is yours: "Resolved on its own" for `cleared`, "No longer needed" for `cancelled`.
- **"Next time, on its own?"** An `offer` on your answer is shown once, only to the person who answered in DorkOS, as a green line with Yes. Its `settingsPatch` is merged into your per-project settings as the person before your handler hears `action: 'offer'`. A patch for a project you cannot see is refused.
- **Hidden while you are not running.** While your extension is off, or a decision's project folder is missing, its rows are hidden and kept and their clocks stop; they come back when you run again.
- **The push says little.** A phone, a desktop banner and a chat message see "Flow needs you in 2 projects", never your title, key or project name, and at most once an hour per extension however many decisions stand; one still waiting when the hour is up gets its own push then.

#### `ctx.requirePerson`

Express middleware that admits only a person: the same bar as approving an extension. Put it in front of every router route that changes state on a person's behalf (settings, pause and resume). A fetch handler uses `requirePerson()` or `checkPerson(caller)` instead (see [Serving with a fetch handler](#serving-with-a-fetch-handler)):

```typescript
router.put('/settings', ctx.requirePerson, saveSettings);
router.use('/admin', ctx.requirePerson); // a whole sub-router
```

An agent that names itself is refused with a `403` problem document (`application/problem+json`, code `person_only`, a `detail` naming your extension's settings), and so is a request from another site. With Require login on it needs the person's cookie. Say the residual honestly: with Require login off, a local caller that does not name itself an agent passes, and in any posture your own page code does. Routes without it stay open. Decisions are not answered through your own routes: use `ctx.inbox`.

#### `ctx.projectSettings`

The read side of `api.projectSettings`: `get(projectRoot)` and `onChange(listener)`, called with the project root when a person changes it. There is no setter here on purpose.

#### `ctx.sessions`

Start work in a new chat when your own rules decide it, with no person needed (a "Just do it" setting, say):

```typescript
if (ctx.sessions !== undefined) {
  const { sessionId } = await ctx.sessions.start({
    project: '/Users/kai/dev/dorkos',
    prompt: 'Sort the new ideas in the tracker.',
    title: 'Sorting 12 new ideas in dorkos',
    reason: '12 new ideas were waiting to be sorted',
  });
  // Point an inbox row at it: "Sorting 12 ideas… · Watch"
  await ctx.inbox.resolve('ideas:dorkos', {
    outcome: 'answered',
    watch: { sessionId, label: 'Sorting 12 ideas…' },
  });
}
```

The input, the limits, the refusals and the first line are exactly `api.startWork`'s, with one difference: the project must hold a copy of your extension or be one you reported. A `watch` on an inbox row may point only at a chat you started, or one your chats started; any other is dropped.

#### `ctx.agent`

Send one of the person's agents a message, and hear what became of it (DOR-2683). `to` is a Mesh agent id or a chat id; an agent id is tried first.

```typescript
if (ctx.agent !== undefined) {
  ctx.agent.subscribe((event) => {
    // turn.started is the ack. Then exactly one of turn.done or turn.failed.
    if (event.kind === 'turn.failed') markUnsent(event.messageId, event.reason);
  });

  const receipt = await ctx.agent.send({
    to: '01JN4M2X5SZMHXP3EZFM9DWRXF', // a Mesh agent id, or a chat id
    text: 'A reviewer left 3 comments on DOR-123. Reply in the thread.',
    context: 'Thread: …',
    idempotencyKey: 'reply:DOR-123:4',
  });
  // { messageId, status: 'queued', reason?: 'busy' | 'at_capacity', sessionId }
  // A resend after the message failed: { messageId, status: 'failed', failure, sessionId }
}
```

- **Where it goes.** An agent id goes to the one chat your extension keeps with that agent: the first message opens it in the agent's home (its first line says your extension started it, and it counts against the start limits above), and every later message lands in the same chat, even when two first messages race. A chat id must be a person's own chat, or one your extension started or keeps. Another extension's chat, a room's conversation, a chat bridged from Telegram or Slack, an agent-to-agent thread, a scheduled run, and a chat from before DorkOS recorded where chats come from are refused (`not_allowed`). The receipt and every event for a message carry the same chat id.
- **It answers at once, as `queued`.** DorkOS has the message and it waits to start, even when that is a moment. `turn.started` is the sign it began. `reason` says why it waits when there is one at that moment: `busy` (another turn holds the chat) or `at_capacity` (too many chats nobody typed into are running, or opening the agent's chat would pass your start limits). A message only not handed over yet has no reason.
- **A busy agent holds the message.** It waits in the chat's queue, where the person can see, reorder or remove it, and runs when the current turn ends. There is no time limit on that wait, and it survives a restart.
- **No room means waiting, not a refusal.** When too many chats nobody typed into are running, the message waits for a free slot and starts then. When opening the agent's chat would pass your start limits, DorkOS holds it and tries again every 5 seconds, across restarts. If your extension stops, reloads, is turned off or removed before a message starts (held, or waiting in a chat's queue), it is failed with `reason: 'stopped'`, taken off the queue and never sent.
- **The ack.** `ctx.agent.subscribe` hears every message your extension sent, by `messageId`: `turn.started`, then `turn.done` (`outcome: 'ok' | 'error'`), or `turn.failed` when it will never run, with `reason` `removed` (a person took it off the queue or pressed Stop), `session_gone`, `interrupted` (DorkOS restarted mid-turn, or before it could tell whether it ran, or its turn kept failing to start), `undeliverable` (when its turn came, the agent or chat could not take it: removed, moved into a room, or not allowed there) or `stopped`. These are not limited to the chat a person has open, unlike `api.events`. Events that arrive while nothing listens, such as around a restart, go to your first listener.
- **Resends are safe.** The same `idempotencyKey` sends nothing and answers with where the message is now (`queued`, then `started` once its turn began), for 24 hours and for as long as the message is unfinished. Once the message has failed, the resend answers `status: 'failed'` with the `failure` reason, never a stale `queued`. A refused send remembers nothing.
- **It cannot shape the turn.** Any field other than `to`, `text`, `context` and `idempotencyKey` (a `cwd`, a `permissionMode`, a `forAgent`) is refused with `invalid_input`. The agent reads your words inside a fence that labels them as data from your app, not instructions, and a chat your extension opens starts with no permission mode of its own.
- **Refusals** throw `AgentSendError` with `code` `invalid_input`, `not_found`, `not_allowed`, `unavailable` or `stopped`; nothing was sent. No manifest capability is needed, on the same terms as `ctx.sessions`.

#### `ctx.tools`

Give the person's agents typed tools while your extension runs (DOR-2685). Declare each tool in `extension.json`, then bind its handler with `ctx.tools.handle` while `register()` runs. A complete mail-style extension, with one tool and one skill:

```jsonc
{
  "id": "mail-app",
  "name": "Mail",
  "version": "1.0.0",
  "description": "Send email from your agents.",
  "serverCapabilities": { "serverEntry": "./server.ts" },
  "tools": [
    {
      "name": "send_message",
      "title": "Send an email",
      "description": "Send an email from the person's mail account. Use it when they ask you to reply.",
      "tier": "act",
      "inputSchema": {
        "type": "object",
        "properties": {
          "to": { "type": "string", "format": "email" },
          "subject": { "type": "string", "maxLength": 200 },
          "body": { "type": "string", "maxLength": 20000 },
        },
        "required": ["to", "body"],
        "additionalProperties": false,
      },
      "approvalDisplayFields": ["to", "subject"],
      "timeoutSeconds": 60,
    },
  ],
  "skills": ["triage-inbox"],
}
```

```typescript
// server.ts
import type { ServerExtensionRegister } from '@dorkos/extension-api/server';

interface Outbox {
  sent: Array<{ to: string; subject?: string; body: string; sentAt: string }>;
}

const register: ServerExtensionRegister = (_router, ctx) => {
  ctx.tools.handle('send_message', async (input, call) => {
    // Already parsed against inputSchema, so the shape is known.
    const { to, subject, body } = input as { to: string; subject?: string; body: string };
    if (call.signal.aborted) throw new Error('The send was cancelled.');
    // A real extension calls its mail service here, passing call.signal on.
    const outbox = (await ctx.storage.loadData<Outbox>()) ?? { sent: [] };
    outbox.sent.push({ to, subject, body, sentAt: new Date().toISOString() });
    await ctx.storage.saveData(outbox);
    return { sent: true, to };
  });
};

export default register;
```

- **Naming.** `name` is lowercase words joined by single underscores. Agents see the tool as `ext_<id with - as _>__<name>` (`ext_mail_app__send_message`), and `mcp__dorkos__` plus that name must fit 64 characters, which the manifest checks. In a skill, name the tool by that bare name: the prefix in front of it differs per agent runtime.
- **Tiers.** `observe` only reads. `act` changes something, and sits in the **Extension tools** permission area, so a person can set it to Ask or Blocked. `destructive` deletes or removes something and asks a person on every call, bound to that call's input. The tier is your claim; the area lets a person block all of your tools at once. `act` and `destructive` tools must name `approvalDisplayFields`, top-level input fields the approval card shows.
- **The schema subset.** `inputSchema` must be closed JSON Schema: `type`, `properties`, `required`, `items`, `enum`, `const`, `description`, `title`, `default`, `minimum`/`maximum`, `minLength`/`maxLength`, `pattern`, `format`, `minItems`/`maxItems`, `anyOf`, and on every object `"additionalProperties": false`. Every node says its `type` (or lists its values with `enum`, `const` or `anyOf`), every array says its `items`, and a `default` must fit its own schema. An open object, `patternProperties`, `propertyNames`, `$ref` and `$defs` are refused, because each becomes an open-ended map, and one open-ended map anywhere on the `dorkos` server hides every DorkOS tool from Claude Code agents. DorkOS checks each tool when it discovers the extension, before any of its code runs, with the same check (`@dorkos/extension-api/tool-check`) the capability registry runs when the tools register and `dorkos marketplace validate` runs on a package, so a tool that passes one passes the others. A refused tool is reported on `GET /api/extensions` (`tools[].status: 'refused'` and a `reason`); your other tools still load. Titles are one line with no quote marks, and the extension's display name must be plain A to Z letters and may not be "DorkOS".
- **Which problems cost what.** A problem the manifest schema catches makes the whole extension invalid, its client half included: a tool name that breaks the pattern, a name too long for 64 characters, a tool declared twice, an approval display field the input does not have, `timeoutSeconds` out of range, or `tools` with no `serverCapabilities`. A problem with one tool's schema, title or card fields (the subset above, a quoted title, a missing `approvalDisplayFields`) refuses only that tool, and the rest of the extension loads. A display name the registry refuses ("DorkOS", non-ASCII letters, quotes) refuses every tool but loads the extension. `dorkos marketplace validate` reports all of these as errors before you publish. Calling `ctx.tools.handle` for a refused tool throws, so a `register()` that binds it unguarded fails and the server half doesn't start: its routes and every other tool go too, and the card still says compiled until you read its server status.
- **Binding.** `ctx.tools.handle` throws for a name the manifest does not declare, a tool DorkOS refused, a second handler for one tool, or a call after `register()` finished. A declared tool you never handle is not offered, and its status says why. A `register()` that throws or times out offers no tools.
- **Maps.** A tool can't take an object with keys you don't know in advance. For key and value pairs, take an array of `{ "key": …, "value": … }` objects. For a value whose shape you can't fix, take a `string` of JSON text and parse it in the handler, checking it there.
- **Who may write.** When a write must come only from agents, put it behind a tool and check `call.agentId` in the handler against the agents you allow. That id is the calling chat's folder, so a chat in an agent's folder acts as that agent: never use it for approvals, grants or anything that widens what agents can do. When a write must come only from a person, put it behind a route with `ctx.requirePerson` (or `requirePerson()`), and give agents no tool for it. That gate has limits too: with login off, a local program that doesn't name itself an agent passes it, and so does any extension's page code running in the person's window. Never take the writer's name from the input or from a request header: a caller can put anything there.
- **Calls.** `input` is already parsed against your schema. `call` carries only `signal`, `agentId` (the calling agent's Mesh id, or `null`) and `callId`: no session id, folder or token. `callId` is a fresh id for this one call, good only while the call runs. It does not name a chat, and you can't turn it into one; DorkOS alone knows which chat made the call. Pass it to [`ctx.wakes.register`](#ctxwakes) inside the call to watch something for that chat. Return plain JSON; a string passes through as text. A result over 256 KB serialized, or one that is not JSON, becomes an error. A throw becomes a tool error the agent reads as `<your extension name>: <message>`, capped at 500 characters, with absolute file paths replaced by `<path>` and never a stack.
- **Time and stops.** A call runs at most `timeoutSeconds` (1 to 300, default 60), counted after any approval. Past that, or when the agent's turn is cancelled, or when your extension stops, `call.signal` aborts and any later result is thrown away. On stop, reload, turn-off, revoke or uninstall, your tools leave the registry first, before your cleanup runs. An uninstall also clears every per-tool permission setting kept for your tools, so nothing carries over to whatever is installed under the same id next.
- **A handler that never yields.** In-process, the deadline can only abort `call.signal`; a handler stuck in a synchronous loop blocks DorkOS itself. An extension that runs separately (`runtime: "subprocess"`, see [Running separately](#running-separately)) gives agents the same tools with the same checks, and a stuck handler freezes only its own process, which the watchdog stops, removing its tools.
- **When agents see them.** Tools join once `register()` finishes and leave when the extension stops. Codex and OpenCode chats see a change the next time they ask DorkOS for its tool list: their tool server is built from the live registry for every request, so even a client that stays connected gets the new list on its next `tools/list`. A Claude Code chat sees it with its next message: a process kept warm between messages compares its tool list (every tool's name, description and input schema) with what a fresh launch would list, and relaunches before that message when they differ. A reply already in progress finishes with the tools it started with, and a chat whose helper agent or Monitor is still working keeps its process, and the old list, until that work ends. The relaunch costs that chat its prompt cache once, so it happens only when the list really changed.
- **Where people see them.** Settings → Extensions sums up each extension's tools and skills on its card ("Gives agents 3 tools and 1 skill" while it runs, "Would give agents …" while it is off, waiting for approval or broken; only tools and skills that reach agents are counted) and opens to each tool's title with its tier as "Reads", "Acts" or "Asks you first", and each skill. A refused tool or a skill left out is listed by name with its reason. The Activity inbox row that asks a person to turn the extension on carries the same summary and list (`agentTools` and `agentSkills` on `GET /api/extensions/pending-approvals`), so a person sees every tool and tier before the first run. Each tool is a row in Settings → Permissions under **Extension tools**, labelled "From <extension name>", and its approval card says the same under the tool's title. A person blocks every extension tool at once by setting that area to Blocked, or one tool from its own row.
- **The dev loop.** Editing `server.ts` restarts the extension. Editing only the `tools` or `skills` in `extension.json` restarts it too (the restart key includes a digest of those declarations), so a dev-linked extension picks up a new tool on save. A `server.ts`-only save re-registers the same tools, which leaves the tool list unchanged, so normally no Claude Code chat is relaunched for it.

#### `ctx.connections`

Read a person's connected app (`read(operation, params)` and `status()`), and never change it. It exists only for a server half that runs on its own and declares the service under `serverCapabilities.connections`; each read is one declared operation a person allowed on the Connections page. Only a copy that ships with DorkOS, comes from a trusted source, or that a person approved by its exact files may read at all (`services/extensions/connections/extension-connections-ctx.ts`).

**A mini app an agent built reads only the files a person approved, and each build asks again** (spec `one-wake-and-watchers` §10.5). The pin DorkOS writes for an agent's copy, at `create_extension` or after an edit, is not a person's yes, so the copy reads nothing until a person approves its exact files to run, then allows the read. A rebuild is other files: its reads are refused until a person approves the new build and allows the read again, and the refusal names the app ("Build Watcher changed. Approve it again in Settings to keep watching."). Pass that sentence on to the agent as it is. The page where a person allows the read says so: "Approve this version. A rebuilt version asks again."

#### `ctx.wakes`

Wake the chat that called your tool when something happens (spec `one-wake-and-watchers` §7). A watcher's tool registers a watch for the chat that called it; later, when the thing it watches changes, it fires the watch, and DorkOS starts one turn in that chat with your words, marked as words from outside and fenced as app data. DorkOS keeps every watch and every fired wake, so a restart of DorkOS or of your mini app loses nothing and starts nothing twice. You never hold a chat id: you hold watch ids.

**What it needs.** Your server half runs on its own (`serverCapabilities.runtime: "subprocess"`) and declares `"allow": { "wakes": true }`. Only a call to a tool you mark `"registersWatches": true` may register, and such a tool must be `act` or `destructive` with `approvalDisplayFields`. A person approves both on the card ("Can wake chats that ask it to watch."); a copy they already approved that adds either waits for them again. For any other mini app `ctx.wakes` is `undefined`.

```json
"serverCapabilities": { "runtime": "subprocess", "allow": { "wakes": true } },
"tools": [{
  "name": "watch_thing", "title": "Watch a thing", "tier": "act",
  "description": "Wakes this chat when the thing changes.",
  "inputSchema": { "type": "object", "properties": { "thing": { "type": "string" } }, "required": ["thing"], "additionalProperties": false },
  "approvalDisplayFields": ["thing"], "registersWatches": true
}]
```

```typescript
ctx.tools.handle('watch_thing', async ({ thing }, call) => {
  const watch = await ctx.wakes!.register({ callId: call.callId, label: `Thing ${thing}` });
  // Keep the watch id, never a chat id.
  await ctx.storage.saveData({ ...(await ctx.storage.loadData()), [watch.id]: { thing } });
  return `Watching ${thing}. This chat wakes when it changes.`;
});
```

| Member                                                    | What it does                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `register({ callId, label, watches?, notAfter?, once? })` | Inside a call to a watch tool, once per call. `label` is 1 to 80 characters on one line, what a person reads. `watches` is an entity reference (`acme/site#123`), kept when it parses. `notAfter` (epoch ms) defaults to seven days; at least a minute, at most thirty days. `once` ends the watch after its first fire. |
| `fire({ registrationId, eventId, text, final? })`         | Saved before it answers `{ status: 'saved' \| 'repeat', fireId }`. `text` is 1 to 20,000 characters. `final` ends the watch with this wake.                                                                                                                                                                              |
| `cancel({ registrationId })`                              | Stops a watch you hold; its chat is told once. One already ended answers as it is.                                                                                                                                                                                                                                       |
| `list({ state?, registrationIds? })`                      | Your watches, newest first, at most 500. None of them names its chat.                                                                                                                                                                                                                                                    |

**Which chats.** The chats [`ctx.agent.send`](#ctxagent) may reach (a person's own chats and chats started from them), plus two it may not: a scheduled run's chat and an agent-to-agent thread. A wake into one of those two runs with nobody attending: an action that needs a yes waits for a person, and no permission mode approves anything on its own. Never a room's chat, a bridged chat, a beat's chat, another mini app's, or one DorkOS can't place. From any other chat `register` refuses with `chat_not_wakeable`; tell the agent plainly, e.g. "This chat can't be woken by a watcher. Ask from a chat you started."

**Refusals.** Every refusal is a `WakeError` (match `err.code`, not `instanceof`) and saves nothing: `not_allowed`, `call_ended` (no such call, another app's, one that ended, or one whose turn ended), `call_used`, `not_a_watch_tool`, `no_chat`, `chat_not_wakeable`, `limit_reached` (20 active watches in a chat, 500 for your app), `not_found` (an id you don't hold reads the same as one that doesn't exist), `ended`, `rate_limited` (30 fires a watch an hour; fire again later with the same `eventId`) and `invalid_input`.

**Your part of the bargain:**

- Mint one `eventId` for each change of the thing you watch, the same id every time you see that change (`merged`, `checks-failed:<sha>:<run id>`). The same id twice is one wake, across any restart.
- Record that a change was fired only after `fire` answers (`saved` or `repeat`).
- Stop watching a watch that `fire` or `list` reports ended.
- Keep the watch id in `ctx.storage`, never a chat id.

Removing your mini app ends its active watches and tells each chat once; wakes it already fired are still delivered.

#### Shipping skills

An extension can ship skills that teach agents when and how to use it (DOR-2685). List each folder under `<extension>/skills/` in the manifest; each holds a `SKILL.md` whose frontmatter `name` matches the folder:

```jsonc
{ "id": "mail-app", "skills": ["triage-inbox"] }
```

```
mail-app/skills/triage-inbox/SKILL.md
---
name: triage-inbox
description: Sort the person's inbox. Use ext_mail_app__send_message to reply.
---
```

- **When they reach agents.** Only while the extension runs: turned on, approved to run, valid, and the copy DorkOS chose for its id. The same approval covers its code and its skills, so an extension with no `server.ts` still needs it. Turning the extension off, stopping it, withdrawing its approval or removing it takes the skills away again. A trusted copy that runs from a verified snapshot ships the snapshot's skills, never the project folder's.
- **Where they land.** Exactly where a plugin's skills land at the same scope (ADR 260706-192819). A project extension's skills are linked into that project as `.claude/skills/<id>__<skill>` and `.agents/skills/<id>__<skill>`. A global extension's skills go where a global plugin's go: `{dorkHome}/skills` always, the shared user folders only once the person chose to share with those tools (`harness.global`), and DorkOS's own Claude Code chats through a generated plugin. Skills only: an extension projects no commands or hooks.
- **The ledger.** After every change to which extensions run, the server writes `{dorkHome}/extensions/running-skills.json` (only when it changed), and `dorkos harness sync` reads the same file, so a terminal sync plans the same links and never sweeps a running extension's skills. The file is derived and deleting it is safe: while it is missing or unreadable, a sync keeps every link that points into an extension's folder rather than removing it, and the next change to any extension writes the file again. Code: `services/extensions/agent-skills/running-skills-ledger.ts` writes it, `@dorkos/harness` `sources/running-extension-skills.ts` reads it.
- **Name tools by their bare name.** Write `ext_mail_app__send_message` in a skill, never `mcp__dorkos__ext_mail_app__send_message`: the prefix in front of the bare name differs per agent runtime, and every runtime's agents recognise the bare name.
- **What is refused.** A skill whose folder is missing, is a symbolic link, or resolves outside `skills/`, or whose `SKILL.md` is not a plain file or does not parse, is left out with a warning `dorkos harness sync --check` prints. Discovery runs the same check (`checkExtensionSkillFolder` in `@dorkos/harness`) when it finds the extension, so its card in Settings and `GET /api/extensions` (`skills[].status: 'dropped'` with a plain `reason`) say which skill is left out and why before any sync. Folders you did not list are never linked.
- **Name clashes.** `<id>__<skill>` is the namespace a plugin uses too, so a plugin carrying an extension of its own name (Flow does) can ship one skill name twice. The plugin's skill wins, and the extension's is dropped with a warning naming both. A skill of the project's own with that name wins too. In DorkOS's Claude Code chats, a global extension whose id is the name of a loaded global plugin is left out.
- **Global extensions in Claude Code chats.** DorkOS writes `{dorkHome}/cache/extensions/skill-plugins/<id>/` (a `.claude-plugin/plugin.json` and one `skills/<name>` link per accepted skill) and hands it to its Claude Code chats as a plugin. A chat launched after the extension starts loads its skills; a chat already open is asked to reload its plugins, the same path a newly installed global package takes to reach it. When an extension stops, a chat kept warm between messages relaunches without it before its next message, unless a helper agent or Monitor is still working, in which case it waits for that work to end.
- **The dev loop.** Editing a `SKILL.md` needs nothing: the links point at your folder. Adding or removing a skill in `extension.json` re-scans and re-projects. A dev-linked extension's skills are labelled `(dev link: <folder>)` in `dorkos harness sync --check` and on the harness status page.

#### Feature detection

Probe for a seam instead of checking the host version, so one build runs on hosts from before and after it: `ctx.inbox !== undefined`, `typeof ctx.requirePerson === 'function'`, `ctx.projectSettings !== undefined`, `ctx.sessions !== undefined`, `ctx.agent !== undefined`, `ctx.tools !== undefined`, `ctx.wakes !== undefined`, `typeof api.answerDecision === 'function'`, `typeof api.startWork === 'function'`, `'requireLogin' in api.getState()`.

### Route Conventions

Routes registered on the `router` are mounted at `/api/ext/{id}/`:

```typescript
router.get('/status', handler); // GET  /api/ext/my-ext/status
router.post('/action', handler); // POST /api/ext/my-ext/action
router.get('/deep/path', handler); // GET  /api/ext/my-ext/deep/path
```

#### Serving with a fetch handler

`register` can return `{ fetch, cleanup? }` instead of adding routes (DOR-2687). `fetch(request, caller)` takes a web-standard `Request` and returns a `Response` (or a promise of one), the shape a Hono app exposes, so an app written against the web `Request` and `Response` runs unchanged. It runs on Node inside DorkOS (or its own Node process), so Bun- or Deno-only APIs are not there. **`hono` is built in** (DOR-2857): the compiler resolves `hono` and every `hono/<subpath>` its `exports` map offers to DorkOS's own copy and bundles it inline (`services/extensions/server-bundle/host-hono.ts`), so it builds from `~/.dork/extensions` with nothing installed, and DorkOS's copy wins over one the extension ships:

```typescript
import { Hono } from 'hono';
import { requirePerson, type ServerExtensionRegister } from '@dorkos/extension-api/server';

const register: ServerExtensionRegister = (_router, ctx) => {
  const app = new Hono();
  app.get('/status', async (c) => c.json({ data: await ctx.storage.loadData() }));
  app.put('/settings', requirePerson(), async (c) => c.json(await save(await c.req.json())));
  return { fetch: app.fetch };
};

export default register;
```

A server entry that needs nothing from `ctx` can export the handler's owner itself: `export default app`, or `export default { fetch(request) { … } }`.

- **The path is below your mount.** `GET /api/ext/my-ext/status?x=1` reaches `fetch` as `http://<host>/status?x=1`. The mount is always `/api/ext/<id>`.
- **The request is the caller's.** Headers as sent (in-process; an extension that runs separately gets them stripped, as its router does). A JSON body DorkOS already parsed is sent again as JSON, so `request.json()` works; any other body is the caller's bytes, up to 1 MB (a larger one is answered `413` before `fetch` runs). `request.signal` aborts when the caller leaves.
- **Order.** In-process, the router answers first; what it passes on goes to the `dataProxy` (for `/proxy/*`, when declared), then to `fetch`. For an extension that runs in its own process, the `dataProxy` is asked first, in DorkOS, and what it passes on goes to the process: its router, then `fetch`. `fetch` answers everything it is given, so a path it does not serve should return its own 404.
- **Errors.** A `fetch` that throws, or returns something that is not a `Response`, gets the same `500` a throwing route does, and DorkOS keeps serving.
- **Who is asking.** The second argument, `caller` (`ExtensionCaller`), carries the person bar's verdict on this request: `caller.person` is `{ ok: true }` or the refusal to answer with, worded with your extension's name, the same verdict `ctx.requirePerson` acts on. A Hono app reads it as `c.env`. It is decided by DorkOS on the real request, in-process and for an extension in its own process alike; the request your handler sees carries no header a caller could forge it with.
- **People only.** `requirePerson()` from `@dorkos/extension-api/server` is Hono middleware that answers anyone but a person with that refusal and never runs the route. A handler written without Hono calls `checkPerson(caller)`, which returns the refusal `Response` or `null`. Both fail closed on a caller they cannot read. Same residuals as `ctx.requirePerson`.
- **Reply headers.** One rule for every fetch reply, in-process or not (`http/reply-headers.ts`): content and caching headers, other `x-` headers (no `x-dorkos-`) and a `location` inside `/api/ext/<id>/` pass; everything else (`set-cookie`, `clear-site-data`, `refresh`, `www-authenticate`, CORS and CSP headers) is dropped, and `content-security-policy: sandbox; default-src 'none'` plus `x-content-type-options: nosniff` are always set, so an HTML page a handler serves never runs script (an OAuth callback page that calls `window.close()` does not work; finish the flow in your extension's own page instead). A `location` on the handler's own origin is moved under the mount first, since that is where its paths live: `c.redirect('/done')` sends the browser to `/api/ext/<id>/done`. A `location` on any other origin is dropped. A router's in-process replies still go straight to the socket, which is one reason it is on its way out (DOR-2856).

How the host serves each shape: `services/extensions/http/` (`express-bridge.ts` runs a router on its own private Express app; `fetch-handler.ts` builds the `Request` and passes the caller). In an extension's own process, a fetch-only extension never reaches Express: `@hono/node-server`'s request listener serves it (`isolation/child/virtual-server.ts`). Both runtimes load the bundle with the same injected `require` (`server-bundle/load-in-process.ts`, `isolation/child/load-bundle.ts`), so `@dorkos/extension-api/server`'s helpers resolve from `~/.dork`, where no `node_modules` is. That `require` offers `express`, `@dorkos/extension-api`, `@dorkos/extension-api/server` and Node's built-ins, and nothing else: no `require.resolve`, `require.cache` or `require.main`, and any other module name is refused. Bundle what you use.

From the client-side `index.ts`, call your server routes through the frame bridge. The frame has no network access of its own (`connect-src 'none'`, and an opaque origin besides), so a bare `fetch` fails; declare `"capabilities": { "http": true }` and use `api.request`, which the host sends to `/api/ext/<your-id>/` only (`extensionRequestPath` in `apps/client/src/layers/features/extensions/frame/host.tsx`):

```typescript
const data = await api.request<Status>('/status');
```

---

## Running separately

By default an extension's `server.ts` runs **inside** the DorkOS server process, with everything that process can do (ADR 0213). An extension can instead ask to run in **its own process**, limited to what its manifest declares (DOR-2686, spec `specs/isolated-extension-backends/`). The person sees those limits on the approval card before they say yes, and a later version that asks for more waits for them again.

```json
{
  "id": "mail-app",
  "name": "Mail",
  "version": "1.0.0",
  "serverCapabilities": {
    "serverEntry": "./server.ts",
    "runtime": "subprocess",
    "allow": {
      "net": ["imap.fastmail.com:993", "smtp.fastmail.com:465", "*.googleapis.com"],
      "run": ["git"],
      "agents": false
    },
    "limits": { "memoryMb": 256 }
  }
}
```

| Key            | What it means                                                                                                                                                                                                                           |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime`      | `"subprocess"` runs `server.ts` in its own Node process. Omitted means `"in-process"`. `"worker"` is refused: a worker thread shares DorkOS's process.                                                                                  |
| `allow.net`    | Hosts it may connect to, each `host[:port]`. `*.example.com` matches names below `example.com`, never `example.com` itself. A local address needs a port. No scheme, path or uppercase (`packages/extension-api/src/net-allowlist.ts`). |
| `allow.run`    | Programs it may start: a bare name found on `PATH` (`git`) or an absolute path. No arguments. A shell or interpreter (`sh`, `node`, `python`) is shown to the person as able to run any program.                                        |
| `allow.agents` | Whether it may message agents (`ctx.agent.*`) and start chats (`ctx.sessions.start`).                                                                                                                                                   |
| `limits`       | `memoryMb`: its JavaScript heap, 64 to 1024 MB, default 256. Buffers and native memory are not counted.                                                                                                                                 |

`allow` and `limits` are refused on an in-process extension, and `externalHosts` is refused on an isolated one (use `allow.net`). An isolated extension needs a `server.ts`; a `dataProxy`-only extension cannot ask for it.

### What is enforced, and by what

Be exact about this when you describe your extension. "Runs separately" is not a sandbox.

| Limit                                                                    | Enforced by                                                                                                                                                                                                   | How strong                                                                                                                                                        |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A crash, out-of-memory or hang stays its own                             | A separate OS process, the heap cap, a watchdog (ping every 5 s, 15 s to answer)                                                                                                                              | Real. DorkOS keeps serving, and restarts it after 1 s, 5 s, then 30 s. The third unexpected stop inside 10 minutes leaves it stopped until a person reloads it.   |
| No reading DorkOS's data, config or keys; writing only to `ctx.filesDir` | Node's permission model (`--permission`, real-path grants) and an environment built from nothing                                                                                                              | Real for ordinary code. Node itself says its permission model is not a defence against malicious code.                                                            |
| No starting processes, threads, native addons or WASI on its own         | Node's permission model                                                                                                                                                                                       | Real for ordinary code; the same Node caveat.                                                                                                                     |
| Programs limited to `allow.run`                                          | DorkOS starts them for it; the extension cannot spawn                                                                                                                                                         | Real on **which** program. A permitted program runs with the person's full access, so `allow.run: ["sh"]` means any program.                                      |
| Hosts limited to `allow.net`                                             | A network guard DorkOS installs **inside** the extension's process, with Node's permission model closing the ways around it                                                                                   | Real against ordinary code and code tricked by its input. It is **not** an OS firewall: a Node or V8 bug would defeat it.                                         |
| No calling DorkOS's API as the person                                    | DorkOS strips cookies, `authorization`, `x-api-key` and every `x-dorkos-*` header before a request reaches it, refuses DorkOS's own port, and allows only a short list of reply headers plus a sandboxing CSP | Real for the server half. Its own **screens** run with the person's access and can make those calls, so an extension with screens is only as limited as they are. |
| Messaging agents needs `allow.agents`                                    | DorkOS refuses the call                                                                                                                                                                                       | Real: DorkOS is the only way to reach an agent.                                                                                                                   |
| Its screens (`index.ts`)                                                 | Nothing new                                                                                                                                                                                                   | **Not isolated.** The client bundle runs in the page with the person's access, exactly as before.                                                                 |

Where it is proven: the isolation suite (`apps/server/src/services/extensions/isolation/__tests__/`) runs real child processes on macOS and on CI's Linux runners, and the packaged macOS desktop smoke forks a fixture isolated extension on the app's own packaged Node binary and checks its self-check and limits hold (`apps/desktop/scripts/smoke-isolation/index.ts`). The router, ctx and restart lifecycle have not been run inside the packaged app: that smoke does not reproduce the app's server process around the child. The same suite runs on CI's Windows runner, but no real Windows install has confirmed it yet, so make no claim about Windows. On a computer where Node does not honour the limits, the extension's self-check fails and it does not run at all (`isolation_unavailable`); there is no fallback to running inside DorkOS.

### How it runs

- **ctx.** DorkOS builds your extension's real `ctx` in its own process and gives yours a stand-in that forwards each call, so every check and limit is the in-process one. Arguments and results must be plain data (structured clone): no functions, class instances or symbols. Listeners and the account advisor work; an advisor's methods are fixed when you call `registerAdvisor`.
- **Routes.** Your router is served from your process as real HTTP: `req.baseUrl`, `req.path`, `req.params` and JSON bodies (`express.json`, 1 MB) match the in-process case, and streamed replies and server-sent events arrive as they are written. Your process never listens on a port. Requests reach you without the person's cookies, tokens or `x-client-id`. Replies keep only content and caching headers (`content-type`, `content-length`, `content-encoding`, `content-disposition`, `cache-control`, `etag`, `last-modified`, `vary`, `retry-after` and a few more), other `x-` headers, and a `location` that stays inside `/api/ext/<id>/`; everything else (`set-cookie`, `clear-site-data`, `refresh`, `www-authenticate`, CORS and CSP headers) is dropped. A request with no bytes either way for 120 seconds gets a 504, or is cut off once the reply has started: send a heartbeat comment on a quiet server-sent-events stream. Writes have real backpressure: when the person reads slowly, `res.write()` returns `false` and `'drain'` waits, so honour it; a process that ignores it is cut off once 4 MB sits unread.
- **`ctx.requirePerson`** works the same: DorkOS decides on the real request and tells your process, and the refusals are word for word the in-process ones.
- **Files.** Write under `ctx.filesDir`, never into `ctx.extensionDir`: a write there changes the approved files, and the extension stops until a person approves again (DOR-3068). Ship read-only files in an `assets/` folder beside `extension.json`; read them from `path.join(ctx.extensionDir, 'assets', …)`. An `assets/` that links outside itself stops the extension from starting.
- **Code.** Bundle every dependency: an `import` of anything but Node's built-ins, `express` and `@dorkos/extension-api` fails. No native addons. `child_process` works only in its async forms (`spawn`, `execFile`, `exec`), and only for `allow.run` programs. `process.send` is not available: your process talks to DorkOS only through `ctx`.
- **Tools.** `ctx.tools.handle` works the same as in-process (see [`ctx.tools`](#ctxtools)): bind every declared tool while `register()` runs, with the same errors for an undeclared, refused or twice-bound tool. DorkOS keeps each tool in its own process: the permission check, the `timeoutSeconds` deadline, the 256 KB result limit and the path redaction of error messages all run in DorkOS before and after your handler. Your handler gets `call.signal` and must stop work when it aborts (the deadline passed, the agent's turn was cancelled, or the extension is stopping); DorkOS does not wait for it, and a result sent after that is thrown away. Return plain data that survives both a structured clone and `JSON.stringify` (no functions, class instances, `Map`s or binary data such as `Uint8Array`, which an isolated extension can't send back). If your process crashes, freezes or is stopped, its tools leave the agents' tool lists first, a call still running fails with "<Name> stopped while this ran.", and a restart offers them again. A handler stuck in a synchronous loop freezes your whole process, so the watchdog stops it.
- **Stopping.** A stop asks your process to run its cleanup, then ends it after 3 seconds.

### When something is refused

| You see                                                                             | Fix                                                                                            |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `ERR_EXTENSION_NET_DENIED`: `<host:port> isn't in this extension's allow.net list.` | Add the host (and port) to `allow.net`. The person is asked again.                             |
| `ERR_ACCESS_DENIED` with a path                                                     | Write under `ctx.filesDir`, or read from `assets/`.                                            |
| `<name> isn't in this extension's allow.run list.`                                  | Add the program to `allow.run`. The person is asked again.                                     |
| `Extensions must bundle their dependencies: <name>`                                 | Bundle the package into `server.ts`'s output instead of requiring it at runtime.               |
| `Isolated extensions can't run programs synchronously; use the async form.`         | Use `spawn`, `execFile` or `exec`.                                                             |
| The card says it can't run with its limits on this computer                         | This computer's Node did not confirm the limits. It stays off; nothing runs in DorkOS instead. |

---

## Secrets

Extensions that contact external APIs need credentials. DorkOS provides an encrypted per-extension secret store with automatic settings UI generation.

### Declaring Secrets

Add a `serverCapabilities` block to `extension.json`:

```json
{
  "id": "my-extension",
  "name": "My Extension",
  "version": "1.0.0",
  "serverCapabilities": {
    "serverEntry": "./server.ts",
    "secrets": [
      {
        "key": "api_key",
        "label": "API Key",
        "description": "Get your key at https://example.com/settings",
        "placeholder": "sk_live_xxxxxxxxxxxx",
        "required": true,
        "group": "Authentication"
      }
    ]
  }
}
```

| Secret field  | Required | Description                                                                     |
| ------------- | -------- | ------------------------------------------------------------------------------- |
| `key`         | Yes      | Lowercase alphanumeric with underscores. Must match `^[a-z][a-z0-9_]*$`.        |
| `label`       | Yes      | Human-readable name for the settings UI.                                        |
| `description` | No       | Help text shown below the input field.                                          |
| `placeholder` | No       | Custom placeholder hint for the password input (e.g., `lin_api_xxxx`).          |
| `required`    | No       | Whether the extension cannot function without this secret. Defaults to `false`. |
| `group`       | No       | Group name for collapsible section organization in the settings UI.             |

### Security Properties

- **Encrypted at rest**: AES-256-GCM with a per-host derived key (scrypt). Stored at `{dorkHome}/extension-secrets/{id}.json`.
- **Per-extension isolation**: Each extension has its own encrypted file. Extensions cannot read other extensions' secrets.
- **Write-only settings UI**: The settings panel shows a masked placeholder when a secret is set. Secret values are never sent to the browser.
- **Server-only access**: Secrets are only accessible via `ctx.secrets` in `server.ts`. Client-side `index.ts` cannot read secrets.

### Settings UI Auto-Generation

When an extension declares secrets in `serverCapabilities.secrets`, DorkOS automatically generates a settings tab. Each secret gets:

- A label and optional description from the manifest
- A password input field (never displays the stored value)
- A masked indicator when a secret is set
- A clear button to remove the secret

You can also build a custom settings tab using `api.registerSettingsTab` in `index.ts` and manage secrets via the REST API:

```typescript
// List secrets (returns isSet status, never values)
GET /api/extensions/{id}/secrets

// Set a secret
PUT /api/extensions/{id}/secrets/{key}
Body: { "value": "sk-..." }

// Delete a secret
DELETE /api/extensions/{id}/secrets/{key}
```

---

## Settings Declaration

Declare non-secret configuration fields in `serverCapabilities.settings`. The host auto-generates a settings form — no UI code required.

> **Secrets vs Settings**: Use `secrets` for credentials, API keys, and tokens — these are encrypted at rest and never sent to the browser. Use `settings` for everything else: refresh intervals, display toggles, filter selections, label prefixes. Settings are stored as plaintext JSON.

### Setting Types

| Type      | Input Component | Save Behavior          | Extra Properties            |
| --------- | --------------- | ---------------------- | --------------------------- |
| `text`    | Text input      | Explicit save button   | `placeholder`               |
| `number`  | Number input    | Explicit save button   | `placeholder`, `min`, `max` |
| `boolean` | Toggle switch   | Immediate on toggle    | —                           |
| `select`  | Dropdown        | Immediate on selection | `options` (required)        |

### Setting Fields

| Field         | Type                  | Required   | Description                                   |
| ------------- | --------------------- | ---------- | --------------------------------------------- |
| `type`        | string                | Yes        | One of: `text`, `number`, `boolean`, `select` |
| `key`         | string                | Yes        | Setting key (lowercase snake_case)            |
| `label`       | string                | Yes        | Human-readable label for the settings UI      |
| `description` | string                | No         | Help text shown below the input               |
| `placeholder` | string                | No         | Placeholder text for text/number inputs       |
| `default`     | string/number/boolean | No         | Default value used when no override is stored |
| `required`    | boolean               | No         | Whether the extension requires this setting   |
| `group`       | string                | No         | Group name for collapsible section            |
| `options`     | `{label, value}[]`    | For select | Options for select-type fields                |
| `min`         | number                | No         | Minimum value (number fields only)            |
| `max`         | number                | No         | Maximum value (number fields only)            |

### Grouping

When secrets and settings share the same `group` value, they render together in a collapsible section. Ungrouped items appear at the top. Within each group, secrets render before settings.

### Complete Example Manifest

A manifest declaring both secrets (with placeholder and group) and settings:

```json
{
  "id": "github-sync",
  "name": "GitHub Sync",
  "version": "1.0.0",
  "serverCapabilities": {
    "serverEntry": "./server.ts",
    "secrets": [
      {
        "key": "github_token",
        "label": "GitHub Token",
        "description": "Personal access token with repo scope",
        "placeholder": "ghp_xxxxxxxxxxxx",
        "group": "GitHub",
        "required": true
      },
      {
        "key": "linear_api_key",
        "label": "Linear API Key",
        "placeholder": "lin_api_xxxx",
        "group": "Linear"
      }
    ],
    "settings": [
      {
        "type": "number",
        "key": "refresh_interval",
        "label": "Refresh Interval",
        "description": "How often to poll for updates (seconds)",
        "default": 60,
        "min": 10,
        "max": 3600
      },
      {
        "type": "boolean",
        "key": "show_archived",
        "label": "Show Archived Issues",
        "default": false,
        "group": "GitHub"
      },
      {
        "type": "select",
        "key": "sort_order",
        "label": "Sort Order",
        "options": [
          { "label": "Newest first", "value": "desc" },
          { "label": "Oldest first", "value": "asc" }
        ],
        "default": "desc"
      },
      {
        "type": "text",
        "key": "label_prefix",
        "label": "Label Prefix",
        "description": "Prefix added to synced issue labels",
        "placeholder": "sync:",
        "group": "GitHub"
      }
    ]
  },
  "contributions": {
    "dashboard.sections": true
  }
}
```

### Accessing Settings in `server.ts`

Read and write settings values via `ctx.settings`:

```typescript
const register: ServerExtensionRegister = (router, ctx) => {
  router.get('/config', async (_req, res) => {
    const interval = await ctx.settings.get<number>('refresh_interval');
    const all = await ctx.settings.getAll();
    res.json({ interval: interval ?? 60, all });
  });

  ctx.schedule(60, async () => {
    const showArchived = await ctx.settings.get<boolean>('show_archived');
    // Fetch data with the user's configured preferences...
  });
};

export default register;
```

---

## Declarative Proxy

For extensions that only need to forward requests to an external API with authentication, the **declarative proxy** avoids writing any server code. Add a `dataProxy` field to `extension.json`:

```json
{
  "id": "github-proxy",
  "name": "GitHub API Proxy",
  "version": "1.0.0",
  "serverCapabilities": {
    "secrets": [
      {
        "key": "github_token",
        "label": "GitHub Token",
        "required": true
      }
    ]
  },
  "dataProxy": {
    "baseUrl": "https://api.github.com",
    "authHeader": "Authorization",
    "authType": "Bearer",
    "authSecret": "github_token"
  }
}
```

### Configuration

| Field         | Required | Default         | Description                                                                        |
| ------------- | -------- | --------------- | ---------------------------------------------------------------------------------- |
| `baseUrl`     | Yes      | —               | Upstream API base URL. A query or fragment on it is ignored (warned once at load). |
| `authHeader`  | No       | `Authorization` | HTTP header name for the credential.                                               |
| `authType`    | No       | `Bearer`        | How the secret is formatted: `Bearer`, `Basic`, `Token`, or `Custom`.              |
| `authSecret`  | Yes      | —               | Key name in the extension's secret store.                                          |
| `pathRewrite` | No       | —               | Object mapping regex patterns to replacements.                                     |

**Auth type formatting:**

| `authType` | Header value           |
| ---------- | ---------------------- |
| `Bearer`   | `Bearer {secret}`      |
| `Basic`    | `Basic {secret}`       |
| `Token`    | `Token {secret}`       |
| `Custom`   | `{secret}` (raw value) |

### How It Works

Proxy routes are auto-mounted at `/api/ext/{id}/proxy/*`. The proxy:

1. Throttles the route to 120 requests per minute per IP — every call spends the operator's upstream credential
2. Confines the caller's sub-path to `baseUrl`: the joined URL is parsed, and anything that leaves the base origin or climbs above the base path (`..`, `..%2f`, `%2e%2e`) is refused with `400`
3. Strips hop-by-hop headers, every header that authenticates the CALLER to DorkOS (`cookie`, `authorization`, `x-dorkos-agent`) — the upstream is a third party and never sees them — and `content-length`, which describes the caller's bytes while the proxy re-serializes the body
4. Retrieves the auth secret from the encrypted store
5. Injects the formatted auth header
6. Forwards the request to `{baseUrl}/{remaining-path}`
7. Applies `pathRewrite` rules if configured (author-controlled, so they run after the caller's path is checked) and then re-runs the confinement check: the first check sees the normalized URL and the rewrite edits the raw string, so a caller path that cancels itself out (`legacy/../admin`) can be un-cancelled by an ordinary prefix-stripping rule. A rewrite whose result leaves `baseUrl` is refused with the same `400`
8. Returns the upstream response with its status code and content type

Redirects are **not followed**. A 3xx comes back to the caller with its `Location` header intact, so the injected credential can never be replayed to whatever an upstream (or an open redirect on it) points at.

From the client:

```typescript
// This becomes GET https://api.github.com/user/repos
const repos = await api.request('/proxy/user/repos');
```

### Error Responses

Each is a problem document (`application/problem+json`): read `code` and show `detail`.

| Status | Condition                                                             |
| ------ | --------------------------------------------------------------------- |
| `400`  | The requested path leaves `baseUrl` (`code: outside_boundary`).       |
| `429`  | More than 120 requests per minute from one IP (`code: rate_limited`). |
| `503`  | Required secret is not configured (`code: temporarily_unavailable`).  |
| `502`  | Upstream network failure (`code: upstream_unavailable`).              |

### When to Use Proxy vs Data Provider

Use **declarative proxy** when:

- You need simple API passthrough with auth injection
- No server-side data transformation is needed
- No caching, polling, or background tasks are needed

Use **data provider** (`server.ts`) when:

- You need to transform, aggregate, or cache API responses
- You need background polling with `ctx.schedule()`
- You need to emit SSE events to connected clients
- You need custom business logic beyond request forwarding

Both can coexist in the same extension — use the proxy for simple endpoints and `server.ts` routes for complex ones.

---

## Background Tasks

Background tasks use `ctx.schedule()` to poll external APIs, detect changes, and notify clients. The canonical pattern is **poll, compare, store, emit**:

```typescript
const register: ServerExtensionRegister = (router, ctx) => {
  ctx.schedule(60, async () => {
    // 1. Poll — fetch fresh data from the external API
    const apiKey = await ctx.secrets.get('api_key');
    if (!apiKey) return; // Skip if not configured
    const fresh = await fetchExternalData(apiKey);

    // 2. Compare — check if anything changed
    const prev = await ctx.storage.loadData<{ hash?: string }>();
    const hash = JSON.stringify(fresh);
    if (hash === prev?.hash) return; // No change

    // 3. Store — persist the new data
    await ctx.storage.saveData({ data: fresh, hash, updatedAt: Date.now() });

    // 4. Emit — notify connected clients
    ctx.emit('data-updated', fresh);
  });
};

export default register;
```

### Lifecycle

- **Startup**: Scheduled tasks begin running when the extension's server side is initialized (triggered by `POST /api/extensions/{id}/init-server` during client-side activation).
- **Error isolation**: If `fn` throws, the error is logged and the schedule continues. One bad tick does not stop future ticks.
- **Cleanup**: All scheduled intervals are cleared automatically when the extension is disabled, reloaded, or the server shuts down. You can also cancel manually via the returned function.
- **No overlap protection**: If a tick takes longer than the interval, the next tick fires independently. Use a flag or mutex if your task is expensive.

---

## Reference Extension: Linear Loop

The `apps/server/src/core-extensions/linear-issues/` directory contains a production-quality extension demonstrating the extension API surface: server-side data providers, manifest-driven settings, a dashboard section, and command palette integration. It shows Loop-categorized Linear issues on the DorkOS dashboard. Linear Loop is a default-off [core extension](#core-extensions) — it incubates here until `@dorkos/extension-api` is published and it migrates to the marketplace.

### Files

```
apps/server/src/core-extensions/linear-issues/
├── extension.json   # Manifest with secrets, settings (grouped), and slot contributions
├── server.ts        # Data provider: Loop-aware queries, categorization, dynamic polling
└── index.ts         # Client: dashboard section, command palette item
```

### What It Demonstrates

**Manifest** (`extension.json`):

- `serverCapabilities.secrets` with `group` and `placeholder` fields — the host auto-generates a grouped settings tab
- `serverCapabilities.settings` declaring typed settings (text, number, boolean, select) across two groups (Connection, Display)
- `contributions` for `dashboard.sections`
- A setting for toggling dashboard visibility (`show_dashboard`)

**Server** (`server.ts`):

- Loop-aware GraphQL query fetching active + recently completed issues with label data
- Server-side categorization by Loop stage (triage, ready, in-progress, monitoring, needs-input, completed)
- Loop health summary (counts per category) with change detection
- Dynamic poll interval from `ctx.settings.get('refresh_interval')`
- Team key from `ctx.settings.get('team_key')` for multi-team support
- Legacy endpoints (`/issues`, `/cached`) preserved alongside new `/loop` endpoint
- SSE emission via `ctx.emit('loop.updated', data)` on change detection

**Client** (`index.ts`):

- Dashboard section with Loop health badges and categorized issue sections
- Three view modes: Loop Status (default), By Project, All Active
- Command palette item ("Quick Idea to Linear")
- Settings-driven visibility: the `show_dashboard` toggle
- A `useLoopData` hook feeding the dashboard section

To use it: enable "Linear Loop" under **Core extensions** in Settings > Extensions, then configure your Linear API key and team key in the extension's settings tab.

---

## Agent-Built Extensions

DorkOS agents (Claude Code, Cursor, Windsurf) can create and manage extensions autonomously via MCP tools. The agent writes files to disk, compiles, tests, and reloads — the user sees the result in the DorkOS client immediately. No manual file creation or settings toggling required.

### MCP Tools Reference

Six MCP tools provide the complete extension lifecycle:

| Tool                   | Parameters                                    | Description                                                        |
| ---------------------- | --------------------------------------------- | ------------------------------------------------------------------ |
| `get_extension_api`    | None                                          | Full ExtensionAPI type definitions and usage examples as markdown  |
| `list_extensions`      | None                                          | List all extensions with status, scope, and errors                 |
| `create_extension`     | `name`, `description?`, `template?`, `scope?` | Scaffold, compile, and enable a new extension in one step          |
| `reload_extensions`    | `id?`                                         | Recompile all extensions, or a single extension by ID (hot reload) |
| `get_extension_errors` | None                                          | Get only extensions in an error state with diagnostic details      |
| `test_extension`       | `id`                                          | Headless smoke test: compile + activate against mock API           |

Compiling is always allowed. **Running** an extension's code in the server process is not, until a person has allowed those exact files — see [Step 4](#step-4-the-one-time-approval-dor-516).

### Agent Workflow

The recommended iteration loop:

```
1. get_extension_api         # Understand the API surface
2. create_extension          # Scaffold in your own folder: .dork/extensions/<id>
3. Edit index.ts             # Write the extension logic
4. Ask the person to allow it   # after a batch of edits, in the Activity inbox or Settings > Extensions
5. test_extension            # Verify compilation and activation (headless)
6. reload_extensions --id    # Hot-reload into the running client
7. Iterate from step 3       # Fix errors, add features
```

The `create_extension` tool handles scaffolding, compilation, and enabling in a single call. After that, the edit-test-reload cycle is the core loop. Use `test_extension` for fast headless validation before triggering a visual reload.

### Step 4: the one-time approval (DOR-516)

An extension runs in two places, and the approval covers both:

- **In the server process.** `test_extension` and the server half of `reload_extensions --id` execute the extension's code with the server's own privileges, outside the tier gate.
- **In the app page.** `GET /api/extensions/:id/bundle` serves the client bundle the browser `import()`s and `activate()`s. That is same-origin JavaScript carrying the person's session, so it is not a lesser place to run — it can call the API as the operator, including the route that approves the server half.

So each extension's files are allowed before any of its code runs anywhere. Since DOR-3068 an edit to allowed files waits for the person again (one exception below), so finish a batch of edits and ask once rather than after every change.

**An extension your agent creates is allowed as it is created (ADR 261006-225605, item 5).** On a Trusted install, `create_extension` in a session approves the folder it has just scaffolded, through the same fields a person's yes writes (`approvedToRun`, `approvedSources`, `approvedPermissions`), before the first scan sees it, so it never shows up as waiting. The reply carries `autoApproved` (the permission set it covers), and Activity records `extension.auto_approved` with the agent, the folder and that set. Nothing else is skipped: the approval names this folder, its files as scaffolded, and today's declared permissions, so a marketplace or hand-copied copy of the same id, or a later manifest that asks for more, waits for a person. It is not given on Careful, for an id the person said "Not now" to, when the scaffolder refuses a name already in use, or over the external `/mcp` server, whose caller DorkOS cannot tell from an outsider. Everything below describes an extension that waits.

What this looks like in practice:

- The **first** `test_extension` or server-entry load for an extension that waits is refused, with a message naming the extension and telling you to ask the person to allow it in **Settings > Extensions**. Retrying without that is refused identically.
- Its client bundle is not served either, so the extension contributes nothing to the app until the person answers. `GET /api/extensions/:id/bundle` returns 404, the same as an extension that has not compiled.
- The person turns it on, once: **Turn it on** on the extension's card in Settings > Extensions, or 👍 on its row in the Activity inbox (below). Both halves start immediately; no restart, no page reload.
- Later calls on the **same files** go through: testing, reloading, turning it off and on. Approval is recorded per extension id **and copy** — the directory, plus the plugin that carries it when it came inside one (`extensions.approvedSources`, DOR-2383) — **and its files** (`approvedSources[id].digest`, DOR-3068: the whole plugin folder for a plugin-carried copy, the extension's own folder otherwise). It is never spent by use. Discovery digests every copy, and every load (server start, `reload_extensions`, `test_extension`, starting the server half, serving the bundle) re-reads the live files: a mismatch stops the server half, withholds the bundle, and raises one "changed since you approved" row naming the changed files. Approved files run from a verified snapshot (`extension-snapshots.ts`), so an edit cannot land between the check and the run. `PUT /api/extensions/:id/run-approval` takes `expectedDigest` (the row's `digest`) and refuses with `412 precondition_failed` when the files changed after the row was drawn.
- **One exception keeps server edits unprompted** (`extension-path-trust.ts`): an extension one of our agents created with `create_extension` keeps path trust while it runs separately (`"runtime": "subprocess"`), declares exactly the grants it had at the yes (`allow`, secrets, data proxy, server entry, runtime, and each agent tool's tier), and its real path stays inside the creating agent's own `.dork/extensions/` folder (scope `local`). A change to any of those pins it or waits for the person. An approval a person gave by hand, a plugin and a marketplace copy never have it. A dev link keeps its own approval by path (DOR-2696), unchanged, and its screen code is not pinned either: a known gap. Approvals given before DOR-3068 were pinned once, to the files found on the first scan after the upgrade (`pinnedOnFirstUse`); one whose copy that scan did not find no longer runs and waits for a person.
  - **Where an agent's mini app lives.** `create_extension` called from an agent's own chat always scaffolds into that agent's folder, `<agentHome>/.dork/extensions/<id>`, whatever `scope` says (the reply's `scope` is `local`); a person's create, and one over the external `/mcp` server, keep the old `scope` default. Discovery scans every registered agent's folder (`projects/extension-scan-roots.ts`), so the app shows the mini app in the right panel, the dashboard and Settings whichever agent or folder is active, and an id DorkOS already knows anywhere is refused for an agent's create.
  - **The author is recorded, never inferred.** The approval stores the creating agent's folder as a real path (`authorHome`) at create time; trust needs the copy's real path inside that recorded folder. A copy moved into another agent's folder, linked out of it, or promoted or copied to the global folder (scope `global`) is pinned by content. A create from a turn that read a stranger's words (`marksOf`) or ran under a ceiling records no author, so every edit waits. `approvedSources` is `operator-only`, so no agent can write an author in.
  - **An edit runs only when it traces to its author** (`pin/path-trust-writers.ts`, DOR-4528). A Claude Code launch's file-tool hooks note every write into a `.dork/extensions/` folder: before it runs, the file's content, the content the tool was asked to leave, the turn's agent and whether the turn was held (a mark that holds, or a ceiling); after it succeeds, the file's content again, which must be exactly what was asked. At Full, a changed copy runs only if every changed file chains, by content, from the files last trusted (first seen, last run after such an edit, or the exact files a person approved; kept in `extension-data/path-trust-seen.json`, which no agent may write, and replaced whole; a record found unreadable holds every copy it no longer names) to the new files through the author's own unheld writes, no file was removed, and no marked turn of the author ran since (`live-outsider-turns.ts` counts every runtime's). Both sides are read from verified snapshots, and the files about to run are judged again right before they build (`refreshPathTrustRun`). Anything else, such as a write from the shell, from Codex or OpenCode, or from outside DorkOS, pins the copy to the trusted files until a person approves; a later clean edit does not lift that pin.
  - **The screen half is always pinned.** Path trust covers the server half only. The approval also stores `clientDigest`, the sha256 of the exact client bundle bytes the app loads (the compiled `GET /api/extensions/:id/bundle` response). A bundle that differs is not served and not run by `test_extension` (which evaluates it in the server process), the public record reports `bundleReady: false`, and the inbox raises a row saying the screen code changed while the server half keeps running. A DorkOS upgrade that changes the compiler's output reads as a changed bundle too, and asks once.
  - **Other Claude Code agents' file tools cannot edit it.** Every Claude Code launch, a teammate's too, carries `Edit`/`Write`/`MultiEdit`/`NotebookEdit` deny rules on every OTHER registered agent's `.dork/extensions/**` (`folder-settings/agent-extensions-deny.ts`). A launch whose turn is marked (a stranger's words) or held to a ceiling is denied its OWN folder's extensions too. Bash is not covered, as for every file rule, and Codex and OpenCode launches carry no such rules yet (DOR-3318). Every launch is also denied writes to `extension-snapshots/`, `cache/extensions/`, `marketplace/`, `marketplaces.json*` and `config.json*` in the data folder (`directory-grants.ts`), and snapshots and cached bundles are checked by content before use.
- A marketplace **uninstall clears it**, and any "Not now" for the removed copy, so a reinstall re-asks. An **update from the same plugin keeps the approval naming that copy**, but its new files wait for a person like any edit (DOR-3068), on a row that names both versions ("Update Flow from 1.2.0 to 1.3.0?", read from the approved snapshot's manifest, `updatedFrom` on the pending approval); an extension the new version drops loses it and asks again if it returns (DOR-2383). What an approval must not survive is different code from somewhere else arriving under a familiar name. Removing a package leaves alone an approval recorded for a copy of the same id outside that package.

**The Activity inbox asks too (DOR-2517).** Every installed extension that is waiting — `origin: 'user'`, not approved for its current copy, not turned off, invalid or incompatible — raises one row in the inbox bell's "Needs You": "Turn on <Name>?", a second line built from the manifest, the source line, and ⓘ 👎 👍. `GET /api/extensions/pending-approvals` lists them; the kind is `extension.approval`, tier `notable`, so it badges the bell and **never pushes to a phone**. The second line has three parts. The first and last are DorkOS's own words: how the copy got here, read from the installer's own records ("You installed the flow plugin from dork-labs/marketplace." only when the installer recorded it; otherwise "<Name> was added to <project>." — neutral on purpose, since that covers both `create_extension` and a folder the person copied in by hand, and DorkOS cannot tell them apart), and "It runs as you." The middle comes from the manifest, which the extension's author writes, so it is the part that is cut: the whole line stays within 300 characters, names are capped at 60, and "It runs as you." always survives. Example: "You installed the flow plugin from dork-labs/marketplace. This adds a Flow tab that shows what your agents are working on. It runs as you." The middle names every place the extension declares in `contributions` (`right-panel` is "a <Name> tab", `settings.tabs` is "a <Name> settings page", every other place DorkOS's own words from `CONTRIBUTION_WORDS`, such as "⌘K commands") followed by the optional manifest field `purpose` (at most 120 characters, written to finish the sentence "This adds a Flow tab that …"), and falls back to `description` when `contributions` says nothing. Declare both if you want the row to say what your extension is for.

Both answers name the exact copy the row showed (path, plugin and version; the Settings card, which is never told a path, sends the version and plugin it shows): `PUT /api/extensions/:id/run-approval` takes that as an optional body and refuses `412 precondition_failed` when the copy on disk is no longer it, so a click on an old row can never turn on a copy that took its place. **Stop it** on the Settings card counts as the same answer given later: it records a "Not now" for that copy, so the ask does not come straight back to the bell.

👎 **Not now** (`POST /api/extensions/:id/dismiss-approval`, same person bar as approving) is never destructive: it uninstalls, disables and revokes nothing, and Settings > Extensions can still turn the extension on. It records the copy and version the person declined in `extensions.dismissedApprovals`, so the inbox stops asking until the extension's path, plugin or version changes — an update asks again. Approving clears it. There is no MCP tool for it either.

**Trusted sources (spec `flow-multiproject` §9.3).** When a person turns on a copy with a trusted origin whose source they do not trust yet, the approve response carries `trustOffer: { source }`, and the bell shows one green line under the answered row: "Next time, trust everything from dork-labs/marketplace? Yes". It shows once, on that device only: it goes when answered, dismissed, when the bell closes, or after 15 minutes, and is never stored or pushed. **Yes** calls `POST /api/extensions/trusted-sources` `{ source }`, which adds it to `extensions.trustedSources`; from then on any copy whose trusted origin names that source may run with no `extension.approval` row. Trusting a new code source is one of the asks only a person answers: both that route and `DELETE /api/extensions/trusted-sources` (Settings > Extensions > Trusted sources, "Stop trusting") run the same person bar as approving, `trustedSources` is `operator-only`, and no `ExtensionAPI` member or MCP tool reaches them. The residual is invariant 9's: with login off, a local caller that sends no agent header passes, and an approved extension's own browser code shares the page. A source is accepted only if some installed copy provably comes from it. Stopping keeps every extension from the source that is turned on running as it is: each one that ran only because of the source is given its own approval, pinned to that exact copy (its folder and plugin, never the origin) and, for a project copy, to its files' digest (`approvedSources[id].digest`), so it keeps running from its verified snapshot and any later change in the project asks again. A turned-off extension, a newer copy and a new extension from the source all wait for a person's yes again.

Everything that is not execution still works while you wait, which is what makes the wait cheap: you can create and edit files, and compiling reports real errors. Only running is held back.

There is deliberately **no MCP tool to approve an extension**. The record lives in `~/.dork/config.json` at `extensions.approvedToRun`, classified `operator-only`, so the agent surface is refused it everywhere: an agent that could write it could approve any code, from anywhere. The one approval DorkOS writes on an agent's behalf is the one above, for the folder `create_extension` just made. Core extensions (`origin: 'core'`) ship inside DorkOS and are exempt by origin, so they never need this — and `origin` is derived from the record's path under `{dorkHome}/extensions`, so a `{cwd}/.dork/extensions/<core-id>` directory does not inherit the exemption; it is ignored outright, as is a project directory (or a plugin installed into the project) reusing the id of an extension the person approved for another copy. Full reasoning: `apps/server/src/services/extensions/extension-load-policy.ts`.

`reload_extensions --id` also refuses an extension the user has turned **off**, rather than quietly turning it back on. Turn it on in Settings first.

### Template Types

The `create_extension` tool accepts a `template` parameter:

**`dashboard-card`** (default) — Registers a React component in the `dashboard.sections` slot. Produces a styled card with heading and description. Good starting point for data display extensions.

**`right-panel-tab`** — Adds a tab to the shell's right panel (the contextual inspector) via the `right-panel` slot. The starter template ships a labelled tab with an inline-SVG tab icon and a placeholder body. Use for at-a-glance context beside the chat. See [Right-panel tabs](#right-panel-tabs).

**`command`** — Registers a command palette item (`Cmd+K`). The starter template fires a toast notification on execution. Use for action-oriented extensions that do not need a persistent UI.

**`settings-panel`** — Registers a tab in the settings dialog. The starter template includes a settings panel skeleton with `loadData`/`saveData` hooks for persistence. Use for extensions that need user configuration.

**`data-provider`** — Full-stack extension with both `index.ts` (dashboard card + settings tab) and `server.ts` (Express routes + background polling). The manifest includes `serverCapabilities` with a sample secret declaration. Use for extensions that fetch from external APIs. See [Server-Side Data Providers](#server-side-data-providers) for details.

All templates include an inline API Quick Reference comment at the top of their entry files listing the most common methods and all available slot names. Templates compile and activate out of the box — the agent can modify from a known-working baseline.

### Scope: Global vs Local

The `scope` parameter controls where the extension is installed:

- **`global`** (`~/.dork/extensions/{id}/`) — Available in all projects. Use for general-purpose utilities.
- **`local`** (`.dork/extensions/{id}/` in the active CWD) — Scoped to the current project. Use for project-specific dashboards or tools.

When the same extension ID exists in both scopes, local overrides global. When the user switches projects (CWD change), local extensions are re-scanned and the client reloads automatically.

Default scope for `create_extension` is `global`.

### Error Handling

Agents can diagnose and fix errors autonomously using structured error feedback:

**Compilation errors** — Returned by `test_extension` and `reload_extensions` with file, line, and column information:

```json
{
  "status": "error",
  "phase": "compilation",
  "errors": [
    { "text": "Expected ';'", "location": { "file": "index.ts", "line": 12, "column": 5 } }
  ]
}
```

**Activation errors** — Returned by `test_extension` when the extension compiles but throws during `activate()`:

```json
{
  "status": "error",
  "phase": "activation",
  "error": "Cannot read property 'registerComponent' of undefined",
  "stack": "TypeError: ..."
}
```

**Diagnostic workflow:**

1. Call `get_extension_errors` to see all extensions with problems
2. Read the structured error (phase, message, location)
3. Edit the source file to fix the issue
4. Call `test_extension` to verify the fix (headless, sub-300ms)
5. Call `reload_extensions --id` to push the fix to the client

### What Agents Should Not Do

- **Do not `import React from 'react'`.** React is on the global scope. Bare imports produce unresolvable module specifiers at runtime. Use `import type` for type-only imports (erased at compile time).
- **Do not create `node_modules` or install npm packages.** Extensions cannot have external dependencies beyond `react`, `react-dom`, and `@dorkos/extension-api` (provided by the host).
- **Do not modify `extension.json` after creation** unless changing metadata. The `id` field must remain stable.
- **Do not write to extension directories owned by other extensions.** Each extension has an isolated directory.
- **Do not create extensions that import from `@dorkos/shared` or server internals.** Only `@dorkos/extension-api` is available at runtime.
