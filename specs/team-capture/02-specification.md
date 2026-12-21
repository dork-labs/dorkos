---
slug: team-capture
id: 261219-234557
created: 2026-12-19
status: specified
linearIssue: DOR-3029
adr: 261219-234651
---

# Team capture: specification

**Status:** draft for review. No build starts until @security-auditor and @designer approve this
spec. Security reviews §2–§4 and §7–§8; the Designer reviews §5 and the Settings row in §3.1.

## 0. Summary

Team capture is tier 3 of the data policy: session replay, autocapture and account-tied analytics,
for the DorkOS team's own copies of DorkOS only. It is off on every install. Only a person at the
computer can turn it on, it needs a key for the team's own PostHog project that no release
carries, it shows a "Team capture on" badge on every screen while on, and it turns itself off
after 14 days unless that person renews it. Replay keeps layout and clicks. It never keeps what
anyone wrote: all text, inputs and attributes are masked unless a piece of app chrome is marked
safe, and messages, the canvas, the browser tab, files and the terminal are blocked outright.

Tiers 1 and 2 do not change.

## 1. Who it is for, and what happens for them

**For:** Dorian and the agents' own DorkOS installs, while the team studies how the app is used.
Not for users. The public telemetry page says the mode exists and is off unless a person turns it
on (§8).

**What the person sees:**

1. Settings › Privacy & data has a row, **Team capture**, at the bottom, under the other opt-ins.
   Its sub-line: "Records layout and clicks for the DorkOS team. Never words." The switch is off.
