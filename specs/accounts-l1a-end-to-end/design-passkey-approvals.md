# Design note: approving a Mac agent from the web with a passkey (step 4, B4)

**Status: v1.0.1 FINAL · 2026-12-03 · designer.** Every open question is decided (§9, with who decided). Security's final read passed with no Musts (2026-12-03); its three Shoulds are folded in as v1.0.1. Changes after this go through a new version, not edits in place.

**For:** DorkOS Cloud (the approve page, CLD-445), DorkOS Code (lead, step 4), DorkOS Security (final read) · cc DorkOS PM · **Ticket:** DOR-2947 · **Engineering:** [`02-specification.md`](./02-specification.md) step 4 · **Builds on:** B4a to B4c (#3106, #3109, #3115, #3116, #3118), the shipped "Confirm it's you" sheet (DOR-3330, #3888, #3894), Security's B4 threat model (C1 to C6) and its answers to v0.9 (2026-11-19, `reviews/b4-design-spec-v0.9-q1-7.md`).

"Hub" is the code's word for a person's own DorkOS in the cloud. No app copy says it: people see **Private** and their computer's name. Examples use a made-up agent, **Scout**, and computer, **Studio Mac**. Contract read at `origin/main` `packages/cloud-api/src/step-up.ts` (2026-12-03).

**Mocks:** 26 screens × light, dark, 390, 390 dark, 375×667 (130 PNGs) in designer's workspace, `work/dorkos/app/account-devices-space/b4-passkey/shots/<screen>-<size>.png`. Screen ids are in §10.

## 0. The short version

- **Never every approval.** Only the kinds the Mac's allowlist lets the web answer (`relay-approvable.ts`) show answer buttons. Everything else says "Answer this on Studio Mac". This is how the agreed rule ("only actions Security marks person-only or destructive") reads in code (Security C1; confirmed Q1).
- **Every web answer to a Mac card is signed**, Allow and Don't allow. There is no tap-only path from the web (C1; Security kept deny signed, Q7).
- **The passkey signs exactly what the person read.** The approve page shows the Mac's own statement and works out the request code itself from those bytes (Security Q3).
- **No passkey on this device:** the OS sheet's "Use a phone or tablet" is the way through. **No passkey on the Mac:** add one at the Mac, then approve. A passkey is never added from the web for Mac approvals (C2).
- **Password stays the fallback** where a computer's own app is used over Remote Access and Security's list allows it (DOR-4196 P list, DOR-3648). DOR-3649 items stay passkey only.
- **Display flags are display only.** `webAnswerable`, `atMacBecause`, `approvalsPasskey` and `dorkos.stepup.done` change what a page says, never what the Mac checks (Security Q2, Q5).

## 1. When a passkey is asked, and when a tap is enough

| Where you answer                                                                                                                       | What it asks                                             | Why                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Private on the web, a **Mac agent's** card on the allowlist                                                                            | **Passkey, every time** (Allow and Don't allow)          | The Mac trusts nothing the hub says; it only accepts a signature over its own statement (`relay-approvals.ts`). |
| Private on the web, a Mac card **not** on the allowlist (`mcp__*`, Task/Agent, plan exits, protected paths, >256 KB, any Always allow) | **Nothing.** "Answer this on Studio Mac"                 | `relay-approvable.ts`, checked at issue and again at respond.                                                   |
| Private on the web, a **Cloud agent's** card                                                                                           | **A tap**                                                | You signed in at the hub; its computer belongs to it (`design-agent-computers.md`).                             |
| A computer's own app, **at the desk**                                                                                                  | **A tap** (DOR-3649 items: passkey)                      | Unchanged.                                                                                                      |
| A computer's own app **over Remote Access** (often a phone)                                                                            | **Passkey or password**; DOR-3649 items **passkey only** | DOR-4196 ruling.                                                                                                |
| A computer's own app **over Wi-Fi**                                                                                                    | **No Allow.** Don't allow works                          | `refuseApprovalYesFromWifi`, unchanged.                                                                         |

**The card decides from the server, never from the tool name.** The relay's pending card carries `webAnswerable` and, when false, `atMacBecause: 'lasting' | 'connected-app' | 'protected' | 'too-large' | 'other'`; the computer carries `approvalsPasskey: boolean`. The card uses them to say what will happen before the tap. **They are for display only:** the Mac sets `webAnswerable` from `relay-approvable.ts` and checks again when the answer arrives, and the client never skips a check because of a flag (Security Q2).

