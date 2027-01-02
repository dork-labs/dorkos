---
slug: one-account-one-app
number: 261231-025517
created: 2026-12-30
status: specified
---

# One account, one app: the programme

**Status:** Specified. Planning only: no code lands from this document, and nothing in it is built unless a line says so.
**What this is:** the order of work for eight steps, and the rules every step follows. Each step gets its own spec.
**Decided by:** the owner, on 2026-12-30, in five records: ADR `261231-025236`, ADR `261231-025237`, ADR `261231-025238`, ADR `261231-025239` and ADR `261231-025240`. Where this spec and a record disagree, the record wins.
**Place in the order:** `meta/ROADMAP.md` item 20, and [`contributing/architecture-target.md`](../../contributing/architecture-target.md) section 12.
**Builds on:** [`your-dorkos-on-the-web`](../your-dorkos-on-the-web/02-specification.md) (item 13) and [`team-spaces-on-cloud`](../team-spaces-on-cloud/02-specification.md) (item 15).

"§n" is a section of this spec.

## Words

| Word              | Meaning                                                                                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account service   | The part of DorkOS Cloud that holds DorkOS accounts and signs people in. People see it as "the account site".                                                  |
| Our site          | A site DorkOS runs. A server someone else runs is "their own server".                                                                                          |
| Space server      | The program that holds shared spaces. DorkOS runs one, and anyone can run their own.                                                                           |
| Approved device   | A phone or computer that a Mac let in once, at the Mac. "Mac" here means any computer that runs a person's DorkOS.                                             |
| Signed note       | The account service's signed answer to "what did this person just prove, and when?"                                                                            |
| Big action        | An action that asks for proof first, such as deleting a space.                                                                                                 |
| Spaces-only build | The main app's own space screens, built as a small separate download that a space server serves.                                                               |
| The opening       | The Community Space is open to everyone and its opening checks are green (roadmap item 11). It opens in two steps: first invites, then everyone.               |
| The freeze        | `AGENTS.md`, "Rules today", rule 4: the space server's code stays as it is until the opening. This spec counts the Spaces pages (`apps/client/src/space`) too. |

## 1. Goal

1. One DorkOS account says who you are everywhere.
2. Your Mac still decides who gets in to it.
3. There is one app for everything, Spaces included.

## 2. The five decisions

**Spaces on our site take only the DorkOS account** (ADR `261231-025236`). Spaces on our site will offer one way in: Continue with DorkOS. A big action will ask the person to prove who they are with that account. A space server someone else runs keeps its own accounts and passwords. Two smaller steps come before the full change. First, the page leads with Continue with DorkOS and moves the password under "Other ways". Later, our site stops making new Spaces passwords, once a person without one can do every protected action.

**The account says who. The Mac says yes, once** (ADR `261231-025237`). This comes in two parts. First, for everyone, with or without an account: the phone shows a code, the owner types it into the Mac app, and Touch ID confirms it. Second, behind a switch at the Mac: the DorkOS account can be what says who is asking. The device then keeps a passkey for that Mac. A computer password becomes optional for people with an account. The account alone never adds a device. One limit we will say plainly: DorkOS Cloud can't add a device by itself, but it could still reach a session that is open at that moment.

**One app** (ADR `261231-025238`). The space screens will be the main app's own screens. A space server will serve them as a spaces-only build, at the same addresses as today. The build holds no key to anyone's computer and runs no mini apps. We share the busiest screens first, then measure. If the build is too heavy for a first visit, we stop at shared screens.

**Your own sign-in service stays free** (ADR `261231-025239`). A person who runs their own space server can use accounts on that server, or connect their own sign-in service through OpenID Connect, the common standard for this. Both stay free in the open source.

**A team space belongs to an organization** (ADR `261231-025240`). An organization will own its team spaces. Its members can join them, and leaving the organization removes a person from them. A space that already exists moves to an organization only if its owner agrees. A space server with no organizations keeps working.

## 3. The nine smaller calls

