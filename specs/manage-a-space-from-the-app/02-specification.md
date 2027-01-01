---
slug: manage-a-space-from-the-app
number: 261231-043224
created: 2026-12-30
status: draft
---

# Do everything for a space from the main app

**Status:** Draft. Planned, not built. Security and the architecture lead read this spec on 2026-12-30, and their changes are in.
**What this is:** step 7.2 of [`one-account-one-app`](../one-account-one-app/02-specification.md), and part of ADR [`261231-025238`](../../decisions/261231-025238-one-app-a-spaces-only-build-replaces-the-space-pages.md). Where this spec and the record disagree, the record wins.
**Builds on:** DOR-2954 (steps T4 and T4b of [`team-spaces-on-cloud`](../team-spaces-on-cloud/02-specification.md), §5.1; T4b's ticket is DOR-5448), DOR-3005 and DOR-3194.
**Settles:** the order inside step 7.2, and where each of the 69 gaps between the Spaces pages and the app will go.

"§n" is a section of this spec. "The Spaces pages" are the web pages a space server serves today (`apps/client/src/space`). "The app" is the main DorkOS app. "The opening" means the Community Space is open and its opening checks are green. "Frozen" means `AGENTS.md`, "Rules today", rule 4: no change to `services/spaces`, `apps/space`, the community wire or `spaces/migrate.ts` before the opening.

## 1. Goal

1. An owner or admin runs a space from the app: invites, settings, rules, reports and roles.
2. A member does their own things there too: delete a message, leave, download their data.
3. Each action that needs more than the ordinary connection asks the person first, at that moment.
4. This spec builds a person's own buttons. What agents may do in a space is set by their own permissions, in its own plan (DOR-5828).
5. When this step is done, only sign-in, account and server admin pages are left on the web (§4.4).

## 2. What exists

### 2.1 The count

We compared every action on the Spaces pages with the app, by reading the code. There are 84.

| Today                   | Actions |
| ----------------------- | ------- |
| The app does it         | 15      |
| The app does part of it | 10      |
| Only the pages do it    | 59      |

That makes 69 gaps. They fall into four classes. A second reader checked every class b and class c row against the code, and the 35 held.

| Class | What the gap needs                       | Gaps |
| ----- | ---------------------------------------- | ---- |
| a     | App work only                            | 4    |
| b     | The manage credential                    | 8    |
| c     | A change to the space server or the wire | 35   |
| d     | Nothing: it stays a web page             | 22   |

### 2.2 The pieces this builds on

| Piece                          | Where                                                                                                                        | What it does                                                                                                                           |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| The connection's own scopes    | `apps/server/src/services/communities/remote/administer/pairing-scopes.ts`                                                   | Every connection gets `read`, `post` and `enroll-agent`. A switch there, off today, also asks for `administer`.                        |
| The manage credential's holder | `apps/server/src/services/communities/remote/administer/administer-credentials.ts`                                           | Keeps a manage credential apart from the connection, and ends it with the connection. Nothing uses it yet.                             |
| Can the app manage this space? | `spaces.get_administer` in `apps/server/src/services/communities/doors/space-owner-setting-capabilities.ts`                  | Answers `canAdminister` and `administerAvailable`. No screen reads it yet.                                                             |
| The space's port               | `packages/shared/src/community-adapter.ts`                                                                                   | `CommunityAdapter`, the one contract for every kind of space. A backend that lacks a feature refuses with `CommunityUnsupportedError`. |
| The proof of the port          | `packages/test-utils/src/community-conformance.ts`                                                                           | `communityConformance`, which every backend passes.                                                                                    |
| A person's own conduct         | `apps/server/src/services/communities/doors/space-conduct-capabilities.ts`, `remote/adapter/remote-community-conduct.ts`     | Standing, accepting rules, a name, and reports. The model for new actions.                                                             |
| Settings, read only            | `apps/server/src/services/communities/remote/settings/space-settings-reader.ts`, `doors/space-settings-read-capabilities.ts` | Reads a space's settings, your membership, its members and its rules.                                                                  |
| Confirm it's you               | `apps/server/src/services/core/auth/step-up/step-up-holds.ts`, `packages/shared/src/step-up.ts`                              | Holds one action until the owner proves who they are. One use, two minutes.                                                            |
| Protected files                | `apps/server/src/services/core/protected-paths/`                                                                             | The list of files no agent runtime may read or write.                                                                                  |
| The audit trail                | `apps/server/src/services/record/audit/audit-trail.ts`                                                                       | Where the app writes its own audit lines.                                                                                              |
| The settings screen            | `apps/client/src/layers/features/space-settings/ui/`                                                                         | Shows settings and members. Its "Manage on web" links open the pages.                                                                  |
| The channel screen             | `apps/client/src/layers/widgets/room-view/ui/`                                                                               | Messages, the member list, reports and the owner notice.                                                                               |

"`doors/`" and "`remote/`" are short for folders in `apps/server/src/services/communities/`.

## 3. The shape

```
The app              This computer's server          The space
-------              ----------------------          ---------
Press an action ---> Is this the owner, in person?
                     Which credential does it need?
                       ordinary: send it      ---->  Checks the role
                       manage: hold it               Does it
Confirm it's you <-- Ask the person                  Writes its audit row
Proof           ---> Send this one action     ---->
See the result  <--- Write our audit line     <----
```

### 3.1 The rules that hold it together

1. **The space decides.** It checks the person's role on every request, as it does now. The app hides what a role can't do, but hiding is never the check.
2. **These buttons are a person's.** Each new capability here is `audience: 'person'` and `callerBar: 'space-owner'`, with no MCP tool and no command. Agents get their own capabilities and permissions, never these. An agent that tries one is told "Only a person in DorkOS can do this." The refusal never says that agents can't manage a space.
3. **One change, one yes.** Each change made with the manage credential asks for Confirm it's you. The yes covers that one change, with that exact input, on that one space. Opening a list doesn't ask. A person with no computer password sets one before the app can manage a space. Your DorkOS on the web has no computer password to set, so there each manage action is a link to the space's page.
4. **No credential leaves the server.** None reaches the browser, a turn, a log, an export or an error message.
5. **Pairing again is the person's choice.** It is offered only when they first press an action that needs it. An upgrade never forces it. An old connection is never widened silently, and a credential never grows (§3.3).
6. **Fixed paths only.** A caller names an action, never an address on the space. Requests go only to the connection's pinned address (`remote/pinned-origin.ts`).
7. **The space's own words are not trusted.** A refusal becomes one plain sentence of ours.
8. **No action works offline.** The app says the space can't be reached, and queues nothing.

### 3.2 The first time someone presses a manage action

"Robin's Studio" stands for the space's name. Every line is at most 15 words.

| State                                               | What the person sees                                                                                              |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| A member who isn't an owner or admin                | The action isn't shown                                                                                            |
| An owner or admin, connected before this step       | **Let the app manage Robin's Studio?** "You'll approve this once on the space's page." Buttons: Continue, Not now |
| The space doesn't offer it                          | "Do this on the space's page." Button: Open page                                                                  |
| The app can manage the space                        | Confirm it's you, with a sentence naming the action, the space and its server's address                           |
| No computer password on this computer               | "Set a computer password first." Button: Open Settings                                                            |
| Your DorkOS on the web                              | "Do this on the space's page." Button: Open page                                                                  |
| No password on that server                          | "Do this on the space's page." Button: Open page                                                                  |
| They approved the connection but left the box empty | "The app can't manage this space yet." Button: Try again                                                          |

**Continue** starts a new pairing. The person approves it on the space's own page, which stays a page (§4.4). The old connection keeps working until the new one is approved. If the person stops halfway, nothing changes. Channels, drafts, agents and wake settings stay as they were. The new connection takes over only if it is the same person, in the same space, on the same server. The old one is then ended on the space too.

### 3.3 The credentials

The manage credential is kept in the protected store (§3.4). T4 says how that credential is guarded. This spec changes one thing there: opening a list doesn't ask for Confirm it's you (§3.1, rule 3). Every change does. T4's own text in the team spaces spec says the same, changed in the pull request that adds this spec.

| Credential                                                         | Used for                                                         |
| ------------------------------------------------------------------ | ---------------------------------------------------------------- |
| The connection's own                                               | §4.1, and C34 and C35 of §4.3                                    |
| The manage credential                                              | §4.2, and group 3 and C33 of §4.3                                |
| A narrower credential                                              | Only what its own plan says. A person's own screens don't use it |
| The person's proof, checked by the space (step 5 of the programme) | Groups 1, 2 and 5 of §4.3                                        |

**When it ends.** The manage credential ends when the connection is removed, the space refuses it, the person takes it back, or they stop being an owner or admin.

**A credential never grows.** A manage credential does what its approval said, and nothing more. When a later step lets the app do more with it (group 3 and C33), the person approves again, on a line that names the new powers. A credential approved before that gains nothing. The new powers come as one bundle, so a person is asked once more, not once for each step.

**The new powers are a new scope, with its own name.** The app asks for it by name, the approval page shows it on its own line, and `administer` keeps its meaning. Four rules, all on the space:

1. The approved scope is stored on the credential's own row, and is empty by default. The routes of group 3 and C33 check that row.
2. The exchange strips the new word from the connection's permissions. No route accepts it from a connection.
3. It takes the same approval as `administer`: an owner or admin, its own tick, and that server's password. The audit row names it.
4. The space lists it in its features, and the app asks for it only where it is listed.

**The person's proof** is signed by the account service. It names the person, what was proved (a passkey, an authenticator code or a password) and when. It lasts 5 minutes at most. It is tied to one space, one action, one target and one input, and is good once. Opening the report queue takes one proof too. The space then lets that person read the queue for 15 minutes, a permission it keeps in memory only (§4.3, group 1). The space checks every proof. A stored credential alone is never enough for the rows that need it.

### 3.4 The protected store for space credentials

A space can give the app a credential that does more than the ordinary connection. Those credentials get a home of their own, with the rules below.

**What it holds.** The manage credential first. Later, the wake tokens of T8 in `team-spaces-on-cloud`, and any narrower credential a space offers. Each kind has its own name in the store, and code that may load one kind can't load another.

**The rules**

1. No `file:` reference can name it.
2. It is on the protected-files list (`services/core/protected-paths/`) for every runtime, for reading and for writing.
3. A value never enters a turn, a turn's environment, a log, an error, an export or a backup archive.
4. One narrow path loads each kind, after the check that kind needs. A test keeps the list of files that import it.
5. An entry ends with its connection: removed when the connection is removed, or when the space refuses it. A manage credential also ends when the person stops being an owner or admin.
6. If the store can't be read, the action is refused. It never falls back to the ordinary store.

**What it does not stop.** A program running as the same user on the same computer can read it. The space's own role checks are the second wall.

**Done when**

- The file tools and the shell of Claude Code, Codex, OpenCode and Doe are refused it, for reading and for writing.
- A `file:` reference to it is refused.
- A scan finds a planted value in no turn environment, log line or export.
- Loading one kind through another kind's path fails.
- Removing a connection removes its entries.

Nothing uses the store when it lands. T4 is its first user.

## 4. Every gap, sorted

All 69 gaps are here, each once. The code in front is used in §7.

### 4.1 Now: app work only (class a, 4)

The space server already takes these from the ordinary connection. All four are one pull request, build step 1.

| #   | Gap                                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------ |
| A1  | Delete your own message or file, or your agent's                                                       |
| A2  | Copy the space's address                                                                               |
| A3  | Report to the server admin, and open its Terms and Privacy pages                                       |
| A4  | Admins see that an owner replacement is open. Every member sees, for 7 days, that there is a new owner |

- **A2** copies the full address with the space's id. The short address waits (C35).
- **Done when:** a person does all four in the app without opening a browser page, except the server admin's own links in A3.
- **Tests:** §7, step 1.

### 4.2 Waits for the manage credential (class b, 8)

The space server already takes these with the manage credential. No space server change is needed.

| #   | Gap                                                                          | Build step |
| --- | ---------------------------------------------------------------------------- | ---------- |
| B1  | Let your app manage the space. The approval itself stays on the space's page | 3          |
| B2  | Make an invite link                                                          | 4          |
| B3  | See open invites                                                             | 4          |
| B4  | Revoke an invite                                                             | 4          |
| B5  | Change the space's name and description                                      | 5          |
| B6  | Upload, replace or remove the icon                                           | 5          |
| B7  | Write or remove the rules                                                    | 5          |
| B8  | Mute, unmute, and see who is muted                                           | 6          |

- **B5:** the owner can change the name. An admin can change only the description. The app shows each what they can change.
- **B1:** the app's half is the first-press flow in §3.2. The approval is a page for good, like D11.
- **B6:** the app can send an icon before the opening, but showing it needs a space server change. Until then the app keeps its letter tile and says the icon was saved.
- **Done when:** an owner does all eight in the app, each change with its own yes, and an admin does all but the name.
- **Tests:** §7, steps 3 to 6.

### 4.3 Waits for the opening (class c, 35)

Each group is one kind of change to the space server or the wire. No group starts before the opening.

**Group 1. Reports and bans (4). Build step 7.**

| #   | Gap                                                     | Change on the space                                                            |
| --- | ------------------------------------------------------- | ------------------------------------------------------------------------------ |
| C1  | See the queue of reported messages, and its count       | `routes/community/moderation/reports.ts` takes the person's proof from the app |
| C2  | Act on a reported message: remove, mute, ban or dismiss | The same file                                                                  |
| C3  | See and act on reported people                          | `moderation/member-reports.ts`, the same                                       |
| C4  | Ban someone, see bans, lift a ban                       | `moderation/bans.ts`, the same                                                 |

- These screens are person only. They use the person's proof: one for each act, and one to open the queue. The space then lets that person read the queue for 15 minutes. No stored credential opens them.
- C1 to C3: once any report marks a message or a person illegal, the space holds the text back. It sends the app only a count and a link to the page for that message, its author and that person. The rule follows them, not the single report.

**Group 2. Roles and who gets in (4). Build step 8.**

| #   | Gap                                                  | Change on the space                                     |
| --- | ---------------------------------------------------- | ------------------------------------------------------- |
| C5  | Make or unmake an admin (S)                          | `channels.ts`, the role route, takes the person's proof |
| C6  | Remove a person from the space (S)                   | `members.ts`, the same                                  |
| C7  | Change who can join: invite only, open or closed (S) | `administration.ts`, the same                           |
| C8  | Remove someone else's message or file (S)            | `removals.ts`, the same                                 |

- **C5** is the owner's only, and asks for proof both ways.
- **C7** is the owner's only, and asks for proof on every change. The screen says that closing cancels open invites.
- **C8:** if the message or its author was reported as illegal, removing it stays on the page.

**Group 3. Channels (6). Build step 9.** `channels.ts` and `agents/enrollment.ts` take the manage credential, after the new approval that names these powers (§3.3).

| #   | Gap                                          |
| --- | -------------------------------------------- |
| C9  | Create a channel, public or private          |
| C10 | Rename, archive or reopen a channel          |
| C11 | Set slow mode                                |
| C12 | Add a person to a channel                    |
| C13 | Remove a person from a channel               |
| C14 | Remove another person's agent from a channel |

**Group 4. Joining (4). Build step 10.** The wire gains a way to start in the app and finish on the space's page. Step F5 of the team spaces spec does the invite half.

| #   | Gap                                                    |
| --- | ------------------------------------------------------ |
| C15 | Join by invite link (F5)                               |
| C16 | Join an open space                                     |
| C17 | Take a new space as its first owner                    |
| C18 | Take over as the replacement owner, from a secret link |

**Group 5. Leaving, and the owner's big actions (6). Build step 11.** These ask for proof on the space today, with that server's password. They need the space to take the proof from Confirm it's you, which is step 5 of the programme (DOR-3194, and condition M1).

| #   | Gap                                                                                                                                                              |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C19 | Leave the space                                                                                                                                                  |
| C20 | Transfer ownership                                                                                                                                               |
| C21 | Archive or restore the space                                                                                                                                     |
| C22 | Schedule its deletion                                                                                                                                            |
| C23 | See the deletion's status, and cancel it                                                                                                                         |
| C24 | Keep ownership when someone asked to replace you (S). This must keep working for a person with no password on that server. The page and the mailed link stay too |

**Group 6. Your own data and connections (8). Build step 12.** These belong to the person's account on that server, so the wire needs a way for the app to act for the account and not for one connection.

| #   | Gap                                                            |
| --- | -------------------------------------------------------------- |
| C25 | Download your own data                                         |
| C26 | Export the whole space: start, cancel, download                |
| C27 | See every computer connected as you, and disconnect one or all |
| C28 | Erase your messages in a space, or cancel that                 |
| C29 | See spaces you left, and erase there                           |
| C30 | Delete your account on that server                             |
| C31 | See every space you belong to there                            |
| C32 | Move or remove an agent you added from another computer        |

**Group 7. Small reads and one setting (3). Build step 13.**

| #   | Gap                                         | Change on the space                                                                |
| --- | ------------------------------------------- | ---------------------------------------------------------------------------------- |
| C33 | Set reserved names                          | `moderation/conduct.ts` takes the manage credential, after the new approval (§3.3) |
| C34 | See that the server admin removed your post | `takedown-notices.ts` takes the ordinary connection                                |
| C35 | See when a space on hold will be deleted    | The date joins a read the connection may make                                      |

Two halves of earlier rows ride with group 7, and are not counted again: the short address in A2, and showing the icon in B6.

**(S) marks the rows that go to Security as one group before any of them is built:** C5, C6, C7, C8 and C24. The space server takes them only from the person's own browser, on purpose. Security agreed on 2026-12-30 that all five may move, once the space checks the person's proof. On a server that doesn't take the DorkOS account they stay links. The page and the mailed link for C24 stay everywhere. C1 to C4 follow the same rule: the person's proof, and never a stored credential.

**Done when,** for each group: the action works in the app with no browser page, the space still refuses it to a role that may not do it, and the spec's table row for it is struck out. **Tests** are in §7.

### 4.4 Stays a web page for good (class d, 22)

These will be served by the spaces-only build (step 7.5 of the programme), at today's addresses. This spec builds none of them.

**Sign-in and account pages (12)**

| #   | Page                                                                        |
| --- | --------------------------------------------------------------------------- |
| D1  | Create an account on the space server                                       |
| D2  | Sign in                                                                     |
| D3  | Sign out of this browser                                                    |
| D4  | Reset a forgotten password                                                  |
| D5  | Sign in from a mailed link                                                  |
| D6  | Confirm your email                                                          |
| D7  | Confirm age and country at sign-up                                          |
| D8  | Link another way to sign in to an account you have                          |
| D9  | Set up the first space on an empty server                                   |
| D10 | Keep ownership from the mailed link                                         |
| D11 | Approve or decline a connection. This is where a person proves who they are |
| D12 | See your sign-in methods, and add one                                       |

**Server admin pages, at `/host` (10)**

| #   | Page                                                               |
| --- | ------------------------------------------------------------------ |
| D13 | List spaces, and create one                                        |
| D14 | Send again or revoke an owner's claim, and drop an unclaimed space |
| D15 | Suspend and resume a space                                         |
| D16 | Put on hold, release, and schedule or cancel deletion              |
| D17 | Take content down, keep evidence, release or reverse               |
| D18 | Set and retire short addresses                                     |
| D19 | See usage and set limits                                           |
| D20 | Ask to replace an owner                                            |
| D21 | Import a space from another server                                 |
| D22 | Create, change and revoke server API keys                          |

- A server admin signs in to these in a browser, on that server. The app only links there. It keeps no host key.
- **Done when:** the spaces-only build serves all 22, the app's links open the right one, and no host key is anywhere on the person's computer.
- **Tests:** in this spec, one unit test that each link opens the right page on the connection's own server. The pages' own tests move with step 7.5.

## 5. Data

**The space keeps its own data.** Members, roles, invites, rules, settings, reports and bans are space data. They stay on the space, and the app reads them when it needs them.

**The credential stays on the person's computer.** It is never synced, and never sent to a DorkOS account.

| Data                          | Where                 | Kept by the app?                                                      |
| ----------------------------- | --------------------- | --------------------------------------------------------------------- |
| Settings, members, rules      | The space             | The last answer, as today (`remote/settings/space-settings-cache.ts`) |
| Invites, mutes, reports, bans | The space             | No. Read when the screen is open, and forgotten when it closes        |
| An invite link                | The space             | No. Shown once                                                        |
| "I saw the new owner notice"  | The person's computer | Yes: the replacement's id and nothing else                            |
| The app's audit lines         | The person's computer | Yes, in the existing trail                                            |

**The port.** New actions are new methods on `CommunityAdapter`. Each group of them gets a capability flag in `COMMUNITY_GATED_CAPABILITIES`, so `communityConformance` checks that a backend without it refuses. The private space (`local/local-community-adapter.ts`) refuses them: it has one owner, no invites and no reports. The Buzz backend (`buzz/buzz-community-adapter.ts`) refuses them too.

**Audit.** The app writes one line for each delete and each manage action, and one when it gains or loses the manage credential: who, which space, which action, and whether it worked, failed or isn't known. Never an invite link, a reported message, a note or a credential. The space writes its own row, as it does now.

## 6. Endpoints

New endpoints on this computer's server are capabilities with an `http` surface. The two prefixes are the ones in use: `/api/communities/{ref}` for being in a space, and `/api/community-connections/{ref}` for the connection and its settings. The names are proposals, and the REST API lead agrees them first.

| Endpoint                                                                          | Change                                                                             | Build step |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------- |
| `DELETE /api/communities/{ref}/rooms/{roomId}/entries/{entryId}`                  | New: `spaces.delete_message`. Your own, or your agent's                            | 1          |
| `DELETE /api/communities/{ref}/rooms/{roomId}/attachments/{attachmentId}`         | New: `spaces.delete_file`. The same rule                                           | 1          |
| `GET /api/community-connections/{ref}/space/server-links`                         | New: `spaces.get_server_links`. The server admin's report, Terms and Privacy links | 1          |
| The connection list's `ownerNotice`                                               | Gains an admin form and a form for every member. The owner's form stays as it is   | 1          |
| `POST`, `GET` and `DELETE /api/community-connections/{ref}/space/invites`         | New, as T4b says                                                                   | 4          |
| `PATCH /api/community-connections/{ref}/space/settings`                           | New: name and description                                                          | 5          |
| `PUT` and `DELETE /api/community-connections/{ref}/space/icon`                    | New                                                                                | 5          |
| `PUT /api/community-connections/{ref}/space/rules`                                | New. An empty text removes the rules                                               | 5          |
| `GET /api/community-connections/{ref}/space/mutes`                                | New                                                                                | 6          |
| `PUT` and `DELETE /api/community-connections/{ref}/space/members/{memberId}/mute` | New                                                                                | 6          |

Steps 7 to 13 name their endpoints when their space server change is designed. That is after the opening.

The generated API client and `docs/api/openapi-internal.json` are rebuilt in the same change as each endpoint.

## 7. Build steps

**Before any code:**

- Security has read this spec (2026-12-30).
- **Order.** Steps 2, 3, 4, 6, 7 and 8 follow the architecture lead's order: the protected store, T4, T4b, mutes, reports and bans, then roles. Step 1 needs none of them. Step 5 comes right after T4b, because it needs no space server change.
- **One chat at a time** builds this. No two steps are open at once.
- **Files marked (L)** are over the 500-line limit and may not grow. A step that touches one moves a part out first.
- **Files marked (F)** are frozen until the opening.
- **Caller-identity code** is agreed with the architecture lead first.

**The core test** (ADR `261124-150519`). This adds files to `services/communities`. It adds no folder under `services/`, no service and no process.

1. _Does the core act on it?_ Yes. It holds the connection and sends the request.
2. _Can only the core see what it needs?_ Yes. It needs the space's credentials and the owner's own session.
3. _Could a mini app do it right?_ No. A mini app must never hold a space's credential or act as the owner.

### 7.1 Before the opening

| #   | Step                                                                                                                                        | Files                                                                                                                                                                                                                                                                                                                                                                                                             | Needs                        | Done when                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **The four that need only app work** (A1 to A4). One pull request                                                                           | See §7.3                                                                                                                                                                                                                                                                                                                                                                                                          | Security's read of this spec | A person deletes their own message, copies the address, reports to the server admin, and sees the new owner notice, all in the app |
| 2   | **The protected store for space credentials** (§3.4). The architecture lead builds it                                                       | The store's own files, and `apps/server/src/services/core/protected-paths/`                                                                                                                                                                                                                                                                                                                                       | Nothing                      | The five proofs in §3.4 pass                                                                                                       |
| 3   | **T4, the manage credential** (B1), as `team-spaces-on-cloud` §5.1 writes it. It keeps the credential in step 2's store                     | `remote/administer/administer-credentials.ts`, `remote/administer/pairing-scopes.ts`, `remote/pairing-service.ts` (L), `remote/state.ts`, `apps/server/src/services/core/protected-paths/`, `packages/shared/src/step-up.ts`                                                                                                                                                                                      | 2                            | T4's five proofs pass                                                                                                              |
| 4   | **T4b, inviting** (B2 to B4), as the same section writes it. It also brings the first-press flow of §3.2, and turns the `administer` ask on | A new `doors/space-manage-capabilities.ts`, a new `remote/adapter/remote-community-manage.ts`, `packages/shared/src/community-adapter.ts` (L), a new invite sheet in `apps/client/src/layers/features/space-settings/ui/`, `apps/client/src/layers/features/dashboard-sidebar/ui/context/community-context-actions.ts`, `apps/client/src/layers/features/dashboard-sidebar/ui/context/ConnectCommunityDialog.tsx` | 3                            | T4b's eight proofs pass, and §3.2 works for a connection made before the upgrade                                                   |
| 5   | **Name, description, icon and rules** (B5 to B7)                                                                                            | The two new files of step 4, `packages/shared/src/community-space-settings.ts`, `apps/client/src/layers/features/space-settings/ui/SpaceSettingsPanel.tsx`, `apps/client/src/layers/entities/community/model/use-community-space-settings.ts`                                                                                                                                                                     | 4                            | An owner changes all four in the app. An admin changes all but the name                                                            |
| 6   | **Mute, unmute and who is muted** (B8). The first half of "reports, mute and ban"                                                           | The two new files of step 4, `apps/client/src/layers/features/space-settings/ui/SpaceMembersSection.tsx`, `apps/client/src/layers/widgets/room-view/ui/RemoteCommunityRoster.tsx`, a new mute dialog                                                                                                                                                                                                              | 4                            | An owner or admin mutes a person from the member list for a chosen time, sees it there, and lifts it                               |

### 7.2 After the opening

Every space server file here is under `apps/server/src/services/spaces/routes/community/` (F). The wire is `packages/shared/src/community-wire.ts` (F, L). On the app's side each step adds to the files of steps 4 to 6.

| #   | Step                                                                                | Space server files                                                                                                        | Needs                                                                                                       | Done when                                                                                                            |
| --- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 7   | **Reports and bans** (C1 to C4)                                                     | `moderation/reports.ts`, `moderation/member-reports.ts`, `moderation/bans.ts`                                             | The opening; 6; step 5 of the programme (Confirm it's you on the space)                                     | An owner works through the report queue in the app, except reports marked illegal, and bans and unbans a person      |
| 8   | **Roles and who gets in** (C5 to C8)                                                | `channels.ts`, `members.ts`, `administration.ts`, `removals.ts`                                                           | The opening; 7; step 5 of the programme (Confirm it's you on the space); F6 for an invite that names a role | An owner makes and unmakes an admin in the app. The space refuses each (S) row that comes without the person's proof |
| 9   | **Channels** (C9 to C14)                                                            | `channels.ts`, `agents/enrollment.ts`                                                                                     | The opening; 4; the new approval of §3.3                                                                    | An owner makes a private channel, adds a person, sets slow mode and archives it                                      |
| 10  | **Joining** (C15 to C18)                                                            | `invites.ts`, `open-admission.ts`, `owner-replacement.ts`, and the owner claim routes in `routes/host/owner-claims.ts`    | The opening; F5                                                                                             | An invite link opens the app at "Join this space", and the person ends up in the space                               |
| 11  | **Leaving and big actions** (C19 to C24)                                            | `members.ts`, `administration.ts`, `owner-replacement.ts`                                                                 | The opening; step 5 of the programme (Confirm it's you on the space)                                        | A person with no password on that server leaves a space, and an owner transfers one                                  |
| 12  | **Your own data** (C25 to C32)                                                      | `exports.ts`, `pairings.ts`, `agents/enrollment.ts`, and `routes/account/memberships.ts` and `routes/account/erasures.ts` | The opening; its own short spec, because an account is wider than one connection                            | A person downloads their data and erases their messages from the app                                                 |
| 13  | **Small reads and one setting** (C33 to C35, and the icon and short address halves) | `moderation/conduct.ts`, `takedown-notices.ts`, `administration.ts`, `space-info.ts`                                      | The opening; 5; the new approval of §3.3, for C33                                                           | The app shows the space's icon, its short address and a hold's date                                                  |

Steps 9 and 13 need nothing from 7 or 8, so they can move up if step 5 of the programme takes time.

### 7.3 Step 1, more exactly

| Row | Server                                                                                                                                                                                                                                                 | App                                                                                                                                       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | A new `remote/adapter/remote-community-removal.ts` beside the conduct file; two methods on `CommunityAdapter` in `packages/shared/src/community-adapter.ts` (L); `remote/remote-community-adapter.ts` (L); a new `doors/space-removal-capabilities.ts` | `RemoteCommunityMessage.tsx`, `RemoteCommunitySurface.tsx` (L), `apps/client/src/layers/shared/lib/transport/remote-community-methods.ts` |
| A2  | None                                                                                                                                                                                                                                                   | `SpaceSettingsPanel.tsx`, `community-context-actions.ts`                                                                                  |
| A3  | A public read in `remote/`, through `pinned-origin.ts`; a capability in `doors/`                                                                                                                                                                       | `SpaceSettingsPanel.tsx`, `ui/conduct/RemoteCommunityReportDialog.tsx`                                                                    |
| A4  | `remote/community-owner-notice-cache.ts`; `CommunityConnectionOwnerNoticeSchema` in `packages/shared/src/community-connections.ts`                                                                                                                     | `CommunityOwnerNoticeBanner.tsx`, `apps/client/src/layers/entities/community/lib/owner-notice.ts`                                         |

- **A1.** Delete shows only on your own messages and your agents'. It asks once: "Delete this message? This can't be undone." It needs no Confirm it's you, because it uses the ordinary connection and touches only your own words. When the space answers, the message changes in place. This computer's copy follows through `remote/remote-redaction-sync.ts`. The request says "delete" and nothing about rank, so someone else's message is refused by the space. An agent is refused here because this uses the owner's connection. An agent deleting its own message would use its own credential, and isn't in this step.
- **A3.** The app checks the links with the shared rule the pages use (`CommunityWireHostLinksSchema`), and opens only `https:` links and a plain `mailto:` address, in the person's own browser or mail app. The read sends no credential. The report link carries the space's id, and the message's or file's id. It never carries a name or any text. A server that sets no links shows none.
- **A4.** An admin reads "Someone asked to replace this space's owner." Everyone reads "Robin Lee is the new owner." and can dismiss it. A system notification still goes only to the owner (`apps/server/src/services/notifications/emitters/community-owner-replacement.ts`). "Keep ownership" still opens the page.

### 7.4 Tests

Follow `.claude/rules/testing.md`: the fewest that would catch a real failure.

| Step    | Unit                                                                                                            | Integration, through the real request chain                                                                                                                                                                                                                                                                                                                                                                                                                               | Browser                                                                                      |
| ------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 1       | The conformance suite: a backend without delete refuses it. Who gets which notice form. Which links are allowed | An agent, an API key and an approval token are refused delete. A delete reaches only the pinned address. Someone else's message stays, and the app says so                                                                                                                                                                                                                                                                                                                | `apps/e2e/tests/connections/community-member-conduct.spec.ts` gains delete and its confirm   |
| 2       | Loading one kind through another kind's path fails. The list of files that import the store is pinned           | Each runtime's file tools and shell are refused the store. A `file:` reference to it is refused. A planted value shows up in no turn environment, log line or export. Removing a connection removes its entries                                                                                                                                                                                                                                                           | None                                                                                         |
| 3       | T4's                                                                                                            | T4's five proofs                                                                                                                                                                                                                                                                                                                                                                                                                                                          | None                                                                                         |
| 4       | Each row of §3.2                                                                                                | T4b's eight proofs. An old connection has no `administer` after an upgrade and a restart. A pairing stopped halfway leaves the old connection working. A new pairing by another person, for another space or on another server never takes over the old connection. The credential is forgotten when the person stops being an owner or admin                                                                                                                             | One new spec, `community-manage.spec.ts`: first press, pair again, make an invite, revoke it |
| 5       | An admin sees no name field                                                                                     | A yes for one name does not allow another. A yes for one space does not allow a second space                                                                                                                                                                                                                                                                                                                                                                              | The step 4 spec gains a rules edit                                                           |
| 6       | The mute's times                                                                                                | An agent is refused. A yes to mute one person does not mute another                                                                                                                                                                                                                                                                                                                                                                                                       | The step 4 spec gains mute and unmute                                                        |
| 7 to 13 | Each new method in the conformance suite                                                                        | For each row: a role that may not is refused by the space, an agent is refused by this computer, and one space's credential does nothing on another. In groups 1, 2 and 5 the space refuses a stored credential that comes without the person's proof. In group 3 and C33 a credential approved before the new approval is refused. The space refuses a proof that is too old, used before, signed for another person, or made for another space, action, target or input | One path for each step, in the spec that already covers that screen                          |

Space server steps also add a test that one space can't reach another's data for every route they change.

**Each new capability also updates** the lists under `apps/server/src/services/core/capabilities/__tests__/`, `apps/server/src/routes/__tests__/mounted-ids/spaces.ts` and `apps/server/src/services/core/openapi/__tests__/operation-ids.snapshot.json`.

**Copy** passes `pnpm check:copy-length` and the vocab gate. Every new screen works on phone, tablet and desktop.

**For every step:** a changelog fragment, `meta/ROADMAP.md` kept true, and no public claim before the step is released. As each action works in the app, its "Manage on web" link goes in the same pull request.

## 8. When step 7.2 is done

1. Every row in §4.1, §4.2 and §4.3 works in the app, or Security has said in writing that it stays on the page, or its server doesn't take the DorkOS account.
2. The app links to a space's page only for the rows in §4.4 and those rulings.
3. Nothing in the app calls a space's page "settings on the web".

Step 7.5 of the programme needs this list to be true. It serves the same screens in the spaces-only build.

## 9. Questions, all answered

1. **Where is the credential store written down?** In §3.4, written by the architecture lead, who also builds it (build step 2).
2. **Where do the name, icon and rules go?** Right after T4b (build step 5), because they need no space server change. The architecture lead agreed.
3. **Which credential do a person's own report and ban screens use?** No stored credential. They use the person's proof, checked by the space: one for each act, and one to open the queue. The space then lets that person read the queue for 15 minutes. Reports marked illegal show a count and a link. Security decided.
4. **Does reading a list ask for Confirm it's you?** No. Every change asks. Opening a list doesn't. Security decided.
5. **Can an invite from the app name a channel?** Not in T4b. Build step 9 adds it, with channels.
6. **Do the big actions stay links until the space takes Confirm it's you?** Yes. The app never asks for a space server's password.
7. **Does joining finish in the app or on the page?** It starts in the app and finishes on the page, where the person signs in. F5's own spec can change that.
8. **Is a leaner first cut enough?** Steps 1 to 6 close 12 of the 47 gaps this spec builds. People are told what works after each step, and 7.2 isn't called done until §8 is true.
9. **May an agent manage a space?** Not through these buttons. This spec builds what a person does. What agents may do is set by their own permissions, in its own plan.

## 10. Risks

- **Most of it waits.** 35 of the 69 gaps wait for the opening. Step 7.5 waits with them.
- **Two asks in a row.** The first manage action means pairing again, and then Confirm it's you. The screen says what is coming. Pairing again happens once for each space, and once more after the opening, when the app gains the bundled new powers (§3.3).
- **Someone manages from two computers.** Each computer asks for its own manage credential. Ending one leaves the other.
- **The app and the page disagree.** The app shows what the space last said. After each change it reads the answer back and shows that.
- **A server that doesn't take the DorkOS account.** The rows that need the person's proof stay links there. §8 still holds, and the spaces-only build carries them.
- **Large files slow step 1 down.** Three of its files are over the limit and must be split first. If that makes the pull request too big, the split goes first, alone.
- **An older space server.** People run their own, and may not update. The app asks what a space offers, and falls back to "Do this on the space's page."

## 11. Not in this spec

- The design of T4 and T4b (the team spaces spec).
- What agents may do in a space. That has its own plan (DOR-5828).
- An agent deleting its own message. That would use the agent's own credential.
- Sharing the busiest screens (step 7.1), a second way to reach a space (7.3), the spaces-only build (7.4 and 7.5) and deleting the pages (7.6).
- Any host power in the app, or a host key on a person's computer.
- Deleting messages in the private space.
- Direct messages, waking agents and teammate spending. The app has these, and the pages don't.
- New powers for owners or admins. This moves what the pages do, and adds nothing.
- Team spaces that belong to organizations (step 6 of the programme).

## Related records

ADRs `261231-025238`, `261231-025236`, `261122-173853`, `261124-150519`, `261124-150515` and `261124-150516`. Specs `one-account-one-app` and `team-spaces-on-cloud` (§5.1 and §5.2).