2. Turning it on opens a sheet: what is recorded (layout and clicks, never words), where it goes
   (the team's own PostHog project), for how long (14 days, then off), and one field: a password
   input labelled "Team project key". When the server already has `DORKOS_TEAM_CAPTURE_KEY`, the
   field is hidden and the sheet says "Key set on this server".
3. They press **Turn on for 14 days**. DorkOS asks them to confirm it is them (the front-door
   confirm sheet, same as account linking), then shows the approval card for the destructive
   action.
4. Capture starts. A **Team capture on** badge appears in the header, the PIP and the phone
   header (§5). The row now reads "On until Jan 2." with a **Renew** button. The switch turns it
   off; there is no separate "Turn off" link.
5. On day 14 it turns off by itself. The badge goes, the row reads "Off. Ended Jan 2 after 14
   days." Renewing is the same door and resets the 14 days.

**How an install becomes a team install** (all four must hold, checked on the server at every
start, every forward and every page load):

- a team capture key is present: in the credential store (pasted in the sheet) or in
  `DORKOS_TEAM_CAPTURE_KEY`;
- the switch is on, with a valid seal (§2.1);
- the timer has not run out;
- no kill switch is set (`DO_NOT_TRACK=1`, `DORKOS_TELEMETRY_DISABLED=1`, or the new
  `DORKOS_TEAM_CAPTURE=off`).

**Why nobody turns it on by accident:** no build ships a key; the row's switch cannot be flipped
without pasting one; the person passes two confirmations; and it expires. An outsider who pastes
their own PostHog key records their own install into their own project, with the badge on.
That is their choice and does not reach us.

## 2. Security criterion 1: only a person can turn it on

### 2.1 Mechanism

**One door, the existing pattern.** Two capabilities in a new folder
`apps/server/src/services/telemetry/team-capture/`, built on `telemetryDoor()` and
`requireTelemetryFrontDoor()` from `sink/telemetry-doors.ts`. No second door pattern.

| Capability                   | Tier          | Route                             | Surfaces    |
| ---------------------------- | ------------- | --------------------------------- | ----------- |
| `telemetry.team_capture`     | `observe`     | `GET /api/telemetry-team-capture` | `http` only |
| `telemetry.set_team_capture` | `destructive` | `PUT /api/telemetry-team-capture` | `http` only |

- Both: `area: null`, `areaNote: PERSON_ONLY_NOTE`, `audience: 'person'`, `callerBar: 'person'`,
  `noStore: true`. No `mcp` surface, so no MCP tool and no `approvalToken` argument is projected.
- The set door's input: `{ action: 'on' | 'renew' | 'off', key?: string }`. `off` is always
  allowed for the person and skips the approval card (turning privacy _up_ must be easy). `on`
  and `renew` take both holds:
  - **`confirmFirst`** with `bar: 'front-door'`, kind `telemetry-team-capture.change`, and a sealed
    `heldState`, so a confirm only runs against the state it was shown (as account-link does);
  - **`destructive` tier**, so `enforceCapabilityTier` in `registry.invoke` demands a person's
    approval bound to this capability and this exact input. The card names the 14 days.
- **The seal.** The on-state in config is `{ on, enabledAt, expiresAt, seal }`. `seal` is an HMAC
  over `on|enabledAt|expiresAt` with a secret the door mints into the credential store
  (`telemetry-team-capture:seal`). Every reader checks it. A config file edited by hand, a
  restored backup from another machine, or any write that did not come through the door has no
  valid seal, and reads as **off**.
- **Config doors refuse it.** `refuseTelemetryConfigPaths()` gains `teamCapture`: any write
  through PATCH /api/config, `config_patch` or `dorkos config set` is refused with
  `USE_TEAM_CAPTURE_SETTING`, including writes of `false` (off has its own door, and a bare
  `false` would leave the seal secret behind). `CONFIG_WRITE_POLICY` already marks every
  `telemetry.*` leaf `operator-only`; the drift test forces the new leaves in.
- **Migrations cannot turn it on.** The one migration for this field (§6) only writes the
  default off-state. `TELEMETRY_CARRYOVERS` and `resetConfigSection()` keep an off-state and
  never carry an on-state (a wipe or `dorkos config reset telemetry` turns it off and deletes
  the seal secret).
- **Extensions** are refused by the person caller bar, as for every telemetry door.
- **CLI:** no `dorkos` verb. `dorkos call telemetry.set_team_capture` reaches the HTTP surface
  without a person caller and is refused.
- **Audit:** every change writes an audit row, `visibility: 'admins'`, with old and new state,
  never the key.
- **Registration lists** the new door joins (same as #5896): `CONFIRM_FIRST_CAPABILITY_IDS`,
  `step-up.ts`, `front-door-openapi.ts`, `dorkos-tool-reads.ts`, and the census fixtures
  (`capability-pin-census.json`, `caller-bar-capabilities.ts`, `mounted-capability-ids.ts`,
  `front-door-write-flow.ts`, `network-level-census.test.ts`, `agent-writes-census.fixtures.ts`,
  `registry.extension-calls.test.ts`, `gate-bypass-scan.test.ts`, `route-census.baseline.json`,
  `operation-ids.snapshot.json`).

### 2.2 Tests that prove it

In `services/telemetry/team-capture/__tests__/team-capture-capability.test.ts`, a "who may" block
modelled on `account-link-capability.test.ts`:

- no MCP surface on either capability;
- an agent header gets 403 and nothing is held or written;
- a program key, front-door-elsewhere, and a LAN request are refused;
- an extension call is refused (`registry.extension-calls.test.ts`);
- `on` without an approval returns `ApprovalRequiredPayload` and writes nothing;
- an approval for `{action:'on'}` with one key does not unlock a call with another key;
- a confirm taken against an old state is refused (sealed `heldState`);
- `off` from the person works without a card.

In `routes/__tests__/config/config.team-capture.test.ts`: PATCH, `dorkos config set` and an
agent's `config_patch` are each refused for `on: true` and for `on: false`.

In `team-capture/__tests__/team-capture-seal.test.ts`: a config with `on: true` and no seal, a
wrong seal, a seal for another `expiresAt`, and a missing seal secret all read as off. Every
migration in `CONFIG_MIGRATIONS`, run on a config with a valid on-state, leaves it on or off,
never makes an off-state on (a property test over the table).

## 3. Security criterion 2: other people's words are masked by default

### 3.1 Mechanism

Replay keeps the page's boxes, where the pointer went and what was clicked. It never keeps words.

- **Blocked outright** (recorded as an empty box of the same size, nothing inside): every message
  body and composer, the canvas, the browser tab, file views and previews, the terminal, and any
  `iframe`. These carry the words of Telegram and Slack users, room guests, email and GitHub text,
  and files, none of whom agreed to be recorded.
- The block is one attribute on the container, `data-capture="content"`, set by a shared
  `<CaptureContent>` wrapper in `shared/ui`. The recorder's `blockSelector` is
  `[data-capture="content"], iframe, canvas, video, audio, img[src^="blob:"]`.
- Containers that get it (phase 3): `features/chat/ui/message/*`, `features/chat/ui/tools/*`,
  `widgets/session/ui/SessionMessage.tsx`, `widgets/room-view/ui/RoomMessage.tsx`,
  `RemoteCommunityMessage.tsx`, `features/composer/ui/ComposerInput.tsx`,
  `features/canvas/ui/CanvasRenderer.tsx`, `features/local-browser/ui/*`,
  `widgets/browser-panel/ui/BrowserPanel.tsx`, `features/file-explorer/ui/FilePreviewDialog.tsx`,
  `features/files/ui/FilePalette.tsx`, `features/terminal/ui/TerminalPanel.tsx`.
- Autocapture runs with `mask_all_text: true` and `mask_all_element_attributes: true`, so a click
  event carries the element's tag and its `data-capture-id` (below), never its text, label or
  link.
- Agent and room names, file names and chat titles are words too. They stay masked like any
  other text (§4). Analytics tied to the account carry the DorkOS account id only, never a name or
  email.

### 3.2 Tests that prove it

The **canary test** (phase 3, `apps/e2e/tests/team-capture/canary.spec.ts`): a throwaway-home
server with made-up data seeds one unique string into each place (a room message from a fake
Telegram user, a canvas document, a file preview, the browser tab's page, a terminal line, an
agent name, a chat title). A test PostHog stand-in (local route, no network) receives every
replay and autocapture payload. After a scripted walk through each surface the test unzips every
payload and fails if any seeded string appears. It also checks that click events still arrive and
that the replay holds the blocked boxes.

## 4. Security criterion 3: masking cannot fail open

### 4.1 Mechanism

**Everything is masked unless marked safe. Unmarked means sensitive.**

- Recorder options, fixed in code, not read from config or the PostHog project:
  `maskAllInputs: true`, `maskTextSelector: '*'`, `maskAllElementAttributes: true`,
  `blockSelector` as in §3.1, `recordCrossOriginIframes: false`, network capture off,
  console-log capture off, `capture_performance: false`, pageviews and URLs as the route template only
  (§7.1 M3), and every remote-control channel off (§7.1 M1).
- **The one way to unmask:** `data-capture="chrome"` on a fixed list of app-shell elements whose
  text is our own copy (nav labels, button labels, section headings). The recorder's
  `maskTextFn` returns the text only when the element's nearest marked ancestor is `chrome` and
  no `content` ancestor sits between. Anything else gets masked text. If phase 2's spike shows
  `maskTextFn` cannot see the element, we ship with no unmasking at all (layout and clicks only)
  and record that in this spec.
- `password` and `file` inputs are blocked, not just masked (posthog-js records `file` input
  values unless blocked).
- **The chrome list is closed.** `data-capture="chrome"` may only be set through a typed helper
  `captureChrome()` in `shared/lib/capture.ts`. A lint rule bans the raw attribute string
  anywhere else, so a new screen cannot unmask anything without changing that helper.
- **A failure turns capture off, not open.** If the recorder throws while starting, the config
  above fails validation, or the masking self-check (below) fails, capture does not start and the
  badge reads "Team capture paused" with the reason.
- **The masking self-check** runs once at start: the client renders a hidden test node with a
  known string, takes one snapshot, and confirms the string is masked before any send. No pass,
  no capture.
- The server-side forwarder (§7) drops any payload over a size cap and any autocapture event that
  carries `$el_text`, an `attr__*` property or an `$elements_chain` with `text=` or `attr__href`
  (§7.1 M4), as a second line.

### 4.2 Tests that prove it

- Unit: the recorder options object is a frozen constant; a test snapshots it and a change fails
  the build. A test asserts `maskAllInputs`, `maskTextSelector: '*'` and the block list.
- Unit: `maskTextFn` returns masked text for an unmarked node, a node under `content`, and a
  `chrome` node inside `content`; returns the text only for a plain `chrome` node.
- Lint: a fixture file with a raw `data-capture="chrome"` fails the rule.
- **The secrets canary** (same e2e file as §3.2) walks **Settings** (every tab, including Privacy
  & data and the destination form), **Connections** (the list, a connection's details, the key
  form in `ConnectionKeyForm.tsx` and `KeyEntry.tsx`) and **API keys** (`HostApiKeys.tsx`, every
  `password-input.tsx` user, the MCP credentials form). It types a made-up key into every field
  and fails if any typed value or seeded secret appears in any payload.
- Unit: a failing self-check leaves capture off and the badge shows "paused".

## 5. The badge (Designer approved, 2026-12-20, with the changes below)

**What:** a pill, **Team capture on**, with a recording dot. It shows whenever capture is on, and
**Team capture paused** when the self-check or the forwarder stops it.

- **The pill is neutral** (muted surface). Only the dot carries colour.
- **The dot goes through `status-dot.ts`**, not a one-off. A new `recording` signal maps to the
  `error` tone, label "recording", documented in that module as the one fair exception to "red
  means something broke". **It never pulses**: it is a state held for up to 14 days, and only
  `working` moves. Paused uses the existing `paused` grey.
- **Always shown.** It is the exception to hidden-until-hover chrome: never revealed on hover,
  never collapsed out at narrow desktop widths.
- Accessible name: "Team capture on, turns off Jan 2".

**Where:**

| Surface            | Place                                                                                                                                                          | Why                                                                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Desktop and tablet | Header, `apps/client/src/app/header/BarFixedCluster.tsx`, left of search                                                                                       | Mounted once on every route; always in view                                                                                         |
| PIP mini bar       | `features/pip-panel/ui/PipMiniBar.tsx`: the dot only, aria-label and tooltip "Team capture on, turns off Jan 2"                                                | The PIP can be the only DorkOS thing on screen                                                                                      |
| PIP sheet          | `features/pip-panel/ui/PipSheet.tsx` title row: the full pill                                                                                                  | Room for the full label                                                                                                             |
| Phone              | One pill in the phone header, on every phone screen including an open conversation. If width is tight it collapses to dot + "Capture on", with a 44px hit area | No tab carries it: there is no Settings tab (`MOBILE_TABS` is Home, DorkBot, You), and a dot on a tab already means "something new" |

- Built from `shared/ui/badge.tsx` and `status-dot.ts`, like `BrowserStatusPill.tsx`.
- It is not a status-bar item (`features/status/model/status-bar-registry.ts` is per-session and
  quiet by default, ADR `260725-004456`); it must show on every screen.
- The badge itself is marked `chrome` so it shows in the replay too.

**What clicking it does:** opens a small popover: "Recording layout and clicks for the DorkOS
team. Never what anyone wrote. Turns off Jan 2." Two actions: **Turn off** (focused first, since
it is the privacy-up action; the `off` door, no card) and **Open settings** (Privacy & data at the
row). Esc closes it. After Turn off the badge fades out (150ms ease-in, instant under reduced
motion) and a toast says "Team capture is off."

**Copy** (all within the 15-word cap):

| Where           | Text                                                             |
| --------------- | ---------------------------------------------------------------- |
| Row, off        | "Records layout and clicks for the DorkOS team. Never words."    |
| Row, on         | "On until Jan 2." plus **Renew**                                 |
| Row, expired    | "Off. Ended Jan 2 after 14 days."                                |
| Sheet button    | **Turn on for 14 days**                                          |
| Sheet key field | "Team project key" (password input), or "Key set on this server" |
| Badge           | "Team capture on" / "Team capture paused"                        |
| Toast after off | "Team capture is off."                                           |

**Design review of the build:** phase 3 (the row and sheet) and phase 4 (the badge) go back to
the Designer with light, dark and phone screenshots.

## 6. Config field and migration

In `packages/shared/src/config-schema/telemetry.ts`:

```ts
teamCapture: z
  .object({
    on: z.boolean().default(false),
    enabledAt: z.string().datetime().nullable().default(null),
    expiresAt: z.string().datetime().nullable().default(null),
    keyRef: z.string().nullable().default(null), // `file:` reference into the credential store
    seal: z.string().nullable().default(null),
  })
  .default({ on: false, enabledAt: null, expiresAt: null, keyRef: null, seal: null }),
```

- Off by default in both default declarations (per-field and object literal); a test checks they
  agree, since fresh installs read one and upgrades the other.
- Added to `TELEMETRY_CHANNELS` (`safe-defaults/telemetry-protections.ts`) so the protective
  clamp covers it.
- **Not a per-build default.** `channel-default.ts` and `DORKOS_TELEMETRY_DEFAULT` never touch it.
  Every build, including npm and Docker where telemetry is on by default, ships it off.
- **One migration**, keyed to the release lead's named next version (set last, before the build
  PR opens): writes the default off-state if the key is absent, and resets any present on-state to
  off (no released build had the field, so a present on-state is a hand edit). It deletes nothing
  else.