1. **New names.** The table below is the list. Two commands change with them: `dorkos sign-in` for the account and `dorkos computer password` for the Mac. Step 1's spec settles what happens to the old command names.
2. **Sign out everywhere.** A separate tick, off by default, also cuts off devices that reach the person's Macs. It ends only the devices that got in by the account route. Devices that used the computer password are the Mac's own, and stay.
3. **New accounts can skip a password.** Google, GitHub or a passkey is enough. An emailed code only creates an account or finishes joining on one.
4. **A passkey added at sign-up counts at once.** Any later one waits a day.
5. **Age and country rules** stay exactly as they are today. The account says who a person is. Who may join a space stays a setting of each space server: its invites, and the age and country box its host sets. Signing in with the account never skips that box.
6. **When everything is lost.** The person asks support. A seven-day wait starts, with a notice to the account's address, every signed-in browser and every Mac on the account. Any one of those can cancel it. Recovery gives back the account, never a Mac: it ends every device approval made with that account, and each Mac approves again.
7. **Guests.** A guest can be invited to a team space.
8. **SAML and staff-list sync for people who run their own server.** Decided when someone first asks. SAML is an older way for a company to sign its people in.
9. **ADR `261006-235239` is postponed.** Nothing in this programme needs it: here, an agent never signs in. It acts with keys that trace back to a person.

| The thing                               | We will say                    |
| --------------------------------------- | ------------------------------ |
| The online account                      | DorkOS account                 |
| Putting a Mac on the account            | Sign in, Sign out              |
| The computer                            | This Mac, or its name          |
| The Mac's own password                  | Computer password              |
| Letting a phone or laptop in            | Your devices; Approve a device |
| Proving who you are before a big action | Confirm it's you               |
| The app in a browser, your own copy     | Your DorkOS on the web         |
| Reaching the Mac from away              | Reach this Mac from anywhere   |
| A secret for a script or an app         | Key                            |
| The service that signs people in        | The account site               |
| An account on a server we don't run     | An account on this server      |

"Sign in to DorkOS" will only ever mean the DorkOS account. A screen that guards a Mac carries that Mac's name.

## 4. Order of work

Steps are ordered by what each one needs and what it unblocks. **Each step gets its own spec**, and Security reads that spec before its code starts (§5).

| #   | Step                                | Needs first                                               | Unblocks                      |
| --- | ----------------------------------- | --------------------------------------------------------- | ----------------------------- |
| 1   | Words                               | Nothing                                                   | Every later screen            |
| 2   | Approve devices in the Mac app      | DOR-5540 part 2. Touch ID only: its test and DOR-3358     | Step 4                        |
| 3   | Account service groundwork          | Nothing to build it; the opening to go live               | Steps 4, 5, 6 and 8           |
|     | **The Community Space opens**       | Its own checks (item 11), and nothing from this programme | Steps 4 to 7 in full          |
| 4   | Your account at the Mac             | Steps 2 and 3 live; a passkey test on real phones         | An optional computer password |
| 5   | Spaces take only the DorkOS account | Step 3 live. The first small step: §7                     | Step 8                        |
| 6   | Team spaces belong to organizations | The opening; step 3 live                                  | Step 8                        |
| 7   | One app                             | By sub-step, below                                        | Deleting the second app       |
| 8   | Company sign-in                     | Steps 3, 5 and 6; a first customer who asks               | Nothing here                  |

The numbers are names, not a queue. Steps 1, 2 and 3 can run side by side, and so can parts of step 7.

### Step 1. Words

- **Tickets:** DOR-5804 is the parent. DOR-5811 is the work.
- **What:** every Mac app screen, guide and command uses the names in §3. Spaces screens follow after the opening.
- **Shipped so far:** the new command names, in 0.169.0. The old ones still work.
- **Builds on:** DOR-3333.

### Step 2. Approve devices in the Mac app

