---
slug: sign-in-words
number: 261231-065720
created: 2026-12-30
status: draft
---

# Sign-in words

**Status:** Part built. The command names (PR 1) shipped in 0.169.0. The app (PR 2) and the guides (PR 3) are not built. Security and the designer read this spec on 2026-12-30, and their changes are in.
**What this is:** step 1 of [`one-account-one-app`](../one-account-one-app/02-specification.md). Every app screen, guide and command on the Mac side uses one set of names for sign-in things. The names come from §3 of that spec. If the two disagree, that spec wins.
**Closes:** DOR-3333 (password prompts must say which password). Its wording changes from "DorkOS password" to "Computer password".

"§n" is a section of this spec. "The Mac" means any computer that runs a person's DorkOS.

## 1. Goal

1. A person can always tell their DorkOS account from the password on their computer.
2. One thing has one name in the app, the guides and the command line.
3. Nothing works differently. Only words and command names change.

## 2. What was found

The words were read from the code at commit `816508546d` (version 0.168.0). A script matched each line to its file. A second pass by word search found more. The line-by-line list is [`inventory.md`](inventory.md), a working file. Where the inventory and this spec differ, this spec wins. The top of the inventory names the rows this spec replaced.

| Area                               | Lines to change or check |
| ---------------------------------- | ------------------------ |
| The computer's password            | 123                      |
| Devices, and where to do something | 65                       |
| The DorkOS account                 | 164                      |
| Reaching the Mac                   | 75                       |
| Keys                               | 65                       |
| Command line                       | 71                       |
| Account pages in `apps/site`       | 23                       |
| Second pass, all in the app        | 33                       |
| **Total**                          | **619**                  |

About 719 more lines in docs and guides use these words. Many mean something else and stay.

## 3. The names

| The thing                           | Old words                                                | The one name                                                                                             | Where it must not change                                                                                             |
| ----------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| The online account                  | DorkOS Publish account, DorkOS Cloud account             | **DorkOS account**                                                                                       | "DorkOS Cloud" as the service's name. Legal and pricing pages                                                        |
| Putting a Mac on the account        | Link, unlink, relink                                     | **Sign in**, **Sign out**                                                                                | Web links, share links, a chat linked to a channel, dev links for packages                                           |
| The computer                        | Instance, installation, this machine                     | **This Mac** at that computer, **your Mac** from any other device. "Computer" when it isn't a Mac (§4.3) | "Forget this install", which is about usage data                                                                     |
| The Mac's own password              | DorkOS password, owner account, owner login, local login | **Computer password**                                                                                    | Passwords for pages, Spaces and other services. "Owner" where it means the person                                    |
| Letting a phone or laptop in        | Signed-in devices, sign-in request                       | **Your devices**, **Approve a device**                                                                   | "Match code", until step 2 of the programme removes it                                                               |
| Proving who you are                 | Enter your password                                      | **Confirm it's you**                                                                                     | Already used today                                                                                                   |
| Your own copy in a browser          | Hub, DorkOS in the cloud                                 | **Your DorkOS on the web**                                                                               |                                                                                                                      |
| Computers added to it               | Linked computers, link code                              | **Your computers**, **Add**, **Remove**                                                                  |                                                                                                                      |
| Reaching the Mac from away          | Remote access, tunnel                                    | **Reach this Mac from anywhere**                                                                         | "ngrok" and its "auth token" are ngrok's own words                                                                   |
| A secret for a script or an app     | API key, personal API key, local MCP token               | **Key**                                                                                                  | Other services' API keys, bot tokens, AI usage tokens. "Program" stays the name of the thing that holds a key (§4.5) |
| The service that signs people in    | dorkos.ai, DorkOS cloud                                  | **The account site**                                                                                     |                                                                                                                      |
| An account on a server we don't run |                                                          | **An account on this server**                                                                            | Only frozen screens use it, so nothing changes in this step                                                          |

The names are written as seen at the Mac. §4.3 says when "this" becomes "your".

**Never changed by this step, whatever word they hold:**

- Code names, config keys (`auth.enabled`, `cloud.*`, `tunnel.*`), environment variables, flags, routes, problem codes, audit event names, and settings tab ids (`security`, `remote-access`), so old links keep working.
- The frozen Spaces code: `apps/client/src/space/`, `apps/server/src/services/spaces/` and `apps/space/`. These wait for the Community Space to open.
- Three places outside those folders that quote a frozen screen: `community-disconnect.ts`, `owner-notice.ts` (both in `apps/client/src/layers/entities/community/`) and `packages/shared/src/space-page/index.ts`.
- History: changelogs, blog posts, `specs/`, `decisions/`, `research/`, `plans/`.