- The 14 days are a constant in code (`TEAM_CAPTURE_DAYS = 14`), not a config field, so nothing
  can stretch it.
- `adding-config-fields` lifecycle: schema → both defaults → migration → `contributing/configuration.md`
  → tests.

## 7. Security criterion 4: the PostHog project

- **Its own project.** A new PostHog project, "DorkOS team capture", separate from the opt-in
  telemetry project. Its key is a project key (write-only: it can send events, not read them).
- **The key is never logged.** It lives in the credential store (`telemetry-team-capture:key`) or
  the `DORKOS_TEAM_CAPTURE_KEY` env var, marked `secret: true` in `env-docs.ts`. No answer
  carries it: the read door returns `keySet: boolean`. Debug output prints `[redacted]`, as
  `sink/formats/posthog.ts` does. A test drives on, renew, a forward and an error path with a
  made-up key and fails if it appears in any log line, audit row, HTTP answer or config file.
- **The key never reaches the browser.** The recorder posts to
  `POST /api/telemetry-team-capture/ingest` on the local server (same person bar, front door
  only). The forwarder checks the four conditions in §1 on every request, adds the key, and sends
  to the project's host. An expired timer or a turned-off switch stops sends mid-session, not on
  the next load. Fallback if phase 2's spike proves this impossible: the browser holds the key in
  memory only, never in storage or a URL, and the spec is amended before build.