- **Ticket:** DOR-5805 is the parent.
- **What:** a phone gets in with one typed code and Touch ID. One "Your devices" screen lists what can reach the Mac. It works with no DorkOS account. Reaching the Mac from away still uses the computer password at this step.
- **Touch ID waits** for its test and for DOR-3358. The rest of the step doesn't. Until then, and if the test fails, a passkey used in the browser at that computer, or the computer password, says yes instead.
- **Builds on:** DOR-2970, DOR-5355, DOR-5356, DOR-2931, DOR-3234.

### Step 3. Account service groundwork

- **Ticket:** DOR-5806 is the parent.
- **What:** the signed note; a sign-out that reaches every site; one call that ends everything a person holds; changing an account's email; connecting two emails to one account; the recovery rule; one list of devices; a status page for sign-in.
- **Contracts first:** anything the app needs from the account service lands in `packages/cloud-api` before either side builds on it.
- **Builds on:** DOR-5359, DOR-5357, DOR-5354, DOR-2442.

### Step 4. Your account at the Mac

- **Ticket:** DOR-5807 is the parent.
- **What:** another device signs in with the DorkOS account, then the Mac approves it once, behind a switch at the Mac. The device keeps a passkey for that Mac. Reaching the Mac through the account (DOR-2086) turns on with it. Signing the Mac in to the account once also sets up your DorkOS on the web. Chat from the web keeps its own switch, off until the owner turns it on.
- **Tested before it is promised:** whether a passkey for a Mac follows a person to their next phone.
- **Builds on:** DOR-2971 (the part about the account at the Mac), DOR-2637, DOR-2949.

### Step 5. Spaces take only the DorkOS account

- **Tickets:** DOR-5808 is the parent. DOR-5817 is the first small step.
- **What, in order:** the page leads with Continue with DorkOS (§7); then big actions use Confirm it's you; then our site stops making new Spaces passwords; then the people who run our site get an emergency way in; then people with only a Spaces password move over; then the password goes from our site.
- **In place before the password goes:** changing an email, the recovery rule, a way to leave and take your spaces with you, a status page, and connecting two emails.
- **Builds on:** DOR-5456 (step F1 of the team spaces spec, widened to all of our site), DOR-3194 (widened to the other big actions). DOR-2711 stays as it is, for servers other people run.

### Step 6. Team spaces belong to organizations

- **Tickets:** DOR-5809 is the parent. DOR-5823 is the work.
- **What, in order:** an organization's owner can start the owner replacement that exists today, with its notice and its wait; then membership follows the organization.
- **Builds on:** the team spaces spec.

### Step 7. One app

**Ticket:** DOR-5810 is the parent.

| Sub-step | What                                                                                                                                    | Can start                                      |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| 7.1      | **Share the busiest screens.** The Spaces pages use the main app's message, composer and member list.                                   | After the opening                              |
| 7.2      | **Do everything in the app.** Manage a space, invite, handle reports and set roles from the main app.                                   | Now, in the order in §6                        |
| 7.3      | **Space screens stop caring where the space lives.** They get a second way to reach a space: straight to a space server from a browser. | After DOR-5617 merges (§6)                     |
| 7.4      | **Measure, then decide.** Build a rough spaces-only version and weigh a first visit. Too heavy means we stop at 7.1.                    | After 7.3                                      |
| 7.5      | **Ship the spaces-only build.** Sign-in, joining, channels, settings and the operator's page, at today's addresses.                     | After the opening, 7.1, 7.2 and a yes from 7.4 |
| 7.6      | **Delete the old pages,** their styles and the rule that kept the two apps apart.                                                       | After 7.5                                      |

- **Links keep working.** Every space link, invite and short name answers at the same address. The new build meets the same load check as the pages it replaces (DOR-2879).
- **Builds on:** DOR-2954 and DOR-5448 (steps T4 and T4b), DOR-4932 (under DOR-4930), DOR-2950, DOR-5455 and step F5 of the team spaces spec. DOR-2885, "One app window", was canceled; 7.3 to 7.6 bring back its space part only.

### Step 8. Company sign-in

- **What:** a company's own sign-in, through a company sign-in service that sits behind the DorkOS account service. The other sites keep trusting only the DorkOS account. A team space will also check that a person came in through the company, and end their keys when the company removes them.
- **Builds on:** archived ADR `0321`, whose shape this keeps. Its ticket is tracked privately.