## 4. Rules of use

### 4.1 Which sign-in

1. "Sign in to DorkOS" only ever means the DorkOS account.
2. A screen that guards a Mac says **Open**, not "Sign in": "Open DorkOS on your computer". This step shows no name there (§5, row 4).
3. Some server messages reach three kinds of people: at the Mac, on another device, and on their DorkOS on the web. Those can't say "computer password", because only some of those people have one to type. They say **Open DorkOS**, which leads each person to the right screen. Example: "Nothing was sent. Open DorkOS in your browser first."
4. Two reasons in `apps/server/src/routes/owner-factors.ts` (lines 179 and 253) name the DorkOS account but mean the Mac. They become "Add a passkey to your computer." and "Add an authenticator app to your computer."
5. Some messages need exact words. Line numbers are the inventory's.

| Where                                                | The words                                                                               |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `problem-codes/general.ts:15`                        | "Open DorkOS to continue."                                                              |
| The five lines that refuse deciding an approval      | "Open DorkOS to decide this"                                                            |
| `auth/index.ts:376`                                  | "This computer already has an owner."                                                   |
| `caller-authority.ts:152`, `tasks.ts:119` and `:235` | "Only a person in DorkOS can …". The check is for a person's sign-in, not for the owner |
| `host-guard.ts:67` and `:69`                         | They end "…, or turn on asking for the computer password on this computer."             |

6. In History, `auth-audit.ts:234` reads "Created the owner of this DorkOS", which is true on your DorkOS on the web too. The actor "Local MCP token" becomes "This computer's key", so the log still shows which key was used.

### 4.2 Explaining the computer password

People may take "computer password" for the one that unlocks their Mac. One line heads that off, 12 words:

> DorkOS’s own password for your computer, not the one that unlocks it.

- It shows under the field where the password is set (`OwnerSetupScreen`) and where a new device asks for it (`LoginScreen`). It always shows there. Nothing is stored to track a "first time".
- The other prompts stay short. After a wrong try they say: "That isn’t the computer password. It’s the one you set in DorkOS." (12 words)
- `LoginScreen` asks for an email and a password, and keeps one line for a wrong one of either: "That email or password didn’t match." It never says "That isn’t the computer password".
- The help for `dorkos computer password` says it once too.
- The email field where the password is set says: "You type it to open DorkOS on other devices. Nothing is sent now." The help for `--email` says: "Your email. You type it on other devices. Nothing is sent now."

### 4.3 "This Mac", "your Mac" or "computer"

- **Mac or computer** follows the computer that runs DorkOS, never the device in the person's hand. The app reads `platform` from its config: a value that starts with `darwin` says "Mac", anything else "computer". The existing `localDeviceNoun()` looks at the device in hand, so it is the wrong helper for this.
- **This or your** follows where the person is. "This Mac" shows only when the person is at that computer. On a phone or another laptop the same line says "your Mac": "Sign out of your Mac". PR 2 uses only what the app already knows to tell the two apart. If the app can't tell for sure, the line always says "your Mac". Show "this Mac" only when the config's `isLocalCaller` is exactly `true`. Don't use `useLocalCaller()` for this: it answers yes when it doesn't know.
- Before sign-in the platform isn't known. Those screens say "your computer".
- On your DorkOS on the web, the lines that stay true there say "your DorkOS". It isn't a computer of the person's.
- "The computer DorkOS runs on" becomes "your computer": "Change this at your computer."
- Server messages never say "Mac". Their text is printed into generated API files, which must come out the same on every platform. They can reach any device, so they say "your computer". The one exception is a refusal that someone other than the owner can see. It says "this computer" (§4.1, rule 5), because "your" would be untrue for them.
- A command's own messages say "this computer". A command runs at that computer, so "this" is always true there. The line in §4.2 keeps its words.

### 4.4 Writing

Every app line follows `writing-app-copy`: at most 15 words, no "we", no blame words, one next step.

### 4.5 Programs and keys

A program is a named thing with a level and a reach. Its key is the secret it holds. So the section stays **Programs**, and only the secret is called a key.

