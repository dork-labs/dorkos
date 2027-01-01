---
slug: approve-devices-at-the-mac
number: 261231-041237
created: 2026-12-30
status: draft
---

# Approve a device at the Mac

**Status:** Draft. Planned, not built. Security read the first draft on 2026-12-30 and asked for changes. They are all in this version.
**What this is:** step 2 of [`one-account-one-app`](../one-account-one-app/02-specification.md), and part one of ADR [`261231-025237`](../../decisions/261231-025237-the-account-says-who-the-mac-says-yes-once.md). Where this spec and the record disagree, the record wins.
**Amends when it ships:** rule 10 of ADR [`261015-125850`](../../decisions/261015-125850-this-computer-and-other-devices.md) ("the trusted screen shows a matching number"), and the exposure rule of ADR [`0320`](../../decisions/0320-optional-local-login-required-on-exposure.md).
**Builds on:** DOR-2970, DOR-5355, DOR-5356, DOR-2931, DOR-3234.
**Settles:** M3, C9, R1 and R2 of the programme spec, §5. It adds one condition of its own, M5 (§7.1), which build step 6 must meet.

"§n" is a section of this spec. "Mac" means any computer that runs a person's DorkOS. "The owner" is the person whose DorkOS it is.

## 1. Goal

1. A new phone or laptop shows one code. The owner types it at the Mac and touches the sensor. The device is in.
2. The Mac app does the whole job. No second browser and no second code.
3. It needs no DorkOS account and no internet.
4. One screen, "Your devices", lists every device that can reach the Mac.

## 2. What exists

| Piece                      | Where                                                                                                                                                             | What it does                                                                                                                                                                                                                 |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The network code           | `apps/server/src/services/core/auth/sessions/network-sign-in-requests.ts`                                                                                         | A device on the network asks and shows a 4-character match code. The owner compares it at the Mac and approves. The Mac then shows a 6-character code, and the person types that on the device. Requests are kept in memory. |
| The device's two calls     | `apps/server/src/http/sign-in/network-sign-in.ts`                                                                                                                 | `POST /api/network-sign-in/start` and `/finish`. They answer only on the network listener.                                                                                                                                   |
| The owner's answer         | `apps/server/src/routes/devices.ts`                                                                                                                               | Lists waiting requests, takes the decision, lists sign-ins and ends them. A decision is taken only from the owner's own session at the computer.                                                                             |
| The passkey check          | `apps/server/src/services/core/auth/factors/owner-passkeys.ts`, `apps/server/src/http/sign-in/passkey-check.ts`                                                   | Makes and checks passkeys. Each check covers one action, once, for two minutes.                                                                                                                                              |
| Confirm it's you           | `apps/server/src/services/core/auth/step-up/`, `apps/desktop/src/main/step-up/`                                                                                   | Holds one action until the owner types the computer password. The Mac app uses its own small window.                                                                                                                         |
| Which way in               | `apps/server/src/services/core/auth/sessions/session-route.ts`                                                                                                    | Binds each sign-in to the route that made it, and sets how long it lasts.                                                                                                                                                    |
| The lower network level    | `apps/server/src/services/core/auth/sessions/network-level.ts`                                                                                                    | What a device on the network may do.                                                                                                                                                                                         |
| The rule for opening up    | `apps/server/src/services/core/auth/exposure-guard.ts`                                                                                                            | Needs an owner account before the Mac is reachable from anywhere else.                                                                                                                                                       |
| The code for a first owner | `apps/server/src/services/core/auth/setup-code.ts`                                                                                                                | Prints a one-time code where DorkOS runs.                                                                                                                                                                                    |
| The audit trail            | `apps/server/src/services/core/auth/auth-audit.ts`, writing through `apps/server/src/services/record/audit/audit-trail.ts`                                        | Records sign-ins, sign-outs and approvals.                                                                                                                                                                                   |
| The screens                | `NetworkSignInScreen.tsx`, `NetworkSignInRequests.tsx`, `SignedInDevicesSection.tsx` and `OwnerFactorsSection.tsx`, in `apps/client/src/layers/features/auth/ui/` | The device's screen, the owner's cards, the list of sign-ins, and the owner's passkeys and authenticator apps.                                                                                                               |

The Mac app has no Touch ID code. When a device asks, its card offers "Open in browser", and the owner approves there with a passkey made in Safari or Chrome.

## 3. The shape

```
New device                         The Mac
----------                         -------
Open the Mac's address
Press "Show a code"
Shows 4F9 K2M          ------->    Owner opens Your devices
                                   Types 4F9 K2M
                                   Sees which device it is
                                   Approves with Touch ID
Opens DorkOS           <-------    The device is on the list
```

Four rules hold it together.

1. **The code picks the request.** The Mac approves only the request whose device shows the code the owner typed (M3).
2. **The passkey or the password is the yes.** The code alone approves nothing.
3. **The yes is given at the computer.** Never from another device, and never from a DorkOS account.
4. **The server decides everything.** The app sends a code and a proof. The server finds the request, checks the proof and makes the sign-in.

### 3.1 How long a yes lasts in this part

A yes lasts as long as the sign-in it makes. On a plain network address that is 7 days at most, and it ends after 12 hours unused, as today. After that the device shows a new code.

Coming back without another trip to the Mac needs a passkey on the device, and passkeys work only on an encrypted address. That is M4, in step 4 of the programme. Copy must not promise "once" before then. The device's screen says how long it lasts.