## 5. Rules for every step

1. **Security reads each step's spec before its code starts.** The spec settles every row below that names the step.
2. **The Community Space opening is not delayed.** Its first invites wait for none of this.
3. **The freeze holds until the opening is done.** No step touches the space server's code or the Spaces pages before then, and Spaces screens keep their words. The one exception is the first small step of decision 1, on the terms in §7.
4. **Account service work may be built early. It goes live only after the opening.** No change to sign-up or to Continue with DorkOS goes live before then. There are two exceptions: a change the opening itself needs, agreed with the PM and Security, and the first small step of decision 1, on the terms in §7.
5. **No step is planned or ranked by a date** (ADR `261124-150515`).
6. **Planned reads as planned.** Public copy claims a step only once `meta/ROADMAP.md` lists it as built.

These are Security's requirements for the new design. M1 to M4 must be settled in the spec before that part is built. "R" rows are Security's rulings that have no number of their own.

| Condition | What the design must do                                                                                                                                                                                                                                                            | Settled in              |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| M1        | The signed note names what was proved (a passkey, an authenticator code or a password) and when. It is good for five minutes, for one action, once. Nothing else counts as proof.                                                                                                  | Step 3; used by 4, 5, 6 |
| M2        | An emailed code only creates an account or finishes joining on one. It never signs in to an account that already has anything on it.                                                                                                                                               | Step 3                  |
| M3        | The phone shows one code, and the owner types it at the Mac. The Mac approves only the request with that code. Open requests and wrong codes are limited, and a denied device waits before it can ask again.                                                                       | Step 2                  |
| M4        | An approved device holds a passkey for that Mac's exact address, checked by the Mac. Its sign-in lasts hours, and the passkey renews it. A changed address needs a new approval.                                                                                                   | Step 4                  |
| C1        | For a day after a risky account change, such as a new way to sign in, big actions are refused.                                                                                                                                                                                     | Step 5                  |
| C2        | The emergency way in is a command on the server. It makes one link for one named operator, good once, for 15 minutes. It is recorded, and every operator is told.                                                                                                                  | Step 5                  |
| C3        | Signing out of the account reaches Spaces, and a Spaces sign-in is short enough that a missed message matters little. Passwords go only after every password-only account has moved, with that password as its proof.                                                              | Steps 3 and 5           |
| C4        | Each Mac gets its own registration with the account service, with one exact return address. It accepts only the account that Mac is signed in to, under the same owner rules as your DorkOS on the web.                                                                            | Step 4                  |
| C5        | A person is matched by the sign-in service and its id for them, never by email. The first person to sign in never becomes the owner.                                                                                                                                               | Step 4                  |
| C6        | An approved device confirms a big action with its own passkey, never with the account. At the Mac, Touch ID or the computer password does it.                                                                                                                                      | Step 4                  |
| C7        | A backup computer password used from away also asks for the authenticator code, for anyone who has one.                                                                                                                                                                            | Step 4                  |
| C8        | A device on a plain, unencrypted address keeps the lower network level (chat, read and deny, for seven days), and the screen says so. Full access needs an encrypted address.                                                                                                      | Step 4                  |
| C9        | Every approval, refusal and removal goes in the audit trail, with the device's name and who approved it.                                                                                                                                                                           | Steps 2 and 4           |
| C10       | With a person's own sign-in service, people are matched by that service and its id for them. The owner is set at the Mac or the server.                                                                                                                                            | Step 5                  |
| C11       | The Spaces page safety rules carry over unchanged: no raw HTML and no outside pictures in messages. The build fails if the spaces-only download holds mini app, terminal or computer code.                                                                                         | Step 7                  |
| C12       | "Open in DorkOS" only opens a page. A link never joins a space, approves a device or runs anything without a press in the app.                                                                                                                                                     | Step 7                  |
| C13       | An organization's power covers only the spaces it owns, never a member's Mac, private space or agents. Replacing an owner needs M1's proof, a notice to the old owner and an audit record. Leaving ends that person's sign-ins, pairings and agent keys for those spaces.          | Step 6                  |
| C14       | A company's sign-in opens the company's spaces and nothing else. It never opens an employee's Mac. Linking it to an existing account is always by proof.                                                                                                                           | Step 8                  |
| R1        | A Touch ID answer is a passkey the server can check. A bare fingerprint prompt does not count.                                                                                                                                                                                     | Step 2                  |
| R2        | On a computer with no Touch ID, the browser passkey is used at that computer. A printed one-time code is made only when asked for, works once, for ten minutes, for one waiting device. It is never printed at every start.                                                        | Step 2                  |
| R3        | A sign-in still belongs to the route that made it. One approval covers a second encrypted address only if the device makes a passkey there during that approval.                                                                                                                   | Step 4                  |
| R4        | DorkOS Cloud may end a device's access to a Mac, never add or restore it.                                                                                                                                                                                                          | Steps 3 and 4           |
| R5        | An approval ends when it is removed at the Mac, by the tick in §3, after a year unused, or by account recovery. When a Mac signs out of the account or changes account, the approvals made with that account end. An account change nobody has confirmed stops new approvals only. | Step 4                  |
| R6        | A Mac opened to the internet with no computer password needs the account switch on.                                                                                                                                                                                                | Step 4                  |
| R7        | Approvals from the web may share one list with approved devices. The keys and the page stay apart: a passkey that reaches a Mac never counts as a yes to an agent's action.                                                                                                        | Step 4                  |
| R8        | A new account's first passkey counts at once only if it is added in the sign-up session, within an hour, with no other sign-in change. A passkey added later waits a day.                                                                                                          | Step 3                  |
| R9        | An email change needs M1's note and a day in which the old address can cancel.                                                                                                                                                                                                     | Step 3                  |
| R10       | Account recovery follows §3, call 6. An inbox alone is never enough proof, support's decision is recorded, and the person asking never decides it.                                                                                                                                 | Step 3                  |