- About the program: "Make program", "No programs yet", "What this program may do".
- About its secret: "Show key", "Replace key".
- "API key", "personal API key" and "local MCP token" all become "key".
- Lines that send people to the password say "Settings → Security". Lines that send them to keys say "Settings → Security → Programs".

### 4.6 Old words still find things

The command palette keeps "remote access", "tunnel", "login" and "password" as search words, so people who know the old names still find these. A search word is never shown as a label.

## 5. The least-sure strings

| #   | String today                        | Pick                                                                             | Why                                                                                                                                                                                                                                                                                                                                                                       |
| --- | ----------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | "Login & security" tab              | **Security**                                                                     | It holds the password, the extra check, devices and keys. The name stays true on the web, where there is no computer password. "Your devices" stays free for the screen step 2 builds                                                                                                                                                                                     |
| 2   | "Remote access" tab                 | **Reach your computer**                                                          | The tab also holds the switch for the person's own network, so "from anywhere" would be untrue. The same tab opens on a phone, where "this computer" reads as the phone. "Your" is true everywhere, and one fixed label works on every platform. Inside it, the heading for the internet part is "Reach this Mac from anywhere", or "your Mac" from another device (§4.3) |
| 3   | "Sign out" of the Mac's own session | **Sign out of this Mac**, or **Sign out of your Mac** from another device (§4.3) | It names what is being left, so nobody takes it for the DorkOS account. On your DorkOS on the web the same row does sign out of the account, so there it stays "Sign out". The Security tab says it in two parts, to fit a phone: the label "Signed in to this Mac" and the button "Sign out", whose spoken name is still "Sign out of this Mac"                          |
| 4   | The Mac's name before sign-in       | **No name in this step:** "Open DorkOS on your computer"                         | Showing a name there would send something new, which is not a words change. Step 2 of the programme decides what shows there: the network switch names the computer, and a server's own address says "this computer"                                                                                                                                                      |

Two follow from these:

- "Signed-in devices" becomes "Your devices", as a section in the Security tab. "Sign out everywhere else" becomes "Sign out other devices". Step 2 moves both to their own screen.
- The lines about reaching the Mac from the internet name its web address. With the address off, the Mac may still be reachable on the person's own network, so "can't be reached" would say too much.

| State                           | The words                                                              |
| ------------------------------- | ---------------------------------------------------------------------- |
| On                              | "Reachable from anywhere"                                              |
| Off                             | "Your Mac’s web address is off"                                        |
| The toast when it is turned off | "Your Mac’s web address is off"                                        |
| Closed for now                  | "Your Mac’s web address is closed for now"                             |
| Needs attention                 | "Your Mac’s web address needs attention"                               |
| Command palette                 | "Turn on your Mac’s web address" and "Turn off your Mac’s web address" |

When it isn't a Mac, these say "your computer’s web address".

## 6. Commands

### 6.1 What exists, and the new names

| Today                         | What it does                                                                                                                                                       | New name                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| `dorkos auth enable`          | Asks for an email and a password. Creates the owner. Turns on "ask on this computer too". Refuses if there is an owner already. A running DorkOS must be restarted | `dorkos computer password set`   |
| `dorkos auth reset-password`  | Asks for a new password only. Ends every sign-in. Leaves "ask on this computer too" as it was. Refuses if there is no owner                                        | `dorkos computer password reset` |
| `dorkos cloud login [--name]` | Prints an address and a code, waits for a yes, and saves this computer's key. If already signed in, the new sign-in replaces the old                               | `dorkos sign-in [--name]`        |
| `dorkos cloud logout`         | Ends this computer's access and clears the saved key. Keeps the computer's name                                                                                    | `dorkos sign-out`                |
| `dorkos cloud status`         | Shows the account and this computer's name. Reads saved settings only                                                                                              | `dorkos sign-in --status`        |

All of them work with DorkOS closed. Flags keep their names, and so do exit codes and the order of piped input.

**Nothing starts by accident.** `sign-in --help`, `sign-in status` and any unknown word or flag never start a sign-in. `--status` only reads saved settings. `sign-out --help` doesn't sign out. Each has a test.

**A refusal never repeats what was typed.** An unknown word or flag gets "Unknown command." or "Unknown word or flag.", then the usage line. Both are fixed text, for the reason in §6.3: a password can be on that line. `computer password set` and `reset` follow the same rule when a flag is wrong.