- **Retention limit.** The project's recording retention is set to the shortest PostHog offers on
  our plan, and events to the shortest event retention. Dorian sets it (§9); the spec records the
  number once he has.
- **Auto-expiry.** `expiresAt = enabledAt + 14 days`. The server checks at start, on every forward,
  and hourly. When it passes, the server writes the off-state through the door's own writer (an
  audit row says "turned off after 14 days") and deletes the seal. The client checks before it
  starts the recorder and when the badge's countdown hits zero. Renew is the person-only door
  again.
- **Account tie.** When signed in, events carry the DorkOS account id as `distinct_id`. Nothing
  else about the person.
- **Kill switches.** `DO_NOT_TRACK=1`, `DORKOS_TELEMETRY_DISABLED=1` and `DORKOS_TEAM_CAPTURE=off`
  stop it at the server; the client never loads the recorder.
- **The seal secret and the key live in the file credential store**, never the macOS Keychain.

### 7.1 Security's Musts (spec review, 2026-12-20)

@security-auditor approved this spec with five Musts. Each is part of the spec; each phase that
touches one carries its test.

**M1. No remote control of the recorder.**

- Off, locally in code: decide / remote config, feature flags, surveys, site apps, heatmaps, the
  toolbar (including the `#__posthog` URL hash) and any external script loading
  (`advanced_disable_decide: true`, `advanced_disable_flags: true`, `disable_surveys: true`,
  `disable_external_dependency_loading: true`, heatmaps off, toolbar off; exact option names
  checked against the pinned version in phase 3).
