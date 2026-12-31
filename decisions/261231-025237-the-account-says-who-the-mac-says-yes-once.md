---
id: 261231-025237
title: Another device reaches your Mac when the account says who and the Mac says yes once
status: accepted
created: 2026-12-30
spec: null
superseded-by: null
amends: [261015-125850, 0320]
---

# 261231-025237. Another device reaches your Mac when the account says who and the Mac says yes once

## Status

Accepted (owner decision, 2026-12-30). **Planned, not built.** Until each part ships, the rules it changes still govern. The Community Space opening does not wait for any part of this.

**Amends** (each stays Accepted):

- [261015-125850](261015-125850-this-computer-and-other-devices.md), in three places:
  - The rejected alternative **"Continue with DorkOS" as the Mac's sign-in**: "Rejected for launch: it would merge the two identities ADR 0319 keeps apart and make Cloud a way in to the Mac. It may come later behind a Mac-side switch". Part two below is that later version, behind that switch. The two identities stay apart: the Mac only checks that the account asking is the one the Mac is signed in to.
  - Rule 10's "the trusted screen shows a matching number". The person will type the new device's code into the Mac instead of comparing two numbers. The rest of rule 10 stands.
  - The Neutral line that puts Touch ID, passkeys and "Continue with DorkOS" at the Mac "after launch". Their order is now the one in this record.
- [0320](0320-optional-local-login-required-on-exposure.md): "enabling exposure (tunnel or non-loopback bind) hard-requires creating the owner account first". Exposure will still need proof of the owner. That proof may be a Touch ID passkey that the server checks, not only a password. A fingerprint prompt that the server cannot check does not count.
- Spec [`your-dorkos-on-the-web`](../specs/your-dorkos-on-the-web/02-specification.md), step C11 (DOR-2960; its account part is DOR-5359): "never a Mac's own sessions". See "Sign out everywhere" below.

**Kept from 261015-125850:**

- Rule 5: a sign-in stays bound to the route that made it. A passkey belongs to one address. One approval may cover a second encrypted address only if the device makes a passkey there during that approval.
- Rule 6: a device on a plain, unencrypted network address keeps its lower level, and its sign-in lasts 7 days.
- Rules 8 and 10: adding a device needs a session at the computer. An approved device cannot approve another one.

[0319](0319-account-first-cloud-identity-device-link.md) stands: people are never moved between the two lists. Rule 5 of [261015-042933](261015-042933-everything-is-a-space-hubs-space-servers-and-agent-computers.md) stands: the Mac stays in charge.

## Context

A person who has a DorkOS account also needs a separate owner password to reach their own Mac from another device. That is one more password to make and remember. The simplest fix would let the account open the Mac by itself, but then whoever controlled the account service could open every such Mac. So the account should be able to say who is asking, and the Mac itself should still have to say yes.

## Decision

We will let another device in with two answers. **The account says who is asking. The Mac says yes, once per device.**

The new device will show a code. The owner will type that code into the Mac app and confirm with Touch ID. The device will then hold a passkey for the Mac's address, so it can come back without another trip to the Mac.

Using the Mac at the desk does not change, and it needs no account.

### Two parts

1. **Part one: the Mac approves each device.** This is for everyone, with or without a DorkOS account. The owner types the code into the Mac app and uses Touch ID. Reaching the Mac from the internet still needs the computer password at this stage.
2. **Part two: the account says who is asking.** The device signs in with the DorkOS account first, and then the Mac approves it. This sits behind a switch at the Mac. The Mac accepts only the account it is signed in to.

### The computer password becomes optional

The "computer password" is the owner password of ADR 0320. Once part two ships, a person will need or want one in three cases:

1. They have no DorkOS account and want to reach the Mac from the internet.
2. They want a backup, so they can let a new device in while they are away from the Mac.
3. Their computer has no Touch ID, and they choose the password as the way it says yes.