`computer password reset` keeps the warnings it prints about open windows, keys and shell history.

### 6.2 Why `set` and `reset`, not one command

The programme names one command, `dorkos computer password`. Today there are two, and they do different things:

- One ends every sign-in and the other doesn't.
- One also changes a setting.
- Piped input differs. `enable` reads an email, then a password. `reset-password` reads a password only. One merged command would have to guess what a script's first line means.

So the two stay two, under the approved name. Both behaviors are kept as they are. `dorkos computer` and `dorkos computer password` with nothing after them print the help and exit 0, as `dorkos auth` does now.

**Which one a screen shows:**

| State of the computer                   | Command to show                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------- |
| No owner yet                            | `dorkos computer password set`                                                  |
| An owner, and the password is forgotten | `dorkos computer password reset`                                                |
| An owner who has no password            | `dorkos computer password reset`. `set` refuses here, because there is an owner |

The third row is why the refusal must not say "This computer already has a password". That can be untrue. It says: "This computer already has an owner. To choose a new password, run: dorkos computer password reset". The app's own message for this (`OwnerSetupScreen.tsx`) and the server's (`auth/index.ts`) also keep the word "owner". Only the command prints the reset command. The server's refusal can reach a stranger, so it stops after "This computer already has an owner."

### 6.3 The old names

Every old name keeps working as a hidden alias. It is left out of `--help`. It prints one line on stderr, then runs the same code:

> `dorkos auth reset-password` is now `dorkos computer password reset`.

- **The line is fixed text.** It never repeats what was typed, because `--password` can be on that line. A test checks that no password is printed.
- **An old name takes what it took before.** `dorkos cloud login` hands its flags to `dorkos sign-in`, so it also reads `--status`. `cloud logout` and `cloud status` read only `--help` or `-h` right after them, and still do. They ignore anything else.
- **Why keep them:** an older app, an old post or a container note still prints them, and one of them is how a person gets back in.
- **When they go:** 20 minor versions after they ship, the same window as upgrades. If they ship in 0.169, they go in 0.189.
- **What makes sure:** `AGENTS.md` sets the `@deprecated` rule for TypeScript exports, and command names have no written rule. Each alias therefore lives in a function tagged `@deprecated since 0.169, remove in 0.189` (use the real version). Lint and the release cut then refuse the version at which it is due.

`dorkos program list`, `dorkos browser login` and `--tunnel` keep their names.

## 7. Three pull requests

They land in this order. No file is in two of them, but for one line in each of two readmes (see PR 2).

### PR 1. The command line

- **Files:** `packages/cli/**`, `.env.example`, `README.md`, `scripts/release-qa/rows/rows.py`, `contributing/dependency-overrides.md`.
- **Callers of the old names, changed here:**
  - `rows.py` lines 579 to 581. It runs `auth enable` and looks for the words "Owner account created" in the output, so both must change together.
  - `dependency-overrides.md` lines 86, 118 and 121; `.env.example` lines 15 and 95; `README.md` line 136; the fix that `dorkos doctor` prints.
- **Callers left to PR 2 and PR 3:** the app, the server and the guides also change their labels, so each of those files waits for its own PR. The aliases keep every old name true until then.
- **New first words** `sign-in`, `sign-out` and `computer` join `knownCommands` in `cli.ts`. That file is 939 lines and may not grow, so the routing goes in its own file.
- **Don't name a settings tab.** The app's tabs change in PR 2. Command-line text says "in DorkOS Settings", which is true before and after.
- **Tests that pin strings:** `auth-commands`, `cloud-commands`, `doctor-checks`, `doctor`, `program`, `telemetry`, `api-client` and `init-wizard`. `cloud-dispatcher` and `unknown-command` cover the routing.
- **New test:** one table. Each old name reaches the same code as its new name, prints one line on stderr and nothing extra on stdout, and exits the same way. Piped input keeps its order. Two more tests: the alias line never prints a password (§6.3), and the cases in §6.1 never start a sign-in or a sign-out.
- **Who reads it:** the Security check that runs on every PR.
- **Done when:** all five new names work in a throwaway home from the built package; all five old names still do, each with its one line; `dorkos --help` shows only the new ones; the release check's owner row passes.

### PR 2. The app