## 2. Three surfaces, one request code

1. **The card** in Private: the shipped `AskCard`, new note and states in its existing slots.
2. **The waiting sheet** in Private, over the card while the passkey window is open: the "Confirm it's you" sheet's shape, field swapped for one line and one button.
3. **The approve page** on the computer's pinned approve origin (`statement.origin`: `approve.dorkos.ai`, or a self-hoster's own). Cloud builds it (CLD-445). No session, no DorkOS chrome, and every word below its title comes from the statement bytes (C3). §4.6 is the page's complete state list.

It's a **window** because the passkey's site is the approve origin, so the hub page can't call WebAuthn for it. On a phone it opens as a tab; the copy says **"the passkey window"** everywhere, never "popup" or "tab".

**Request code:** 12 characters, groups of four (`K7MR-4XQ9-HT3W`), from `SHA-256(statement bytes)`. **Each side works it out itself from the bytes it holds: the approve page from the exact bytes it renders, the hub page from the bytes it sends. The approve page never shows a code it is handed** (Security Q3). Shown on the card, the sheet, the approve page and the Mac's audit line. Display only, never typed. It always travels with the shipped note **"Check that the request you came from shows the same code."** (`ActionStepUpHost.tsx:37`). It catches a stale or swapped request, not a compromised hub; the honest-limit line (row 5) says the rest.

## 3. Copy rules

- Never "hub", "relay", "statement", "challenge", "assertion", "WebAuthn". Say **Private**, **the passkey window**, **passkey**, and the computer's own name.
- No possessives on agent or person names ("Scout is still waiting", never "Scout's request").
- One verb per answer: **Allow** / **Don't allow**; on the approve page **Allow with passkey** / **Don't allow with passkey**. The decision is the verb, never a neutral "Confirm" (C3).
- **The command is the main text; the agent's name is a label.** On the approve page the agent name appears only as **"· asked by Scout"** after the action, in muted ink, escaped (Security, Q8 note: agents can rename themselves, so the name is never what the person reads to decide).
- No ✓ and no "Allowed" until the Mac has verified. Before that: "Checking with Studio Mac…" / "Sent to Studio Mac."
- Every failure says first what didn't happen: **"Nothing was allowed."** For a failed Don't allow: **"Scout is still waiting."**
- Every block under 15 words. Request codes always in groups of four.

## 4. States and exact copy

"Card" is the AskCard in Private, "sheet" the waiting sheet, "page" the approve page. One row = one state; copy is exact. The mock column names the screen in §10.

### 4.1 The happy path