A computer with no Touch ID can also say yes with a passkey used in a browser at that computer. A server with no screen can print a one-time code. That code is made only when someone asks for it. It works once, for ten minutes, for one waiting device, and is never printed at every start.

A Mac that is opened to the internet with no computer password must have the account switch on.

### Sign out everywhere

Step C11 says that signing out of the account everywhere never ends a Mac's own sign-ins. We will add a separate tick, "also cut off devices reaching my Macs", **off by default**. It ends only the devices that got in by the account route. Devices that used the computer password stay the Mac's own. The Mac's own "sign out all" stays a control at the Mac (rule 8).

The account service may end or pause a device's access. It may never add or restore it.

### What ends an approval

- The owner removes the device at the Mac. This works with no internet.
- The Mac signs out of the account, or signs in to a different one. This ends the approvals made with the old account.
- The owner uses the tick above, for devices on the account route.
- The device goes unused for a year, or the Mac's address changes.
- The account is recovered after everything was lost. Each Mac then approves its devices again.

An account change that nobody has confirmed stops new approvals. It leaves approved devices alone.

### What must be true first

- **Part one:** a small test shows that Touch ID in the Mac app can make a passkey the server can check. If the test fails, a browser passkey or the computer password says yes instead.
- **Part two:** part one has shipped. The account service can sign what a fresh sign-in proved, and can tell a Mac about a sign-out. The spec settles M1 to M4. A passkey for a Mac's address has been tested on real phones.

We expect the passkey to follow a person to their next phone, as passkeys usually do. We will not promise it until that test passes.

### Security's conditions

Security agreed to both parts on 2026-12-30, with these conditions.

**Both parts:**

- **M3. One code, typed at the Mac.** The Mac approves only the request that shows that code. Open requests and wrong codes are limited, and a denied device must wait before it asks again.
- **C9. Every approval, refusal and removal goes in the audit trail**, with the device's name and who approved it.

**Part two:**

- **M1.** A fresh sign-in must carry a signed statement of what was proved and when.
- **M2.** An emailed code only makes a new account or finishes joining on one. It never signs in to an account that already has something on it.
- **M4. An approved device holds a key, not only a sign-in.** The key is a passkey for the Mac's exact address, and the Mac checks it. The sign-in lasts hours, and the passkey renews it.
- **C4. Each Mac has its own registration with the account service**, with one exact return address. It follows the same owner rules as a person's DorkOS on the web.
- **C5. The Mac knows the account by the account service and the account's fixed id**, never by email. The first person to sign in never becomes the owner.
- **C6. A big action from an approved device asks for that device's own passkey**, never for the account. At the Mac it asks for Touch ID or the computer password.
- **C7. A backup computer password used from away also needs the authenticator code**, for anyone who has one.
- **C8. A device on a plain, unencrypted address stays at the lower network level**, because a passkey cannot work there. The app says so.

## Consequences

### Positive

- Most people with a DorkOS account will never make a computer password.
- The account service cannot add a device to a Mac by itself.
- A person with no DorkOS account gets the same approval step, with no account mentioned.
- A device the Mac has approved keeps working when DorkOS sign-in is down.

### Negative

- A new device that does not share the person's passkeys waits until they are at the Mac, unless they set a backup password.
- This does not stop a compromised account service from acting inside a session that is open at that moment. Rule 5 of 261015-042933 already asks us to say plainly what a compromised account service can still do.
- There are more ways for a computer to say yes, and each needs its own tests: Touch ID, a browser passkey, the computer password and a printed code.
- Passkeys belong to one address, so a Mac whose address changes must approve its devices again.

## Alternatives considered

- **The account alone opens the Mac, behind a switch.** Rejected: it is simpler for the person, but whoever controlled the account service could open every Mac that has the switch on.
- **Keep a computer password for everyone.** Rejected: it keeps a password that a person with a DorkOS account does not need.
- **Stop after part one.** Rejected: people who use the account would still need the second password to reach their Mac from the internet.