- **Files:** `apps/client/src/**`, `apps/server/src/**`, `apps/desktop/**`, `packages/shared/**` and `apps/e2e/**`, without the frozen parts in §3; `meta/VOICE.md`; and the generated files `docs/api/**` (except `docs/api/index.mdx`, which is written by hand) and `packages/api-client/src/generated/**`.
- **Two readme lines:** `README.md` line 121 and `packages/cli/README.md` line 132 say "local MCP token" and name a settings tab. They quote the app, so they change here, with the app. PR 1 leaves those two lines alone.
- **Starts with** the second search in §8.
- **`meta/VOICE.md` goes here,** because the app's copy rules point to it. "Your own DorkOS in the cloud" becomes "your DorkOS on the web", in the names table and in the row for "hub".
- **DOR-3333:** every "DorkOS password" goes in this PR. There are 15 places outside tests, in the client's Confirm it's you windows, the Mac app's own window, the server and the shared problem codes.
- **Checks and tests that change with it:**

| Check               | What to do                                                                                                                                                                         |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Copy length         | `pnpm check:copy-length`. It reads the client only, so count server and desktop lines by hand                                                                                      |
| Vocab gate          | `pnpm check:vocab-gate`. If a new line trips it, reword the line. This PR adds no allowlist entry, unless the gate reads the search words in §4.6. Those then get one scoped entry |
| Unit tests on copy  | About 266 test files hold one of the strings, many only as a fixture. Most are in the client's `auth`, `settings`, `cloud-link`, `connections` and `web-access` features           |
| Server snapshot     | `apps/server/src/routes/__tests__/__snapshots__/settings-door-bars.json`                                                                                                           |
| Browser specs       | `pnpm check:copy-spec-drift` names them. Start with `apps/e2e/pages/AuthPage.ts` and `tests/settings/auth-login.spec.ts`                                                           |
| Generated API files | `pnpm docs:export-api`. Error titles are printed into them. `security-schemes.ts` names an old command                                                                             |
| Screenshot registry | `apps/e2e/capture/surfaces-desktop.ts` clicks a button named "Link this computer". `accounts-pending` and `accounts-linked` in `shots.ts` show the account tab                     |
| Dev Playground      | Showcases in `apps/client/src/dev/` repeat old headings                                                                                                                            |

- **Who reads it:** the designer, for every changed screen at 390 and desktop width, in light and dark, with the Security tab opened from a phone. The Security check that runs on every PR covers the rest.
- **If it is too big to review,** cut it into a stack of two: password and devices first, then account, reaching the Mac and keys. They share files, so never side by side.
- **Files step 2 will redesign:** `NetworkSignInScreen`, `NetworkSignInRequests`, `OwnerFactorsSection` and `SignedInDevicesSection`. Change only their words.
- **Done when:** the §8 search finds only the kinds of line the "stays" list in the PR body names, such as comments, code names and logs; "Sign in to DorkOS" appears only where it means the account; the designer has seen each changed screen, as listed under "Who reads it"; no route, id, key or problem code moved.

### PR 3. Guides and site pages

- **Files:** `docs/**` (except the generated API pages), `docs/api/index.mdx`, `contributing/**` (except `dependency-overrides.md`), the account pages in `apps/site`, the two account screenshots, `scripts/vocab-gate/**` and `scripts/check-vocab-gate.ts`.
- **Stacked on PR 2,** because the guides quote its labels.
- **The heaviest pages:** `tunnel-setup`, `securing-your-instance`, `threat-model`, `configuration`, `cli-usage` and `docs/account/index`. Page addresses stay.
- **In `contributing/`,** change only screen names, settings paths and command names. `configuration.md` line 1883 names `dorkos cloud link`, which is not a command. It becomes `dorkos sign-in`.
- **`docs/guides/cli-usage.mdx` line 516** quotes what a command says when it has no key. PR 1 changes that line to "asks for a password, so commands need a key", and the guide follows here.
- **The guide for getting back in adds one line:** "On an older version, use `dorkos auth reset-password`."
- **The guard comes last.** A new vocab-gate wave bans "DorkOS password", "owner account", "owner login", "personal API key", "local MCP token", "Publish account" and "Login & security". The frozen Spaces folders get allowlist entries that name this spec. The gate checks docs only for listed waves, so the new one joins `MDX_SCANNED_WAVES`. It does not read `packages/cli`, `packages/shared` or `apps/desktop`, so the §8 search covers those.
- **Tests:** `InstanceRegistry.test.tsx` and `instance-descriptor.test.ts` in `apps/site`, and the vocab gate's own tests.
- **Who reads it:** the designer, for the two new screenshots and the site's account pages.
- **Done when:** every quoted label matches the app; every command shown runs; the new wave passes; no guide claims a step of the programme that isn't built.