| #   | State                        | Surface | Copy                                                                                                                                                                                                                                                    | Notes                                                                                                                                                                                                                                                                                                                                                                                              | Mock                      |
| --- | ---------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| 1   | **Ready**                    | Card    | Headline **"Scout wants to run a command"** · sub **"on Studio Mac"** · note **"You're answering from Private on the web."** / **"Either answer opens your passkey."** · **Request K7MR-4XQ9-HT3W** · buttons **Allow**, **Don't allow**, **Open chat** | Whole input shown, mono, wraps, scrolls past 160px, with the same overflow count and cue as row 4b whenever it overflows; control and bidi characters escaped like the page. Never an Always allow button.                                                                                                                                                                                         | `card`                    |
| 2   | **Opening**                  | Page    | Title **"Getting the request…"** · **"This takes a moment."** · **Cancel**                                                                                                                                                                              | Window opens in the tap (Safari needs the gesture). Skeleton lines, no spinner; primary shown disabled. The page never shows a computer name before it holds bytes. After 10 s: **"Studio Mac is slow to answer. Keep this open, or try again."** (the name comes from the hub page's sheet, not the page).                                                                                        | `loading`                 |
| 3   | **Waiting**                  | Sheet   | Title **"Finish in the passkey window"** · **"Run a command on Studio Mac"** · **Request K7MR-4XQ9-HT3W** · **"Check that the request you came from shows the same code."** · primary **Show the passkey window** · **Cancel**                          | Card buttons disabled + `aria-busy`. Primary calls `popup.focus()`. Cancel closes the window, sends nothing, card back to Ready.                                                                                                                                                                                                                                                                   | `waiting`                 |
| 4   | **Asking**                   | Page    | Title **"Allow this on Studio Mac?"** · **"Run a command · asked by Scout"** · the input box · **Request K7MR-4XQ9-HT3W** · the code note · **"Asked from h7k2m.dorkos.app · expires in 1:52"** · primary **Allow with passkey** · **Cancel**           | Don't allow variant: **"Don't allow this on Studio Mac?"** / **Don't allow with passkey**. Title uses `decision` + `computerName`; action line uses `displayName ?? toolName`; "· asked by Scout" only when `agentName` is present (optional, DOR-4759), else the line ends at the action. "Asked from" is `hubOrigin`'s host; the countdown is `expiresAt`. Passkey starts on tap, never on open. | `approve`, `approve-deny` |
| 4b  | **Asking, long input**       | Page    | Under the box: **"4,210 characters. Scroll to read them all."**                                                                                                                                                                                         | Shown whenever the box overflows (`scrollHeight > clientHeight`), never by a character threshold: a run of blank lines is short but tall. Box scrolls (`max-height: 40dvh` on phone); nothing is folded or cut. Primary stays enabled (§9 D12).                                                                                                                                                    | `approve-long`            |
| 5   | **Honest limit**             | Page    | **"A passkey proves it was you, not what the request means. Read it first."**                                                                                                                                                                           | Small, under the actions. Once per browser (`localStorage`), then behind a text button **About passkey approvals**.                                                                                                                                                                                                                                                                                | `approve`                 |
| 6   | **OS prompt**                | System  | Not ours: Touch ID, Face ID, Windows Hello, Android, showing **approve.dorkos.ai**                                                                                                                                                                      | Page stays still underneath. Its "Use a phone or tablet" is the path for a passkey elsewhere.                                                                                                                                                                                                                                                                                                      | `os-prompt`               |
| 7   | **Checking**                 | Card    | **"Checking with Studio Mac…"**                                                                                                                                                                                                                         | Page posts `dorkos.stepup.result` and closes itself; sheet closes. Buttons gone, no ✓, `role="status"`. After 10 s: **"Still checking. Studio Mac is slow to answer."**                                                                                                                                                                                                                            | `checking`                |
| 8   | **Done**                     | Card    | Receipt **"Allowed once · with passkey"** / **"Didn't allow · with passkey"**                                                                                                                                                                           | Shipped `AskReceiptLine`.                                                                                                                                                                                                                                                                                                                                                                          | `success`                 |
| 8b  | **Sent, window stayed open** | Page    | Title **"Sent to Studio Mac."** · **"Waiting for Studio Mac to check it."** · code · **Close** (secondary)                                                                                                                                              | When `window.close()` didn't work. No ✓. If `dorkos.stepup.done` never comes, the page stays here; nothing changes on the Mac.                                                                                                                                                                                                                                                                     | `sent`                    |
| 8c  | **Done, Mac verified**       | Page    | ✓ · title **"Done. You can close this window."** · **"Allowed once on Studio Mac."** / **"Didn't allow on Studio Mac."** · code · primary **Close**                                                                                                     | Only on a valid `dorkos.stepup.done` with `ok: true` (§4.7). The outcome words come from the statement's own `decision`, not from the message.                                                                                                                                                                                                                                                     | `done`                    |
| 8d  | **Done, Mac refused**        | Page    | Alert icon · title **"Studio Mac didn't accept it."** · **"Nothing was allowed. Try again in Private."** (deny: **"Scout is still waiting. Try again in Private."**) · **Close**                                                                        | `dorkos.stepup.done` with `ok: false`. Never offers a retry here: a retry is a new statement from the card.                                                                                                                                                                                                                                                                                        | `done-refused`            |

### 4.2 Interruptions and failures

| #   | State                                                    | Surface | Copy                                                                                            | Notes                                                                                                                | Mock        |
| --- | -------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------- |
| 9   | **Window blocked**                                       | Card    | **"The browser blocked the passkey window. Allow pop-ups here, then try again."**               | `window.open` returned null. `role="alert"`, focus stays on the button tapped.                                       | `blocked`   |
| 10  | **Browser can't open it** (in-app browsers in chat apps) | Card    | **"This browser can't open the passkey window. Open Private in Safari or Chrome."**             | Same detection as 9 when the user agent is a known in-app view. Same layout as 9.                                    | `blocked`   |
| 11  | **Cancelled** (OS sheet dismissed)                       | Page    | **"The passkey didn't finish. Try again, or use your phone."** · primary **Allow with passkey** | Statement still live, same code. Sheet unchanged. If the person then closes the window: card back to Ready, no line. | `cancelled` |
| 12  | **Window closed**                                        | Card    | none                                                                                            | Back to Ready, focus on the button that opened it. They chose it; they know.                                         | `card`      |
| 13  | **Check failed**                                         | Card    | **"The passkey check didn't pass. Nothing was allowed. Try again."**                            | `RELAY_APPROVAL_PROOF_FAILED`. `role="alert"`.                                                                       | `failed`    |
| 14  | **Expired**                                              | Card    | **"This took too long. Nothing was allowed. Try again."**                                       | 120 s statement or `RELAY_APPROVAL_EXPIRED`. Page at 0:00 posts `cancel {reason:'expired'}` and closes.              | `expired`   |
| 15  | **Already answered**                                     | Card    | **"Answered on Studio Mac."** or **"Scout isn't waiting for this anymore."**                    | `RELAY_APPROVAL_NOT_PENDING`; card leaves.                                                                           | —           |
| 16  | **Too many open**                                        | Card    | **"Too many approvals are open. Finish one first."**                                            | `RELAY_TOO_MANY_APPROVALS` (8 live).                                                                                 | —           |
| 17  | **Lost the Mac mid-check**                               | Card    | **"Lost Studio Mac before it answered. Nothing was allowed. Try again."**                       | A reconnect burns every live statement.                                                                              | —           |

Each new try gets a **new statement and a new code**; the card's code changes to match. For any failed Don't allow, "Nothing was allowed" reads **"Scout is still waiting."** Rows 15 to 17 reuse the `failed` layout (one alert line).

### 4.3 Passkey missing

| #   | State                                  | Surface | Copy                                                                                                                                                                                                                                      | Notes                                                                                                                                                                                                                                                                       | Mock        |
| --- | -------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| 18  | **No built-in passkey on this device** | Page    | Above the primary: **"This device has no built-in passkey. You'll scan a code with your phone."**                                                                                                                                         | `isUserVerifyingPlatformAuthenticatorAvailable()` is false. Primary unchanged; the OS sheet opens on the phone-or-key choice.                                                                                                                                               | `nobuiltin` |
| 19  | **Passkey is on another device**       | Page    | Title **"No passkey for Studio Mac here?"** · **"Your passkey may be on another device."** · **"Choose "Use a phone or tablet", then scan with your phone."** · **"Or answer on Studio Mac itself."** · code · **Try again** · **Cancel** | Shown after the OS returns `NotAllowedError` with no assertion. Try again re-opens the OS sheet, same statement. "Answer on Studio Mac" is text, not a link: nothing here to send you to. Never offers to save a passkey on this device. Public computers: the same screen. | `elsewhere` |
| 20  | **No approvals passkey on the Mac**    | Card    | **"To answer from the web, add a passkey on Studio Mac."** · **"Settings › DorkOS account › Chat from the web › Approvals from the web"** · **"Until then, answer it on the Mac."** · **Open chat**                                       | From `approvalsPasskey: false`, before any tap. No answer buttons, no code. Muted, not an error. Path reads **"Settings › Your devices › Approvals from the web"** once D ships; the string comes from state (checklist 9.4).                                               | `none`      |

### 4.4 Not answerable here, away, offline

| #   | State                   | Surface | Copy                                                                                                                                                  | Mock               |
| --- | ----------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| 21  | `atMacBecause: lasting` | Card    | **"Changes to what agents may do are answered on Studio Mac."**                                                                                       | `atmac` layout     |
| 22  | `connected-app`         | Card    | **"Connected-app actions are answered on Studio Mac."**                                                                                               | `atmac` layout     |
| 23  | `protected`             | Card    | **"This changes a settings or startup file. Answer it on Studio Mac."**                                                                               | `atmac`            |
| 24  | `too-large`             | Card    | **"Too large to show whole here. Answer it on Studio Mac."**                                                                                          | `atmac` layout     |
| 25  | `other`                 | Card    | **"Answer this on Studio Mac."**                                                                                                                      | `atmac` layout     |
| 26  | Mac away                | Card    | **"Studio Mac is away."** / **"Scout is waiting until it's back."** Buttons disabled; if time runs out: **"This ran out while Studio Mac was away."** | `away`             |
| 27  | Browser offline         | Card    | **"You're offline."** / **"Answer when you're back."**                                                                                                | `offline`          |
| 28  | Page offline            | Page    | **"Can't reach Private. Check your connection and try again."** Primary disabled until `online`.                                                      | `cancelled` layout |
| 29  | Mac too old             | Card    | **"Studio Mac needs an update to take answers from the web."** No buttons.                                                                            | `atmac` layout     |

Rows 21 to 25 keep **Open chat**. When B5 ships with Full control on, add **Open on Studio Mac**, never before.

### 4.5 A computer's own app over Remote Access (often from a phone)

The shipped "Confirm it's you" sheet, with a passkey added. The passkey runs in the same passkey window on the approve origin, so people learn one place (§9 D5).

| Case                                   | Copy                                                                                                                                                        | Mock          |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Passkey or password (P list, DOR-3648) | Primary **"Allow with passkey"** (or the action, e.g. **"Create key with passkey"**) · text button **"Use password instead"**                               | `remote`      |
| Passkey only (DOR-3649)                | Note **"Lasting changes need your passkey."** No password option.                                                                                           | `remote-only` |
| No approvals passkey on this computer  | **"This needs a passkey. Add one at Studio Mac first."** · **"Settings › DorkOS account › Chat from the web › Approvals from the web"** · primary **Close** | —             |
| Over Wi-Fi                             | Unchanged: **"Answer at your computer or over Remote Access."** Don't allow still works.                                                                    | `wifi`        |

**Contract (Security Q4 condition):** this is a **third statement type** inside the signed bytes (`t`), next to `dorkos.relay.approval.v1` and `dorkos.relay.passkey-enrol.v1`. Each verifier refuses every other type. Tests, both ways: a relay-approval assertion is refused as a Remote Access step-up, and a step-up assertion is refused as a relay approval. The page renders it with the same rows 4 to 19.

### 4.6 The approve page, all of it (for Cloud, CLD-445)

One list so the page can be built from this section alone. v0.9's numbering, which Cloud asked about, maps like this:

| v0.9 §          | v1.0 rows   | What's final                                                                                                                  |
| --------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------- |
| §3.2 loading    | 2           | Copy, skeleton, 10 s line, never a computer name before bytes                                                                 |
| §3.4 approve    | 4, 4b, 5    | Title, action + agent label, input box, code it computes itself, "Asked from", countdown, honest-limit line, long-input count |
| §3.7 success    | 8b, 8c, 8d  | Sent → Done only on a valid `dorkos.stepup.done`; refused variant                                                             |
| §3.8 cancelled  | 11 (and 28) | Copy; primary is a fresh tap on the same statement                                                                            |
| §3.10 elsewhere | 18, 19      | No built-in passkey line; passkey-on-another-device screen                                                                    |

**Page rules:**

- **Renders only the statement.** Decode with `decodeStepUpStatement`; refuse anything that fails the schema (the page shows **"This request can't be shown. Nothing was allowed."** and **Close**, and **posts nothing**: with no decoded statement there is no `hubOrigin` to send to and no `challengeId` for a valid `cancel`, and `'*'` is never a target. When the person closes it, the card returns to Ready by row 12). Every string escaped; control and bidi characters shown visibly (C3).
- **Messages in:** `dorkos.stepup.request` only from `window.opener`, `event.origin === statement.hubOrigin` once decoded (the first request is checked against the hub origin after decoding; any later message from another origin or source is dropped). `dorkos.stepup.done` under §4.7's rules.
- **Messages out:** `ready` on load; `result` or `cancel` only to `window.opener` with `targetOrigin = statement.hubOrigin`. Esc and Cancel post `cancel {reason:'dismissed'}`, then close. 0:00 posts `cancel {reason:'expired'}`, then closes.
- **WebAuthn:** `navigator.credentials.get` with `rpId = statement.rpId`, `allowCredentials = statement.credentialIds`, challenge from `stepUpChallenge`, `userVerification: 'required'`. Starts on tap only.
- **Theme:** follows `prefers-color-scheme` (no session to read a setting from).

### 4.7 `dorkos.stepup.done` (new message, display only)

Added to `StepUpMessageSchema`: `{ type: 'dorkos.stepup.done', challengeId, ok: boolean }`. The hub page sends it to the window after the Mac answers the proof (`ok` = the Mac accepted it). The approve page accepts it **only** when `event.source === window.opener`, `event.origin === statement.hubOrigin` from the signed statement, and `challengeId` matches. It never starts a passkey and never changes what the Mac does; if it never arrives, the page stays at row 8b (Security Q5). Contract owner: DorkOS Code, in step 4's PR, alongside DOR-4759.

## 5. Enrolment consent (at the Mac)

Shown at the Mac when adding an approvals passkey, above **Add passkey**:

1. **"Approvals you sign with this passkey are shown to you by dorkos.ai."**
2. **"Studio Mac checks every signature. No answer from the web counts without it."**
3. **"Studio Mac trusts dorkos.ai to show you what you're signing."**

Self-hosted: the pinned approve origin's host replaces "dorkos.ai".

**Shipped strings that say "hub" (fix in step 4's PR, spec open question 8):**

| Where                                | Today                                                                   | New                                                                                     |
| ------------------------------------ | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `ApprovalPasskeys.tsx` (description) | Approve tool calls from your hub with a passkey made for this computer. | **Answer this computer's approvals from Private on the web, with a passkey made here.** |
| `WebAccessSection.tsx`               | Unlink from your hub?                                                   | **Unlink from Private?**                                                                |
| `session-relay-passkeys.ts`          | Link this computer to your hub first.                                   | **Link this computer to Private first.**                                                |
| `session-relay-passkeys.ts`          | This hub doesn't name an account yet.                                   | **Private isn't tied to a DorkOS account yet.**                                         |
| `session-relay-passkeys.ts`          | The approve page can't be your hub itself.                              | **The approve page needs an address apart from Private.**                               |

## 6. Layout, themes, phone, access, motion

**Layout.** Card: no new container, border or colour; the only new ink is the error tone on rows 9 to 17. Sheet: the AlertDialog (`max-w-md`; bottom sheet on phone with safe-area padding). Page: one centred column, `max-width: 28rem`, 24px padding (16px phone), the DorkOS wordmark small (14px) at top, no nav, no account menu. The input box is the only tinted surface (foreground at 5% light, 8% dark). The address bar is the trust signal, so nothing on the page imitates one.

**Light and dark.** Both from `packages/ui/tokens.css`; off-white and near-black, never pure. Error ink and the code's mono text meet 4.5:1 in both (measured, §10).

**390.** Card buttons stack full width at 44px, Allow first; Open chat drops to a text button below. Page input box `max-height: 40dvh` so the code and the primary stay above the fold. The code row wraps whole, never truncates. Primary is full width on every size.

**Keyboard and focus.** Card: Allow → Don't allow → Open chat. Sheet: AlertDialog focus trap, **Esc = Cancel**, focus returns to the button that opened it. Page: focus starts on the title (`tabindex=-1`), then the input box (`role="region"`, `aria-label="The request"`, `tabindex=0`), then the primary, then Cancel; **Enter** on the primary starts the passkey, **Esc** cancels and closes. On rows 8c/8d focus moves to **Close**. System focus ring on every stop.

**Live status.** Waiting, Checking and Sent lines are `role="status"`; rows 9 to 17 and 8d are `role="alert"`. The countdown is `aria-live="off"`, announced at start and at 0 only. Request codes use the shipped `RequestCode` (each character labelled).

**Motion.** Sheet: the AlertDialog's own enter and exit (200ms ease-out in, 150ms ease-in out). Card state changes are instant; text people are about to read never animates in. The page has no entrance motion: a new window should feel solid, not staged. Only the button press (scale 0.98, 80ms). No shake on failure, no pulse on the code, no animated ✓; the words are the feedback. Reduced motion: `animation: none` everywhere.

## 7. Activity and audit lines

| Event              | Activity line                                                                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Allowed            | **Allowed once for Scout: Run a command · from Private on the web · with passkey "MacBook passkey" · Request K7MR-4XQ9-HT3W**                              |
| Didn't allow       | **Didn't allow for Scout: Run a command · from Private on the web · with passkey "MacBook passkey" · Request K7MR-4XQ9-HT3W**                              |
| Check failed       | **A passkey answer for Scout didn't pass the check. Nothing was allowed. · Request K7MR-4XQ9-HT3W**                                                        |
| 3 failed in 10 min | Desk notice: **"3 passkey answers from the web failed on Studio Mac."** / **"If that wasn't you, sign Private out everywhere."** · **Sign out everywhere** |

**The 3-in-10 count is kept on the Mac**, never the hub (the hub could drop failures; Security Q6). The Mac's audit stores the input hash, never the input. The passkey's label (set at the Mac) is what people recognise; the shipped id tail tells two same-named keys apart.

## 8. What each owner builds

- **DorkOS Cloud (CLD-445):** the approve page, §4.6 and rows 2, 4, 4b, 5, 8b, 8c, 8d, 11, 18, 19, 28. Mocks: `loading`, `approve`, `approve-deny`, `approve-long`, `nobuiltin`, `os-prompt`, `sent`, `done`, `done-refused`, `cancelled`, `elsewhere`.
- **DorkOS Code (step 4):** the card and sheet states (rows 1, 3, 7, 8, 9 to 17, 20 to 29), the display flags, `dorkos.stepup.done` in the contract (§4.7), `agentName` (DOR-4759), the third statement type and its two-way tests (§4.5), the Mac-side 3-in-10 count, the "hub" string fixes (§5).
- **DorkOS Security:** final read done 2026-12-03: PASS, no Musts (`reviews/b4-design-spec-v1.0-final.md`). D11 to D13 confirmed.

## 9. Decisions (every v0.9 and draft question, closed)

| #   | Question                                                                | Decision                                                                                                                                                                                                                                                                                               | Decided by                                                       |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| D1  | Map wording: is any Mac card answerable from the web without a passkey? | **No.** Passkey for every web answer to a Mac card; tap for Cloud-agent cards; DOR-3649 passkey only on a computer's own app.                                                                                                                                                                          | Security, Q1 (2026-11-19)                                        |
| D2  | Expose `webAnswerable`, `atMacBecause`, `approvalsPasskey` to the hub?  | **Yes, display only.** The Mac re-checks on respond; the client never skips a check on a flag.                                                                                                                                                                                                         | Security, Q2                                                     |
| D3  | Request code on the approve page?                                       | **Yes.** The page computes it from the bytes it shows, never shows a handed code. Honest-limit line stays.                                                                                                                                                                                             | Security, Q3                                                     |
| D4  | `dorkos.stepup.done`?                                                   | **Add it, display only** (§4.7): opener + `hubOrigin` from the statement + matching `challengeId`; never starts a passkey; absence changes nothing.                                                                                                                                                    | Security, Q5                                                     |
| D5  | One passkey window for Remote Access step-ups too?                      | **Yes, with domain separation:** statement type inside the signed bytes, each verifier refuses the other, tested both ways (§4.5).                                                                                                                                                                     | Security, Q4; designer                                           |
| D6  | Failed-proof alert threshold?                                           | **3 in 10 minutes, counted on the Mac.**                                                                                                                                                                                                                                                               | Security, Q6                                                     |
| D7  | Deny on the web signed?                                                 | **Yes, for B4.** Not a Must; a forged deny only narrows. Checklist 5.5 now says it covers denies at the computer and over Wi-Fi, not web answers (line added 2026-12-03).                                                                                                                              | Security, Q7                                                     |
| D8  | `agentName` in the statement?                                           | **Yes, optional** (DOR-4759): the Mac's stored display name, escaped, shown as the label "· asked by Scout"; the command is the main text. The page works without it.                                                                                                                                  | Code (DOR-4759), Security (Q8 note), Cloud agreed                |
| D9  | Settings path for "no approvals passkey"                                | **"Settings › DorkOS account › Chat from the web › Approvals from the web"**, "Your devices" once D ships, from state.                                                                                                                                                                                 | Code (2026-11-19)                                                |
| D10 | Who builds the approve page?                                            | **DorkOS Cloud, CLD-445.**                                                                                                                                                                                                                                                                             | Code (2026-11-19)                                                |
| D11 | Verbs: C3 says "Approve/Deny"                                           | **Allow / Don't allow** (app vocabulary, same rule: the decision is the verb).                                                                                                                                                                                                                         | Designer; Security confirmed (2026-12-03)                        |
| D12 | Long input: scroll or fold?                                             | **Scroll, with a character count shown whenever the box overflows (`scrollHeight > clientHeight`), card and page; primary stays enabled.** Nothing is ever cut or folded (meets C3's "never truncate silently"). Over 256 KB is never web-answerable anyway.                                           | Designer; Security confirmed with the overflow rule (2026-12-03) |
| D13 | Enrolment consent words (§5)                                            | **As written in §5,** line 2 reworded by Security ("No answer from the web counts without it": a tap at the desk still approves).                                                                                                                                                                      | Designer; wording fix by Security (2026-12-03)                   |
| D14 | No in-place passkey add on the web for Mac approvals                    | **Confirmed.** Row 20 sends people to the Mac. The in-place add stays for the account passkey on dorkos.ai (CLD-403).                                                                                                                                                                                  | Security threat model C2                                         |
| D15 | The map rule, reworded for Dorian                                       | "Only person-only or destructive" reads as **"only the kinds the Mac allows from the web, and those always ask for a passkey."** This is what's built and what Security requires (C1), so it doesn't wait on a yes. Raised to Dorian through the PM as information; if he wants a change, it's a v1.1. | Security C1 + designer; PM informs Dorian                        |

Not decided here, and not blocking: whether the in-app-browser list (row 10) needs more user agents than the ones Code already detects. Code owns it.

## 10. Mocks

`mocks/index.html?screen=<id>&theme=light|dark`, served on 8766 (loopback). `shoot.mjs` re-shoots and measures (`shots/measure.md`). Each screen in light, dark, 390, 390 dark and 375×667. Measured 2026-12-03: contrast ≥ 4.5:1 everywhere, phone targets ≥ 44px, icons 20px, no sideways scroll; the only floor hits are the aria-hidden avatar initials (accepted exception).

| id             | Rows     | id            | Rows                     |
| -------------- | -------- | ------------- | ------------------------ |
| `card`         | 1, 12    | `blocked`     | 9, 10                    |
| `waiting`      | 3        | `failed`      | 13, 15–17                |
| `loading`      | 2        | `expired`     | 14                       |
| `approve`      | 4, 5     | `elsewhere`   | 19                       |
| `approve-deny` | 4 (deny) | `none`        | 20                       |
| `approve-long` | 4b       | `atmac`       | 21–25, 29                |
| `nobuiltin`    | 18       | `away`        | 26                       |
| `os-prompt`    | 6        | `offline`     | 27                       |
| `checking`     | 7        | `remote`      | §4.5 passkey or password |
| `success`      | 8        | `remote-only` | §4.5 passkey only        |
| `sent`         | 8b       | `wifi`        | §4.5 Wi-Fi               |
| `done`         | 8c       | `activity`    | §7                       |
| `done-refused` | 8d       | `cancelled`   | 11, 28                   |

## Changelog

- **v1.0.1 (2026-12-03, FINAL):** Security's final read: PASS, no Musts. Folded in its three Shoulds: overflow count by `scrollHeight > clientHeight` on card and page (rows 1, 4b, D12); consent line 2 reworded (§5, D13); the undecodable-statement state posts nothing (§4.6).
- **v1.0 (2026-12-03, FINAL):** Folded in Security's answers to Q1–7 and its Q8 note, and Code's Q8–10. Added §4.6 (the approve page in one place, with the v0.9 § map Cloud asked for), §4.7 (`dorkos.stepup.done` contract), the third statement type and its tests (§4.5), rows 4b, 8c, 8d and the agent label, and §9 decisions with owners. Checklist 5.5 scoped. Mocks re-shot with Studio Mac and the final copy; 6 new screens (`approve-long`, `nobuiltin`, `sent`, `done`, `done-refused`, `blocked`). This note is late: it was due 2026-11-25.
- v0.9 (2026-11-19): draft, rebased on Security's B4 threat model (C1 to C6).