### 3.2 Which ways in use it

| Way in                                                                          | In this part                                                                    |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Your network (the "Let devices on my network in" switch, on a Mac)              | The code, then a yes at the Mac                                                 |
| A server that listens on its own address (`DORKOS_HOST`, or a container's port) | The computer password as today, or a code (build step 6)                        |
| From the internet (the tunnel)                                                  | The computer password, and the authenticator code where one is set up, as today |
| The Mac itself                                                                  | Opens with nothing to do, as today                                              |

## 4. The flow, screen by screen

"Maya's MacBook" stands for the computer's name. Every line is at most 15 words. The words follow §3 of the programme spec: Computer password, Your devices, Approve a device.

### 4.1 On the new device

| Screen             | Title                                    | Body                                                                                                                                          | Buttons     |
| ------------------ | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Start              | Open Maya's MacBook                      | Get a code, then type it on that computer.                                                                                                    | Show a code |
| Waiting            | Type this code on Maya's MacBook         | **4F9 K2M**<br>In DorkOS there, open Settings, then Your devices.<br>This code works for 5 minutes.                                           | Cancel      |
| Not allowed        | Maya's MacBook didn't let this device in | Try again in 15 minutes.                                                                                                                      | none        |
| Code ended         | That code ended                          | Get a new one to try again.                                                                                                                   | Show a code |
| Too many asking    | Too many devices are asking              | Try again in a few minutes.                                                                                                                   | Show a code |
| In, the first time | You're in                                | You can chat, read and deny requests here for 7 days.<br>After 12 hours unused, it asks for a code again.<br>This connection isn't encrypted. | Done        |

- The device shows one code and has no code field. There is nothing to type on it, except on a server with no screen (§6.3).
- Opening the page asks for nothing. A request starts only when the person presses "Show a code".
- The page asks the server every 2 seconds whether it is in. A phone that slept while its owner walked to the Mac carries on when it wakes.
- On your network the first screen names the computer, with the name the Mac already announces there. On a server's own address, which may face the internet, it says "this computer" until the device is in.
- On a server's own address the "Not allowed" screen offers **Show a code** at once, with no wait (§5.2).

### 4.2 At the Mac

The owner opens **Settings, Your devices** and presses **Approve a device**.

| Screen           | Title                | Body                                                                                                                                                                                      | Buttons                            |
| ---------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Type the code    | Approve a device     | Type the code from the device in your hand. Never one somebody sent you.<br>Field: Code                                                                                                   | Find device, Cancel                |
| Check the device | Let this device in?  | Safari on iPhone<br>192.168.1.24 · asked just now<br>Field: Name ("Safari on iPhone" is filled in)<br>It can chat, read and deny requests for 7 days.<br>This connection isn't encrypted. | Approve with Touch ID, Don't allow |
| Touch ID         | The Mac's own prompt | DorkOS is trying to confirm it's you                                                                                                                                                      | Shown by macOS                     |
| Done             | none                 | The sheet closes and the new row is on the list.                                                                                                                                          | none                               |

What the owner reads when something doesn't work:

| When                              | Words                                                                                  |
| --------------------------------- | -------------------------------------------------------------------------------------- |
| No waiting device shows that code | No device is showing that code. Check it and try again.                                |
| Five wrong codes                  | Too many wrong codes. Try again in 5 minutes.                                          |
| The request ended first           | That code ended. Get a new one on the device.                                          |
| Touch ID was canceled             | Touch ID was canceled. Nothing changed.                                                |
| No passkey for this computer yet  | Set up Touch ID to approve devices.<br>Buttons: Set up Touch ID, Use computer password |
| Touch ID can't be used here       | Buttons: Use a passkey, Use computer password                                          |

- **Name.** The filled-in name comes from the device's browser. It is a label and never a check. The owner can change it. 60 characters at most.
- **Don't allow** needs no code and no Touch ID, because it only takes a chance away.
- Devices that are waiting also show on Your devices, by name, each with **Don't allow**. The code is never shown there, so the owner must read it from the device in their hand. The name and address on a waiting row are the server's own reading of the device, never text the device chose.
- A waiting device raises no system notification. The owner is the one who starts this.
- Neither "Approve with Touch ID" nor "Use computer password" is focused when the sheet opens.
- Every state change is read out by a screen reader. All of it works at phone, tablet and desktop width.

### 4.3 The first time: Set up Touch ID

1. The owner presses **Set up Touch ID**.
2. Confirm it's you asks for the computer password, as it does today for adding a passkey.
3. macOS asks for a finger. The server checks the new passkey and stores it.
4. The sheet goes back to the device that is waiting.

An owner who already has a passkey for this computer, made in Safari or Chrome, uses that passkey once to add Touch ID. That keeps today's rule that a second passkey needs a check with the first. That passkey lives in the other browser, so the app says "Finish in your browser" and opens Your devices there. It never falls back to the computer password alone (decision 6 in §13). An owner who has lost every passkey for this computer uses the terminal command (§9.1).

## 5. One code, typed at the Mac (M3)

### 5.1 What changes in the network code

The direction turns around. There is one code instead of two, and it moves from the device to the Mac.

|                                | Today                                        | This spec                                       |
| ------------------------------ | -------------------------------------------- | ----------------------------------------------- |
| Codes                          | A match code to compare, then a code to type | One code                                        |
| Where the person types         | On the device                                | At the Mac                                      |
| How the owner picks the device | Compares two codes by eye                    | Types the code, and the server finds the device |
| What signs the device in       | The typed code                               | The secret only that device holds, after a yes  |

This replaces "the trusted screen shows a matching number" in rule 10 of ADR `261015-125850`. The rest of rule 10 stands: a person session at the computer, a code that works once and lasts 5 minutes, limits on asking, and one approval for each address.

The old flow goes in the same change. There is no period with both. `network-sign-in-requests.ts` keeps its request store, its caps and its separate secret for each device.

### 5.2 The limits

"As today" means the value already in `network-sign-in-requests.ts`. "On your network" means the network switch on a Mac. A server's own address has its own rules, below the table.

| Limit                                  | Value                                                                                                                   |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Code length                            | 6 characters, shown as two groups of three                                                                              |
| Alphabet                               | 31 characters: A to Z and 2 to 9, without I, L, O, 0 and 1 (as today). About 29 bits                                    |
| Two open requests with one code        | Never. The server draws again                                                                                           |
| How long a request lives               | 5 minutes (as today)                                                                                                    |
| Open requests at once                  | 5 for the computer. On your network, also 1 for each address (as today)                                                 |
| New requests from one address          | On your network, 5 in 15 minutes (as today)                                                                             |
| Wrong codes typed at the Mac           | 5 in 10 minutes, then typing waits 5 minutes. A wrong code or a wrong id counts at Find and at Approve                  |
| A device that was not allowed          | On your network it waits 15 minutes. After a second refusal within 24 hours, 1 hour each time                           |
| Time to collect a yes                  | 2 minutes after the yes, once. This may run past the request's 5 minutes                                                |
| How often a device may ask if it is in | 60 times a minute for each request. Asks whose secret matches no request: 60 a minute for each address, on every way in |

- With 5 requests open, one mistyped code has about a 1 in 220 million chance of naming another device.
- The wait after wrong codes stops only the typing. Refusing and removing devices still work.
- On your network a refused device is known by the address it asked from. **Approve a device** has a line, "Waiting to try again", with an **Ask again now** button that ends the wait.
- **On a server's own address no request is limited by address.** Behind a container or a proxy every visitor can look like one address. So there the only cap on requests is 5 open in all. A new request never replaces another one. A refusal ends only that request, and nothing waits afterwards.
- **The cap on asks that match nothing is the one thing counted by address everywhere.** The secret is matched first, so a device with a real request is never held back by it.
- Limits and requests stay in memory. A restart clears them, and any open code ends.

### 5.3 What the server checks, in order

1. **Start.** The request comes from one of the server's own pages, on the network switch or a server's own address. A start is never taken on the tunnel, managed access, the relay, a hub or an agent computer. The limits allow it. The server makes a secret for the device (256 bits, kept as a hash), the code, and a separate id for the Mac.
2. **Find.** The caller is the owner, in a session at this computer. The code matches one open request. The answer is the device's name, address and time, and the request's id.
3. **Approve.** The caller is the same as in 2. The body carries the request's id **and** the code, and both must name the same open request. A wrong code or a wrong id here counts toward the wrong-code limit. Then comes the proof (§6), bound to that one request.
4. **Collect.** The device sends its secret on the same route it asked on. The server makes the sign-in, stamps its route, its limits and its approval, and forgets the request.

A refusal at step 4 says "not allowed", "ended" or "not yet", and only to the holder of that request's secret.

## 6. What counts as a yes

### 6.1 Touch ID must be a passkey the server checks (R1)

A bare fingerprint prompt tells only the app. A passkey answer is signed, and the server checks the signature, so that is what counts.

**The address.** The Mac app's window is the server's own page, at `http://localhost:<port>` (`apps/desktop/src/shared/server-address.ts`). A passkey belongs to a host name, which WebAuthn calls the relying party id. Here it is `localhost`, with no port. `owner-passkeys.ts` already does this:

- it takes the host name from a fixed list of the server's own addresses, never from the request;
- it checks the full address of the page, port included, on every use;
- it asks for the person to be verified each time, and refuses a counter that went back;
- it uses up each check on first use, and ties it to one action and one sign-in.

So the server's rules need no change for `localhost`, and a passkey should keep working when the app starts on another port. The test below proves it or not.

**Where it runs.** The passkey call runs in the app's own page. A mini app's screens run in sandboxed frames with no address of their own, so no outside code shares that page, and each check is bound to one request. The "Confirm it's you" window loads a local file, so it is not at `localhost` and can't use this passkey.

**The Mac's login password.** If the macOS prompt offers the Mac's login password in place of a finger, the answer still counts. The passkey standard treats it as verifying the person.

### 6.2 The test that comes first

Electron 42, which the app ships, has `app.configureWebAuthn({ touchID: { keychainAccessGroup } })`. Its documentation says the passkey stays on that Mac, is not synced through iCloud, and needs a Mac with a Secure Enclave. It also needs a signing permission, `keychain-access-groups`, that `apps/desktop/build/entitlements.mac.plist` does not have today, and an Apple provisioning profile to go with it. Nobody has yet shown that it works on our `localhost` page.

One signed test build answers these. Security read the test plan, and its conditions are part of it:

- **Where it runs.** The build is made and signed in CI, never published, with updates off. A person runs it by hand under a separate macOS user, or on a second Mac, with its own finger set up, its own data folder and made-up data. It never runs in anyone's everyday session. CI machines have no Touch ID sensor, so rows 2 to 8 need a finger on a real one.
- **Only the main program gets the permission.** `electron-builder.yml` gives helpers the same permissions file as the app (`entitlementsInherit`). The test build splits that into two files, so helpers and bundled tools don't get the new permission. The group is one exact name ending in `.webauthn`, with no wildcard, and is used for nothing else.
- **What the permission opens.** One named Keychain group, for programs signed by our team with that permission. It gives no access to the person's other passwords.
- **The Apple profile.** The test writes down when the provisioning profile expires and what the app does then.

| #   | Question                                                                                                                                                                               | Pass                                                                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 1   | Does the signed and notarized app open with the new permission?                                                                                                                        | It opens on a Mac that never ran it                                                       |
| 2   | Can the window make a passkey for `localhost`?                                                                                                                                         | `finishAddingPasskey` accepts it, with the person verified                                |
| 3   | Can it use that passkey?                                                                                                                                                               | `finishPasskeyCheck` accepts it, twice in a row                                           |
| 4   | Does it last?                                                                                                                                                                          | It works after a restart, after an app update, and on another port                        |
| 5   | Who else can reach it? Four checks: (a) a page in the built-in browser, (b) a page there on `localhost` at another port, (c) a local site framed in the canvas, (d) a mini app's frame | None can use the app's passkey, or the server refuses what it signed                      |
| 6   | What if there is no sensor right now (lid shut, no finger set up)?                                                                                                                     | The page learns this in 2 seconds and shows the other choices                             |
| 7   | What if the owner also has a Safari or Chrome passkey for `localhost`?                                                                                                                 | The app uses its own, or says it has none                                                 |
| 8   | Does the macOS prompt offer the Mac's login password?                                                                                                                                  | Written down (decision 2 in §13)                                                          |
| 9   | Which programs in the package carry the permission?                                                                                                                                    | Reading every program's signature shows only the main one does                            |
| 10  | Does anything prompt by itself?                                                                                                                                                        | Start, sit idle, restart and update with nobody approving: no Keychain or Touch ID prompt |
| 11  | Is running as plain Node turned off in the build that has the permission?                                                                                                              | Reading the program's switches shows `runAsNode` is off                                   |

**If 1, 2, 3, 5, 9, 10 or 11 fails, Touch ID is dropped from this part.** Everything else ships with §6.3. If 4, 6, 7 or 8 surprises us, this spec changes before build step 3.

**Touch ID waits for DOR-3358,** which turns `runAsNode` off in the app's program. Security ruled on this on 2026-12-31. Four rules hold for every release:

1. No release ever has both the Keychain group and `runAsNode` on. DOR-3358 ships before the group, or in the same release.
2. A release check refuses that pair. It also refuses the group on any program but the main one. `apps/desktop/scripts/smoke-fuses.ts` already reads the switches.
3. Helpers never get the group. The server runs in a helper, so its extensions stay outside it.
4. The real app never stores anything in its default Keychain group.

### 6.3 The fallback table (R1, R2)

| Where DorkOS runs                                               | First choice                                 | Then                                            |
| --------------------------------------------------------------- | -------------------------------------------- | ----------------------------------------------- |
| Mac app, Touch ID works                                         | Touch ID                                     | Computer password                               |
| Mac app, no sensor (a Mac mini, a shut lid), or no Touch ID yet | A passkey used in a browser at that computer | Computer password                               |
| Installed from the command line, with a screen                  | A passkey used in a browser at that computer | Computer password                               |
| Windows app                                                     | A passkey used in a browser at that computer | Computer password                               |
| A server with no screen (a container, or Linux with no desktop) | A printed one-time code                      | Computer password, typed on the device as today |

**A passkey in a browser at that computer** works today. It stays, and moves into the new sheet.

**The computer password** goes through Confirm it's you as a new held action, `device.approve`. The sentence is the server's: "Let Safari on iPhone reach Maya's MacBook." It is made from the server's own browser label and the device's address, never from the name typed in the sheet. It takes 5 wrong tries and lasts 2 minutes, like every other held action. The held action checks again that the request is still open before it approves. The code never goes in the held action's audit text. On a Mac whose Touch ID works, the computer password is still a choice (decision 2 in §13).

**The printed code** (R2) turns the typing around, because there is no screen to type at:

1. The waiting device shows **No screen on that computer? Print a code there**. The server offers this only when it runs in a container, or on Linux with no display, and only on the network switch or a server's own address. It is never offered or taken on the tunnel, managed access, the relay, a hub or an agent computer. The Mac and Windows apps never offer it.
2. Pressing it prints one code where DorkOS runs: in the terminal, or in the container's log. The same text goes in a file only the owner of the data folder can read. When the output is neither a terminal nor a container's log (Linux run as a service), only the file's location is printed, as the setup code does. The print names the waiting device with the server's own browser label, never raw text from the device, and shows that device's own code, so the reader can match them.
3. The person types the printed code on that device, and it is in.

Rules for a printed code:

- Made only when asked for. Never at start (R2).
- Works once, for ten minutes, for the one device that asked (R2). That request lives ten minutes too.
- 10 characters, about 50 bits, in the same form as the setup code.
- One at a time. At most 3 prints an hour.
- 5 wrong tries end the request.
- It is written by the same careful path as the setup code, never through the logger.
- The sign-in it makes follows §7.1: the lower level, always.

## 7. What stays

1. **A sign-in belongs to its route** (rule 5 of ADR `261015-125850`). One phone on two addresses is two devices here, with two approvals.
2. **A plain network address keeps the lower level and 7 days** (rule 6). The level belongs to the sign-in, so an approval gives the same level on every unencrypted address. An approval never raises it. §7.1 says how.
3. **Adding a device needs a session at the computer** (rules 8 and 10). Approve, name and find all use the bar in `devices.ts` that approving has today: the owner, signed in, at this computer by the request classifier's own answer. The printed code is the one exception, and only for a server with no screen.
4. **A device approved on the network can't manage others.** It can't find, approve, name or remove devices. It can only sign itself out.
5. **From the internet, the computer password stays** (ADR `0320`), with the authenticator code where one is set up.
6. **At the desk, nothing changes.** "Ask for a password on this computer too" works as it does now.
7. **"Run agents from this device"** stays a separate switch on each network device. It is off for every new one.

### 7.1 The level follows the sign-in (M5)

This is Security's condition for build step 6, where the code flow first runs on a server's own address.

- **One function decides the level.** A request gets the lower level when either is true: it came in on the network switch, or its sign-in was made by an approval (§9). The first half covers requests with no approval record: a sign-in made before the upgrade, an API key, and a request with no sign-in. Everything that asks "is this from the network?" or "is this at this computer?" reads that one function.
- **The order.** The level check runs before the sign-in is read, over HTTP and over WebSocket. Step 6 settles how the check learns of the approval, in the same change.
- **A sign-in made by an approval is never "at this computer".** That holds for all three kinds: a passkey, the computer password and a printed code.
- **On a server's own address an approved sign-in always gets the lower level,** even behind an `https` proxy. The server can't check a proxy's word about the connection.
- The lower level means all of it: chat, read and deny; 7 days; 12 hours unused; the cap on agent turns; and no terminal, file writes, API keys, front-door settings or yes to an agent's request.
- **Test:** through the real request chain, a printed-code sign-in on a container's port is refused the terminal, file writes, API keys, front-door settings and a yes to an approval, over HTTP, `/invoke` and WebSocket.

## 8. Your devices

One screen replaces the "Remote access" tab and the "Signed-in devices" list. There are never two lists.

**What it shows, top to bottom:**

1. **This Mac.** "Always open here."
2. **Approve a device**, and any device that is waiting.
3. **The devices**, most recently used first.
4. **Let devices on my network in**, with the address and the picture to scan.
5. **Reach this Mac from anywhere.** The person's own tunnel sits under Advanced.
6. **How you approve.** Touch ID, or the passkeys made in a browser at this computer, with Add and Remove.

**What a row shows and does:**

| Device                       | Line under the name                                    | What you can do                             |
| ---------------------------- | ------------------------------------------------------ | ------------------------------------------- |
| Approved on the network      | Your network · Not encrypted · Ends in 5 days          | Rename, Remove, Run agents from this device |
| Approved with a printed code | Printed code · Not encrypted · Ends in 5 days          | Rename, Remove                              |
| Signed in from anywhere      | From anywhere · Computer password · Last active 5m ago | Rename, Remove                              |

These buttons work at the Mac. Remove also works for the owner signed in over an encrypted connection.

- **Remove** ends the device's access and closes everything it has open. It works with no internet. It keeps Confirm it's you, as signing out another device has today. An owner who loses a phone while away can still cut it off.
- **Remove all other devices** takes the place of "Sign out everywhere else".
- **On a network device** the screen is read-only, except for signing itself out. It says "Change this on Maya's MacBook."
- **On a server with no screen** the owner signed in with the computer password can rename and remove, as today.
- **Sign-ins made before the upgrade** stay, and end when they would have. Their rows have no approval line.
- Authenticator apps stay in Login & security. They prove a sign-in from away, and are not devices.

**How it fits the open tickets:**

| Ticket   | What it keeps                                                  | What this spec settles                                            |
| -------- | -------------------------------------------------------------- | ----------------------------------------------------------------- |
| DOR-2970 | The parent                                                     | The scope of "Your devices" on a Mac                              |
| DOR-5355 | Builds the screen: its place in Settings, and items 1, 4 and 5 | The rows, their buttons and "Approve a device"                    |
| DOR-5356 | Ties network access to one remembered network                  | Nothing. Its line is item 4                                       |
| DOR-2931 | Scan to open, and encryption on your own network               | The scanned picture holds the address only, never a code or a yes |

If DOR-5355 has not landed when build step 5 starts, that step makes the screen, and DOR-5355 fills in items 4 and 5.

## 9. Data

**Side:** computer side. A device's way in to this computer is execution state of this computer (`AGENTS.md`, "One space model"). It stays in the local database, is never synced, and is never sent to a DorkOS account or a space.

**Waiting requests** stay in memory, as today.

**An approved device is its sign-in.** In this part a yes lasts exactly as long as the sign-in it made (§3.1). So it is five new columns on the local `session` table (`packages/db/src/schema/auth.ts`), beside `route` and `networkAgentTurnsAt`. No second table can then disagree with the first.

| Column               | What it holds                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------- |
| `device_id`          | A random id for the device. Stable across restarts, so audit rows can name it. Not a credential |
| `device_name`        | The name the owner gave it. Empty means the name from its browser                               |
| `approved_at`        | When the owner said yes. Empty for a sign-in made with the computer password                    |
| `approved_with`      | `passkey`, `password` or `printed-code`                                                         |
| `approved_factor_id` | Which of the owner's passkeys said yes, for `passkey`                                           |

All five are server-only fields: no request can set them. The server can't tell a finger from any other way of unlocking a passkey, so the record says `passkey` and names which one. The app calls it "Touch ID" when that passkey was made in the Mac app.

**What ends an approval in this part:** the owner removes it (§8); the device signs itself out; 7 days pass; 12 hours pass unused on the network; or the computer password is reset, which ends every sign-in.

Step 4 gives a device a passkey, so an approval will outlive one sign-in. That step adds its own table then.

### 9.1 The terminal command

`dorkos auth reset-password`, or its new name from step 1 of the programme, is run from a terminal on this computer. It does five things:

- **sets a new computer password;**
- **ends every sign-in;**
- **removes this computer's passkeys,** so the owner can add a new one;
- **writes one audit row,** `auth.computer_password_reset`, saying it was run from a terminal on this computer, how many passkeys it removed and how many sign-ins it ended;
- **leaves a notice.** The next time DorkOS opens at this computer, the owner sees it once, and it stays until they close it: "Your computer password was reset from a terminal on Dec 30. Passkeys for this computer were removed." It links to Your devices. On a server with no screen, the owner sees it the next time they sign in with the computer password.

The command works with no server running, so the row and the notice are written to the local database by the command itself. It writes the row with `appendAuditRow`, in one immediate transaction with the password, passkey, sign-in and notice changes.

## 10. The audit trail (C9)

Rows go through `auth-audit.ts`, in the existing trail (`apps/server/src/services/record/audit/`).

| Event                          | When                                                          | Outcome   |
| ------------------------------ | ------------------------------------------------------------- | --------- |
| `auth.device_approved`         | The owner says yes                                            | `ok`      |
| `auth.device_refused`          | The owner presses Don't allow                                 | `refused` |
| `auth.device_approval_limited` | Wrong codes start a wait, or a printed code runs out of tries | `refused` |
| `auth.device_code_printed`     | A one-time code is printed                                    | `ok`      |
| `auth.device_renamed`          | The owner changes a name                                      | `ok`      |
| `auth.device_removed`          | The owner removes a device                                    | `ok`      |
| `auth.computer_password_reset` | The terminal command runs (§9.1)                              | `ok`      |

- **Each row carries** the device's id and name, the way in it used, and who acted. An approval also says how: a passkey and its label, the computer password, or a printed code.
- **Who acted** is the owner's account. For a printed code the row says "with a code printed where DorkOS runs", because that is all the server knows.
- **Never in a row:** a code, a secret, a key or a password.
- The device's address is seen only by admins, as on sign-in rows today.
- `auth.device_approved` takes the place of `auth.network_sign_in_approved`, and `auth.device_removed` the place of `auth.device_signed_out`. Rows already written keep their names and stay readable.
- A device that ends by itself still writes `auth.session_expired`.

## 11. Endpoints

New endpoints are capabilities with an `http` surface (`.claude/rules/server-structure.md`). A route stays by hand only for a reason on the allowlist (`apps/server/src/http/hand-routes/allowlist.ts`).

| Endpoint                                           | Change                                                                                                                       | Kind                                             |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `POST /api/network-sign-in/start`                  | Answers the code and the computer's name. No match code                                                                      | By hand today: a sign-in handshake               |
| `POST /api/network-sign-in/finish`                 | Takes the device's secret. Answers waiting, not allowed or ended, or sets the cookie. Takes a printed code when there is one | By hand today: a sign-in handshake               |
| `POST /api/network-sign-in/printed-codes`          | New. Prints a code for the waiting device. Answers only on the network switch or a server's own address                      | By hand: a sign-in handshake, before any session |
| `GET /api/devices/sign-in-requests`                | Drops the match code                                                                                                         | By hand today: reads the sign-in cookie          |
| `POST /api/devices/code-lookups`                   | New. A code in, the waiting device out                                                                                       | By hand: a proof in the body                     |
| `POST /api/devices/sign-in-requests/{id}/decision` | Approve also carries the code and the name. It no longer answers a code                                                      | By hand today: a proof in the body               |
| `GET /api/devices/sessions`                        | Each row gains its approval and when it ends                                                                                 | By hand today: reads the sign-in cookie          |
| `PATCH /api/devices/sessions/{id}`                 | New: `devices.rename`. For people only, behind the front-door bar                                                            | **Capability**                                   |

Each changes in one pull request with all its callers (ADR `261123-170832`). The generated API client and `docs/api/openapi-internal.json` are rebuilt in the same change.

## 12. Build steps

**Before any code:**

- Security has read this version.
- **Steps 6 and 7 each open a way in that is closed today** (a printed code; your network with no computer password). Each needs the maintainer's own yes to that exact change before its pull request opens.
- **Code waits for DOR-5540 part 2 to merge.** It changes Confirm it's you.
- **Files marked (R)** are agreed with the REST API lead first.
- **Files marked (A)** hold caller-identity code and are agreed with the architecture lead first.
- `auth/index.ts`, `auth/session-gate.ts` and `auth/sessions/network-level.ts` are over the 500-line limit and may not grow. A step that touches one moves a part out first.

**The core test** (ADR `261124-150519`). This adds files to `services/core/auth/`. It adds no folder, no service and no process.

1. _Does the core act on it?_ Yes. The answer decides whether a request gets in.
2. _Can only the core see what it needs?_ Yes. It needs the listener a request came in on, the owner's session and the sign-in store.
3. _Could a mini app do it right?_ No. A mini app must never hold a sign-in or say who may enter.

| #   | Step                                                                                                                                            | Files                                                                                                                                                                                                                                                                                                                                                                                               | Needs                                                                                                                                                                                            | Done when                                                                                                                                                        | Tests                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **The Touch ID test** (§6.2). A throwaway signed build                                                                                          | `apps/desktop/build/entitlements.mac.plist`, a new permissions file for helpers beside it, `apps/desktop/electron-builder.yml`, `apps/desktop/src/main/index.ts`, on a branch that does not merge                                                                                                                                                                                                   | Security's read of the test plan (done; its conditions are in §6.2)                                                                                                                              | A written yes or no for each of the 11 rows, with what was run                                                                                                   | The table is the test                                                                                                                                                                                                                                                                                                                                                                                 |
| 2   | **The record and the audit rows** (§9, §10). Columns, names on rows, the seven events, and the terminal command (§9.1). No other screen changes | `packages/db/src/schema/auth.ts` and a migration; `auth/index.ts` (R); `auth/auth-audit.ts`; `auth/sessions/signed-in-devices.ts` (R); `packages/shared/src/signed-in-devices.ts`; `packages/cli/src/commands/auth-dispatcher.ts` and the reset it runs; the notice's line in `ui/SecurityPanel.tsx`                                                                                                | DOR-5540 part 2                                                                                                                                                                                  | A removed device leaves one `auth.device_removed` row with its name. A reset from a terminal removes this computer's passkeys, and leaves its row and its notice | Unit: a client can't set a column; each event's row; an old row still reads. Migration: old sign-ins survive. The terminal command: the passkeys are gone, the row is written with no server running, the notice shows once and stays until closed. Integration, extending `electron-run-as-node.integration.test.ts`: a mini app that runs separately can't open the database that holds the devices |
| 3   | **Touch ID in the Mac app.** Turn it on, Set up Touch ID, and use it for the approve card as it is now                                          | The files of step 1; a new `apps/desktop/src/main/touch-id/`; `apps/client/src/layers/features/auth/lib/passkey-ceremony.ts`, `ui/OwnerFactorsSection.tsx`, `ui/NetworkSignInRequests.tsx`; `apps/server/src/routes/owner-factors.ts` (R)                                                                                                                                                           | 1 passed. DOR-3358, shipped before it or in the same release, and the release check of §6.2. Security's second look. Agreed with whoever leads desktop work, and skipped if they have shipped it | The owner approves a device in the Mac app with one touch and no browser                                                                                         | Unit: choosing between Touch ID, a browser and the password. Desktop: it is set up once, only in a signed build. By hand: a released build on a Mac with a sensor and on one without                                                                                                                                                                                                                  |
| 4   | **One code, typed at the Mac** (§4, §5). The whole new flow in one change. The old one goes                                                     | `auth/sessions/network-sign-in-requests.ts` (R); `apps/server/src/http/sign-in/network-sign-in.ts` (R, A); `apps/server/src/routes/devices.ts` (R, A); `packages/shared/src/step-up.ts` (adds `device.approve`) (R); `ui/NetworkSignInScreen.tsx`; `model/use-device-trust.ts`; a new `ui/ApproveDeviceSheet.tsx`; `docs/self-hosting/securing-your-instance.mdx`; `contributing/authentication.md` | 2. Not 3: the password and a browser passkey work without it                                                                                                                                     | A phone gets in with one typed code. "Match code" is gone from the app and the docs                                                                              | See below                                                                                                                                                                                                                                                                                                                                                                                             |
| 5   | **Your devices** (§8). One list, rename, remove. The old section goes                                                                           | `ui/SignedInDevicesSection.tsx`, `ui/SecurityPanel.tsx`; `apps/client/src/layers/features/settings/ui/RemoteAccessTab.tsx`; a new `devices.rename` capability beside `auth/sessions/signed-in-devices.ts` (R)                                                                                                                                                                                       | 4; agreed with DOR-5355                                                                                                                                                                          | One screen lists every device. No "Signed-in devices" or "Remote access" screen is left                                                                          | Unit: each kind of row; read-only on another device; who may rename. The browser test below gains the list                                                                                                                                                                                                                                                                                            |
| 6   | **A server with no screen** (§6.3). The code flow on a server's own address, and the printed code                                               | `auth/setup-code.ts` (shares its printing); a new `auth/sessions/printed-approval-code.ts`; `apps/server/src/http/sign-in/network-sign-in.ts` (R, A); `auth/sessions/session-route.ts` (A); `auth/sessions/network-level.ts` (A); `auth/gate-policy.ts` (A); `apps/server/src/http/better-auth.ts` (A); `auth/sessions/network-turn-ceiling.ts` (A); `docs/self-hosting/docker.mdx`                 | 4, and M5 (§7.1) met in the same change                                                                                                                                                          | A phone gets in to a container with one printed code, at the lower level, for 7 days                                                                             | Unit: once, ten minutes, one device, never at start, never in the logger; no request, code or refusal counted by address; where a start is taken. Integration: the M5 test in §7.1                                                                                                                                                                                                                    |
| 7   | **No computer password needed for your own network.** An owner set up with Touch ID alone                                                       | `auth/exposure-guard.ts` (A); `auth/registration-policy.ts` (A); `apps/server/src/services/core/lan-access/` (A); `apps/server/src/startup/steps/late-routes.ts` (A); `ui/OwnerSetupScreen.tsx`                                                                                                                                                                                                     | 3, 4, and Confirm it's you taking a passkey (DOR-3234)                                                                                                                                           | A new person lets a phone in on their network and never makes a password                                                                                         | Unit: the network opens with a passkey owner; the tunnel, managed access, the relay, a server's own address and A2A do not; a hub with an owner still answers yes. Integration: every Confirm it's you action works for an owner with no password                                                                                                                                                     |

"`auth/`" is short for `apps/server/src/services/core/auth/`. "`ui/`" and "`model/`" are in `apps/client/src/layers/features/auth/`.

**Step 7, more exactly.** There are two questions, and each gets its own function:

- **May this computer open to the internet, or listen on its own address?** `canExpose()` answers this. Its meaning changes from "an owner exists" to "the owner has a computer password". A hub is the exception: its owner signs in with their DorkOS account and has no computer password, so on a hub the question stays "is there an owner". The tunnel, managed access, the relay and a server's own address keep reading it, and A2A's own check in `startup/steps/late-routes.ts` changes to read it too. Without a password it says "Set a computer password first."
- **May this computer open to its own network?** A second function, read by the network switch only. Yes, when the owner has a computer password or a passkey for this computer.

An owner made this way gives a name and a finger. DorkOS asks for an email only when they set a computer password. Until then the owner has no email at all: DorkOS makes up no address that anything could match on.

The terminal command (§9.1) is this owner's way back in: it sets a password and removes this computer's passkeys, so a new one can be added.

**Tests for step 4**

- **Unit**, on the request store, with a fake clock: every number in §5.2; two requests never share a code; a code finds only its own request; a yes is collected once and only by the secret's holder; a refused device waits.
- **Integration**, through the real request chain, growing `network-device-sign-in.integration.test.ts` and its software authenticator. An approve is refused when the id and the code name different requests, when the proof was made for another request, from another device, from an approved device, from an agent and with an API key. The sign-in it makes has the lower level and 7 days.
- **Copy:** `pnpm check:copy-length` and the vocab gate.
- **One browser test,** `apps/e2e/tests/settings/approve-device.spec.ts`. Two browser contexts share one throwaway server. The device shows a code. The owner types it and approves with Playwright's virtual authenticator. The device lands in the app. The owner removes it, and the device is back at its first screen. The network switch works only on a Mac, so the test server needs a way to offer the device's route on Linux. Step 4 settles that, or the test runs on the macOS runner.

**For every step:** a changelog fragment, `meta/ROADMAP.md` kept true, and no public claim before the step is released.

## 13. Decisions

Security answered these on 2026-12-30.

1. **The numbers in §5.2 are final.** One draft limit, a cap across all addresses, was dropped: it could lock the owner's own phone out and added nothing against guessing.
2. **The computer password may say yes on a Mac whose Touch ID works.** It stays in the shell's own window, with 5 tries, and the audit row says which was used. The Mac's login password in the macOS prompt counts too.
3. **The Touch ID call runs in the app's page,** not in the shell's own window. The passkey belongs to that page's address, and each check is bound to one request.
4. **Touch ID passkeys are on for the whole app, if test row 5 passes.** If it fails, Touch ID is dropped.
5. **The first screen names the computer on your network only.** On a server's own address it says "this computer".
6. **An owner with a browser passkey uses it once to add Touch ID.** Never the computer password alone.
7. **The printed code is sound** with §7.1 and the rules in §6.3.
8. **A passkey and no password is enough to open the Mac to its own network** (build step 7), and to nothing else.
9. **The 12-hour limit on an unused network device stays** in this part. Step 4 of the programme lifts it with a passkey on the device.
10. **A sign-in from the internet needs no yes at the Mac.** The computer password, with the authenticator code where one is set up, stays the way in from away.

## 14. Risks

- **The Touch ID test fails** (any of rows 1, 2, 3, 5, 9, 10 or 11). Steps 2, 4, 5 and 6 still ship. The Mac app then uses the computer password in its own window. Step 7 waits.
- **A signing mistake stops the app from opening.** The test build is checked on a Mac that never ran it, and a released build is checked again.
- **People expect one yes to last.** On a plain network address it lasts up to 7 days. The screens say so, and public copy never says "once" for this part.
- **Two people build one screen.** DOR-5355 and step 5 share it. Step 5 starts only after the two leads agree who makes the frame.
- **A Touch ID passkey stays on one Mac.** A new Mac sets it up again. The terminal command clears the old one.
- **The phone must get to the page first.** Someone who can't find the address never sees a code. Item 4 of the screen shows the address and a picture to scan.

## 15. Not in this spec

- The DorkOS account saying who is asking, and its switch at the Mac (step 4 of the programme).
- A passkey on the device for the Mac's address, and sign-ins that last hours (M4).
- Reaching the Mac from the internet without the computer password.
- Any change to the space server, to spaces, or to the account service.
- Encryption on your own network (DOR-2931).
- Tying network access to one remembered network (DOR-5356).
- Letting a scanned picture approve a device.
- Approvals of what an agent wants to do, from the web or from a phone. A passkey that says yes to a device never says yes to an agent.
- Touch ID for every other Confirm it's you action (DOR-3234). Step 7 needs it, and does not build it.
- Windows Hello inside the Windows app.
- The new command names (step 1 of the programme).

## Related records

ADRs `261231-025237`, `261015-125850`, `0320`, `0319`, `261015-042933`, `261124-150519`, `261122-173853` and `261123-170832`. Specs `one-account-one-app` and `your-dorkos-on-the-web` (§4.7, and steps D1 and D2).