- The recorder is bundled locally. Nothing is fetched from a CDN.
- The forwarder is one-way. It accepts only snapshot batches and allowed-event batches, and never
  passes a PostHog response body, header or config back to the browser. The browser gets a bare
  `204`.
- Test (phase 2 + 3): a PostHog stand-in answers every request with remote config that turns on
  network capture, console capture and unmasking. Nothing changes: the forwarder returns `204`,
  and the canary still finds nothing.

**M2. No CSP widening.**

- `api_host` is the local server only. The Content Security Policy is not widened for PostHog.
- Test (phase 3, e2e): while capture runs, every request that leaves the page is recorded; the
  test fails on any destination other than `/api/telemetry-team-capture/ingest` and the app's own
  routes.

**M3. Close the metadata channels.**

- Locally in code: `capture_performance: false`, console-log capture off, network capture off.
- The client rewrites pageview, `$current_url`, `$pathname`, `$referrer`, the page title and the
  replay's meta `href` to the route template (for example `/session/:id`): no ids, no query, no
  hash. The forwarder rewrites them again.
- The canary (§3.2) also seeds a secret into the URL query and hash, into `document.title` (a chat
  title), and into a request that would show up in performance entries. None may appear in any
  payload.

**M4. `$elements_chain` is stripped.** It carries `text=` and `attr__href` inline. The forwarder
strips `$elements_chain` (or drops the event if stripping fails), on top of the `$el_text` and
`attr__*` checks in §4.1. Unit test: an event with a chain holding `text=` and `attr__href` leaves
the forwarder without them.

**M5. Supply chain.** `posthog-js` is pinned to an exact version in the lockfile (no range) and
lives in its own lazy chunk, loaded only when team capture is on. Bumps go through the normal
Dependabot path, which Security signs. Test (phase 3): a build check fails if `posthog-js` appears
in the main chunk or its version is a range.