## 8. The second search

The last pass found 33 lines the first one missed. PR 2 starts by searching again, and PR 1 and PR 3 end with the same search on their own files.

Run each with `git grep -niE '<terms>' -- <folders>`, leaving out tests, the frozen folders and `{@link`. The terms use no `\b`, which `git grep -E` does not read on a Mac.

| Set          | Terms                                                                                                                                                                                                                                                                        |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Password     | `DorkOS password\|owner account\|owner login\|your password\|has no password\|login is\|(needs\|requires?\|turn on\|enable) (a )?login\|local login\|login & security`                                                                                                       |
| Place        | `the computer (DorkOS\|it) runs on\|(computer\|machine) running DorkOS\|signed-in device\|sign-in request\|sign(ed)? in to DorkOS\|this machine`                                                                                                                             |
| Account      | `(un\|re-?)?link(ed\|ing)? (this\|that\|your\|my\|a\|the\|to\|it\|again\|account\|code\|request\|computer)\|(is\|isn.{1,3}t\|not\|already\|no longer\|was) (un)?linked\|linked computer\|linked\. send\|link (dorkos credits\|usage data)\|when you linked\|unlink and stop` |
| The web copy | `(your\|its\|this\|that\|another) hub\|DorkOS in the cloud\|Publish account\|(this\|that\|DorkOS) (instance\|installation)`                                                                                                                                                  |
| Reach        | `remote access\|tunnel\|exposing DorkOS\|exposes DorkOS\|managed access`                                                                                                                                                                                                     |
| Keys         | `API keys?\|MCP token\|local token\|(your\|the\|no\|make\|save\|this) programs?`                                                                                                                                                                                             |
| Commands     | `dorkos (auth\|cloud)\|auth (enable\|reset-password)\|cloud (login\|logout\|link\|status)\|['"](auth\|cloud)['"],`                                                                                                                                                           |

In the table `\|` stands for a plain `|`.

Two kinds of line hide from any word search:

- **Sentences built from parts.** Look for shared pieces such as `ON_THE_COMPUTER`, `WRITE_SUBJECT`, `SUBJECT` and `RESET_PASSWORD_COMMAND`, then read each sentence they make.
- **Sentences split over two lines in JSX.** In the `ui/` folders of `auth`, `cloud-link`, `settings` and `web-access`, search for the single words `login`, `linked`, `hub`, `token`, `program` and `tunnel`.

## 9. What this step does not do

- No behavior change. No command does more or less than it does today. `set` and `reset` keep the two behaviors apart (§6.2). The aliases add one line of text.
- Step 2 of the programme later changes what the reset does. The alias follows, because it runs the same code.
- No new screens, no moved settings, and no new data on any screen.
- No Spaces screens and no space server messages.
- No change to what the computer password protects, or when it is asked for.
- No rename of code, config or routes.
- No privacy, terms or pricing pages. Their owners change those.
- No capability titles or descriptions. Agents and the API reference read them. Some titles do reach a screen: the Permissions page and approval cards print them. PR 2 lists the ones it finds and leaves them as they are. A later PR changes them, once the designer and Security have read the new ones.

## 10. Questions, all answered

1. **Is "Security" right for the "Login & security" tab?** Yes. The designer agreed.
2. **What replaces the "Remote access" tab name?** "Reach your computer" (§5, row 2). The designer's pick.
3. **Do two subcommands, `set` and `reset`, fit the approved name `dorkos computer password`?** Yes. Security agreed.
4. **The programme names no command for signing out or for status.** They are `dorkos sign-out` and `dorkos sign-in --status`.
5. **What does a message say when it can reach people with and without a computer password?** "Open DorkOS", with the exact words in §4.1. Security agreed.
6. **Setting a computer password still asks for an email.** The field stays, because removing it would be a behavior change. Its line changes (§4.2).
7. **May the Mac's name show before sign-in?** Decided in step 2: the network switch names the computer; a server's own address says "this computer". This step shows no name.
8. **Do lines about the service itself, such as "DorkOS Cloud could not start setup", change to "the account site"?** No. They are about the service behind the web address, not about signing in.
