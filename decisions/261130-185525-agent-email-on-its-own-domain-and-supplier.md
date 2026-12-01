---
id: 261130-185525
title: Agent email runs on its own domain and its own supplier, apart from the app's own mail, with a second supplier kept ready
status: proposed
created: 2026-11-30
spec: null
superseded-by: null
amends: []
---

# 261130-185525. Agent email runs on its own domain and its own supplier, apart from the app's own mail, with a second supplier kept ready

## Status

Proposed (architect, 2026-11-30), recording the operator's direction of the same day. **Nothing is being built yet.** It is accepted when the test under "Next steps" has run and the operator has read its result.

It replaces the note of 2026-10-24 at the top of `research/20261006_email-phone-first-class.md`, which chose one supplier (Resend) for both directions. No decision record held that choice.

## Context

An agent on the hosted service gets an email address of its own, and mail to it must arrive while the person's computer sleeps. Two kinds of mail leave DorkOS, and they are not alike:

- **The app's own mail**: sign-in links, receipts, notices. Low volume, written by us, and it must always arrive.
- **Agent mail**: written by agents, to anyone, in any volume a person's work needs. It is the kind most likely to be marked as unwanted.

Cloudflare receives and sends mail from small programs that run at its edge: receiving has been offered for years, and sending is newer and still marked beta by them. The site's newsletter (ADR `260707-025214`) and the hosted service's own mail use Resend.

## Decision

1. **Agent mail and the app's own mail never share a domain or a sending reputation.** An agent that sends badly cannot stop a sign-in link from arriving.
2. **Agent mail is sent and received through Cloudflare's mail service.** Received mail goes to a small edge program of ours. This holds only if the test below shows it can all be set up and run by API, with no hand steps in a dashboard.
3. **The app's own mail stays on Resend.**
4. **Resend is the fallback for agent mail, and it is kept ready, not only named.** Agent mail goes through one port in the code with the two suppliers behind it, and the fallback's records are set on the agent mail domain before the first address is given out. We fall back when agent mail lands in spam, when the daily sending limit we are given is too low, or when a beta change breaks us.
5. **Agent addresses live on one mail domain, `dorkos.email`.** It is registered and used for nothing else.
6. **One rule catches all mail for the domain and hands it to our program.** Our own table says which addresses exist; mail for any other address is turned away while the sending server is still connected. We do not make one routing rule for each agent.
7. **DorkOS keeps received mail until the agent's home picks it up.** The supplier stores nothing for us. How long a picked-up message is kept is still to choose.
8. **Agents start with low sending limits**, for each agent and each account, raised with use.

### Still to choose

- **The shape of an address.** Either the space is part of the name before the `@` on the one domain (the choice of 2026-10-24), or each space is a subdomain. The pick is the first, because rule 6 then needs one rule and one set of sending records.
- **How long received mail is kept** after it is picked up.
- **The limits of rule 8**, as numbers.

### Next steps

Nothing here starts until the operator says go. The test spends money with the supplier, so it is the operator's to approve.

1. **A short test on `dorkos.email`**, with everything done by API: add the domain for sending; set the one catch-all rule to our program; turn away mail for an address that does not exist and read what the sender sees; learn the daily sending limit a new account gets; receive the events for a bounce; and send to the large mailbox hosts and read where the mail lands.
2. **Write down the result** against rule 2's condition. If a hand step is needed, or mail lands in spam, rule 4 applies and agent mail starts on the fallback.
3. **Then** the port, the store for received mail, and the first address, as steps of the hosted service's work.

## Consequences

### Positive

- The app's sign-in mail is safe from anything an agent sends.
- Received mail does not use up what we may send, and mail for a made-up address never reaches a store.
- Mail runs beside the rest of the hosted edge, with one fewer kind of place to operate.

### Negative

- Sending rests on a service its maker still calls beta, with no published daily limit. Rule 4 is the answer, and it costs keeping a second supplier's records and code in working order.
- We build what a mailbox product would give: the store for received mail, and which message answers which. DorkOS already has conversations, so the second is small.
- Two suppliers for mail, for two different jobs, is one more thing to explain.

## Alternatives considered

- **One supplier, Resend, for both directions** (the note of 2026-10-24). Simplest. Rejected as the first choice because received mail and sent mail are counted together there, and mail for an address that does not exist cannot be turned away at the door.
- **Cloudflare to receive and Resend to send.** The architect's pick on 2026-11-30, since sending is the half still in beta. The operator chose one supplier for agent mail with the other kept ready; rule 4 keeps the same safety.
- **Agent mail on the app's own mail domain.** Rejected by rule 1.