Notes from the review (not Musts): phases 1 and 3 go to Security before they open (§10).

**The app gains a vendor SDK, narrowly.** ADR `260713-143958` says the app embeds no vendor SDK
and has no autocapture. Draft ADR `261219-234651` amends exactly that clause for team capture:
`posthog-js` is loaded by a dynamic import only after the server says team capture is on, so it
is not in the main bundle and never runs on a user's install. Everything else in the parent ADR
stands.

## 8. Public copy for /telemetry

**On `apps/site/src/app/(public)/telemetry/page.tsx`**, a new section after "AI run summaries":

> **Team capture (only on the DorkOS team's own computers)**
>
> DorkOS has one more mode, for the DorkOS team's own computers. It records how the app is used:
> where people click and how screens are laid out. It never records what anyone wrote. Messages,
> files, the canvas and the browser tab show as blank boxes. It needs a key that only the DorkOS
> team has, a person has to turn it on, and it turns itself off after 14 days. While it is on, a
> "Team capture on" badge shows on every screen. It is off on every copy of DorkOS we publish, and
> no update turns it on.

**In "The short version"** add one bullet:

> - A team-only recording mode exists for our own computers. It is off on yours and needs a key
>   you don't have.

**On `docs/self-hosting/telemetry.mdx`**, the same section after "Debug tracing", plus one line
for operators:

> To make sure it can never start, set `DORKOS_TEAM_CAPTURE=off`. `DO_NOT_TRACK=1` and
> `DORKOS_TELEMETRY_DISABLED=1` stop it too.

The copy ships in the last build phase, with the feature, never before (the demo-claim gate).

## 9. Open questions for Dorian (cost and access)

Only Dorian can answer these. Nothing here assumes a yes.

1. **A new PostHog project.** Create "DorkOS team capture" in the existing PostHog organisation.
   Session replay may bill separately from analytics. _My pick:_ create it under the existing plan
   and spend caps, with a replay cap set low; he approves any new spend.
2. **The key.** Hand the project key to the team installs (pasted in the sheet, or as
   `DORKOS_TEAM_CAPTURE_KEY` for servers). It never goes in a repo, a brief or a chat. _My pick:_
   Dorian pastes it on his own Mac; agents' installs get it only if he says so.
3. **Retention.** Set the project's recording and event retention to the shortest offered.
   _My pick:_ the shortest; tell the spec the number.
4. **Which installs.** Which machines run it: only Dorian's Mac, or the agents' installs too.
   _My pick:_ Dorian's Mac first, for one 14-day window, then decide.

## 10. Phases

Each phase is one PR. No phase claims the feature works before phase 4.

| #   | PR                                                  | What                                                                                                                                                                                                                                   | Size |
| --- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| 1   | `feat(telemetry): team capture switch, person-only` | Config field + migration + seal; the two capabilities; config-door refusals; expiry timer; audit; all §2 tests; registry censuses                                                                                                      | 3    |
| 2   | `feat(telemetry): team capture forwarder`           | Ingest route, key in credential store or env, never-logged test, kill switches; one-way forward (M1), URL rewrite (M3), `$elements_chain` strip (M4); spike that the recorder runs through the proxy (records the result in this spec) | 3    |
| 3   | `feat(client): team capture recorder, masked`       | Lazy `posthog-js` load; frozen recorder options; `CaptureContent`, `captureChrome()`, lint rule; self-check; canary e2e (§3.2, §4.2, M3 seeds); no-remote-control, egress and chunk/pin checks (M1, M2, M5); Settings row and sheet    | 5    |
| 4   | `feat(client): team capture badge + public copy`    | Badge in header, PIP, phone; popover; /telemetry and docs copy; ADR accepted                                                                                                                                                           | 2    |

Phases 1 and 2 can build in parallel. Phase 3 needs the read door from phase 1. Phase 4 needs
phase 3. Security reads phase 1 and phase 3 before they open (security paths); the Designer reads
phase 3's row and phase 4.

## 11. Out of scope

- Any change to tiers 1 and 2: their defaults, events, consent or pages beyond §8.
- Recording the desktop app's native windows, the Obsidian plugin, or the CLI.
- Replay of other people's words in any form, even "for debugging".
- A per-user or per-room opt-out list (blocking all content makes it unneeded).
- Account allowlists or remote turn-on. A turn-on is always a person at the computer.
- Heatmaps, surveys, feature flags or experiments from the team project.
- The site (`apps/site`); its analytics are a separate plane.