## 6. Where it sits in the architecture plan

The architecture lead set these. They hold for every step.

- **7.2 runs in this order:** the moderation credential store; then T4, the credential for managing a space (DOR-2954); then T4b, inviting from the app; then reports, mute and ban; then roles. Any part that needs a change on the space server waits for the opening, such as an invite that names a role (step F6 of the team spaces spec).
- **7.3 is only the spaces slice of DOR-4932,** the split of the app's server calls by area. The direct way to a space server exists only in the spaces-only build, never in the full app. Its code starts after DOR-5617 merges.
- **Code for step 2 waits for DOR-5540 part 2.** Its spec does not.
- **Anything that touches caller-identity code** is agreed with the architecture lead first. That is the code that decides who a request comes from.
- **At most one chat builds this programme's app code at a time.**

## 7. When the two small steps land

**The first small step of decision 1** is one main Continue with DorkOS button, with the password under "Other ways" (DOR-5817). Security and the lead for the opening both agreed to an exception to rules 3 and 4 in §5:

- It ships after the first invites and before the opening to everyone.
- It gets its own update of the Space server, and the owner says yes to that update on the day.
- If that yes doesn't come in time, it waits until after the opening.
- It never holds up the opening.

**The second small step:** our site stops making new Spaces passwords only once a person without one can do every protected action. So that step follows Confirm it's you in step 5, and it never holds up the opening either.

## 8. Not in this programme

- A DorkOS account as a requirement. A Mac and a self-run space server work without one.
- The full app served by a space server. Only the spaces-only build is.
- A Mac that signs people in through a company's own sign-in service.
- Agents that sign in or hold their own accounts (ADR `261006-235239`, postponed).
- Joining a Mac's own list of people with the DorkOS account's list. They stay apart (ADR `0319`).
- New addresses for the sites DorkOS runs. Published pages keep an address of their own.
- SAML and staff-list sync for people who run their own server, until someone asks.
- Changes to age or country rules.
- Anything about what DorkOS Cloud costs.
