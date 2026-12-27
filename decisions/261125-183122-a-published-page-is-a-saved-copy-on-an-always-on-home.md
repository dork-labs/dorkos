---
id: 261125-183122
title: A published page is a saved, versioned copy on an always-on home, and a published mini app is a live app that runs there in a sealed box of its own
status: accepted
created: 2026-11-25
spec: null
superseded-by: null
amends: [261015-042933, 261124-194115, 261125-113808]
---

# 261125-183122. A published page is a saved, versioned copy on an always-on home, and a published mini app is a live app that runs there in a sealed box of its own

## Status

Accepted (operator decision, 2026-11-25). Asked whether publishing and sharing what agents make should be written into the architecture now or left for later, he answered: "I would like us to write this into the architecture now, and sequence it relative to the other items instead of just marking it later."

What is his, from the same day:

- **The words** (rule 1): two things are made, mini apps and docs; publishing one gives a page; publish and share are the two things a person does ("simple, straightforward, easy to understand, and I'm on board with it").
- **A new page is private** (rule 4): "we should follow whatever the standard is", and comparable products start a new page private and make public sharing a step its owner takes.
- **One home, one copy** (rule 3), **an agent needs a yes to widen who sees a page** (rule 5) and **anything of the viewer's uses the viewer's own account** (rule 9): put to him as proposals, and he agreed to each.
- **A published mini app is a live app** (the first two sentences of rule 7). The architect had proposed that a published mini app show its page only. He changed that: "when you publish a mini app, that mini app should actually be able to be used on the web by anybody that is shared with. So for example, if my mini app is a game, then anybody should be able to play that game once it's published. So mini apps should be live apps that have the possibility of running on the web even for people that haven't or don't use DorkOS." He added that how it works is still to be figured out.

Security read the trust rules on 2026-11-25 and agreed them, with edits that are in: the card in rule 5 and when an agent manager's yes counts, and what "apart" means in rule 7.

What is the architect's design for those answers, not yet confirmed by him rule by rule: rules 2, 6, 8, 10 and 11; where a published mini app's server half runs and the sealed box (the rest of rule 7); and the three stages under "How it is built".

**Amends**, each of which stays Accepted. (The three cases below were withdrawn on 2026-11-30; see the amendment of that date. They are kept here as the record of what was decided on 2026-11-25.)

- [261015-042933](261015-042933-everything-is-a-space-hubs-space-servers-and-agent-computers.md): its rule 3 says a person's DorkOS in the cloud runs no agents. That stands. It gains one job: it holds the pages that person published, and it runs a published mini app's server half in a sealed box of its own.
- [261124-194115](261124-194115-your-mac-is-the-home-of-your-private-space.md): its consequence that the cloud holds "the agents such a person chooses to run in the cloud, and nothing else" gains one more case. The cloud may also hold the pages that person published.
- [261125-113808](261125-113808-an-agent-that-runs-in-the-cloud-has-its-home-in-the-cloud.md): its sentence that a person's DorkOS in the cloud "still keeps no copy of anything that lives on that computer", and its rule 6, "the cloud holds only what lives there", both gain the same case. A published page is a copy its owner chose to place in the cloud. It is outside the private space, and the private space itself still has one home and no second copy.

**Builds on:** [261006-235238](261006-235238-one-dorkos-server-in-every-size.md) (one DorkOS server in every size, and pushing what you made to another one), [261122-173853](261122-173853-one-space-model.md) (a space holds its members' data), [261124-150519](261124-150519-what-may-go-in-the-core-mini-apps-and-one-wake.md) (mini apps and the core test), [261122-124821](261122-124821-one-dork-reference-ids-for-machines-addresses-for-people.md) (one reference for every thing), and the API records `261123-170830` to `261123-170833` (every action is defined once, as a capability).

## Context

Agents in DorkOS make two kinds of thing a person wants to show someone else: mini apps (a dashboard, a tracker, a game, a small tool) and docs. Today both stay inside the DorkOS that made them. The story has promised publishing since October 2026, and the research is done (`research/20261006_one-server-sync-publish-identity.md` section 3, `research/20261006_push-to-another-instance.md`), but the target architecture had no place for it and the roadmap listed it under "later" with no order.

Three things changed since that research. A person's own computer is the home of their private space, and an agent that runs in the cloud has its home in the cloud, with no sync between the two. Every action is now defined once as a capability, so the command line, the HTTP API and agent tools come from one definition. And other products have shown the shape people expect: a page made by an agent that is private until its owner shares it, has versions, and uses the viewer's own account for anything of the viewer's.

A first plan is already in the tracker (DOR-4841, DOR-4842, DOR-4843): an agent publishes a folder of web files it wrote, such as a deck, as a link, with each page on a web address of its own and secret files never copied. This record is the decision that plan follows. Where the two differ, this record wins and the tickets are updated: a new page is private, and an agent needs a yes to widen who can open it.

A mini app has two halves. Its page half runs in a browser. Its server half, when it has one, keeps data, runs on a timer and talks to other things; inside DorkOS it runs in the server's own process by default, or as a limited process of its own when its manifest asks for one (`runtime: "subprocess"`, `apps/server/src/services/extensions/isolation/`).

## Decision

We will let a person or an agent publish a mini app or a doc as a **published page**: a saved, versioned copy with a link, kept on an always-on home, private until it is shared. A published mini app is a live app that anyone it is shared with can use.

"An always-on home" means a DorkOS that a link can always reach. It may sleep when idle, as a person's DorkOS in the cloud does, as long as opening a page wakes it or the page is served apart from it.

1. **Two things are made, and two things are done with them.** A person or an agent makes a mini app or a doc. To publish one makes a published page: a saved copy with a link. To share a page is to choose who can open it. A page is what publishing gives, not a third thing to make, and there is no umbrella name for "things agents make".
2. **A page is a saved copy, not a live view of the original.** Publishing saves a version. Publishing again saves a new version under the same link. A viewer sees the newest version unless the owner pinned one. The original is never synced to the page while someone edits it; live shared docs are their own item.
3. **A page lives on one always-on home.** That is the person's DorkOS in the cloud, or any DorkOS server where they may publish, including one they run. A page has one home and no second copy that drifts. It stays there until its owner moves it on purpose or takes it down, and its owner can always download it. A person with only a Mac has no place to publish until they have such a home, and the app says so at the moment they try.
4. **A new page is private.** Its owner alone can open it. From there the audience widens one step at a time: named people, the members of a space, anyone with the link, and listed in public where a search engine can find it.
5. **An agent may publish. An agent needs a yes to widen who can open a page.** Publishing and updating a page are ordinary actions an agent takes at its level. Widening the audience gives new access, so when an agent does it, it needs a yes from the Owner or the agent's manager, as `meta/PRINCIPLES.md` already says. The yes is given on a card, and the agent that asked can never answer its own card. A turn that read words from outside may ask, and the card says so. When the manager is an agent, its yes counts only from a turn that read no words from outside, and never from the asker itself or an agent the asker manages. Narrowing the audience needs no yes. Taking a page down deletes its files, so inside DorkOS it follows the Published pages permission, as publishing does (amended 2026-12-26).
6. **Publishing is defined once, as capabilities.** Publish, update, list and take down are capabilities in the one registry, so the command line, the HTTP API and agent tools all get them. The specification adds a reference kind for a page by amending ADR `261122-124821`, so a link to a page is written the same way everywhere.
7. **A published mini app is a live app.** Anyone it is shared with can use it on the web, with no DorkOS of their own. Its page half runs in the viewer's browser, in a sandbox, served from a web address apart from the app. "Apart" means a registrable domain that is not DorkOS's own and not the one the hosted service's sign-in pages use, with each page on an origin of its own, so no page can read or set their cookies or storage, or another page's. Its server half, when it has one, runs on the page's home in a sealed box of its own, with its own data and its own limits. A published doc has no code.
8. **A published mini app holds none of its publisher's power.** From its box it cannot reach the publisher's private space, agents, connections, sign-ins or secrets. The publisher may grant it one named thing at a time when publishing, shown in plain words, for example "this form may send my agent a message". Such a message takes the one path for sending to an agent (ADR `261124-150518`), and whatever arrives through a grant is marked as words from outside.
9. **Anything of the viewer's uses the viewer's own account.** A page that shows a viewer's own live data, or acts for them, does it through the viewer's own DorkOS and connections, with the viewer's yes, and asks again when a new version asks for more. A viewer with no DorkOS still gets everything the app does by itself.
10. **A viewer can take a copy.** "Open in your DorkOS" copies a page into the viewer's own space as their own mini app or doc. Code from someone else still needs a yes before it runs, as the trust model says.
11. **Limits and abuse controls come first.** A published app runs inside limits on what it may use. Reporting, scanning and takedown exist before any page can be listed in public.

### How it is built

In three stages, each useful by itself:

1. **Docs, mini apps that run fully in the browser, and plain web files an agent wrote.** A game, a calculator, a dashboard built from saved data, a deck, a report. These need no server half, so anyone a page is shared with can use it at once.
2. **Mini apps with a server half, in the sealed box.** A leaderboard, a sign-up sheet, a shared tracker.
3. **Mini apps that reach their publisher, by a grant.** A customer form that sends the founder's agent a message.

## Amendment (2026-11-30): the hosted home is a service of its own, DorkOS Publish

Operator decision, 2026-11-30. The eleven rules above stand, except what rule 3 and the sentence under the first paragraph of the Decision call a page's home on the hosted side. What changes is where a page lives there, and the order of the work.

1. **The hosted home of published pages is a service of its own, named DorkOS Publish.** It keeps and serves published pages apart from every DorkOS server. A person's DorkOS in the cloud no longer holds pages or runs a published mini app's server half; rule 3's "the person's DorkOS in the cloud" now reads "DorkOS Publish, on the person's account". A page still has one home and no second copy, and its owner can still download it or take it down. Pages stay up while a person's DorkOS sleeps, so nothing wakes for a viewer.
2. **Why a service of its own.** Published pages face the open web and may run code an agent wrote. That is a different trust level and a different lifetime from a DorkOS server, which is the test for a new service (`AGENTS.md`, "Where the system is going", rule 2).
3. **The contract is public and the service is not.** How a DorkOS publishes, updates, lists, sets who can open, and takes down a page on DorkOS Publish is a public contract in this repo, beside the hosted contract in `packages/cloud-api`. The service is built in the private repo and depends on that contract, never the other way. The app still builds, tests and runs without it.
4. **A server a person runs can still publish with no hosted service**, as rule 3 says. It does so by answering the same contract. That is a later step with its own design; it is no longer built first.
5. **DorkOS is one client.** Publishing stays defined once as capabilities (rule 6). Those capabilities make the copy, ask for the yes and write the audit record on the DorkOS side, then call the contract. A tool that is not DorkOS may call the contract too, with a key for its account.
6. **Our own use comes first, and people outside come last.** The first users are our own accounts. Sign-up from outside waits for the abuse controls of rule 11, and for a card on file, a way to report every page, scanning, and a way to switch off one page or one account.
7. **From the first day:** nobody publishes without an account, every page asks not to be indexed, and one switch takes a page or an account down.
8. **The first stage is narrower and comes sooner.** Static pages and docs, versions under one link, and three ways in for a viewer: a link sent by email to people on a page's list, a password, and anyone with the link. It does not wait for the items the specification listed as needed first, since the service stands apart from the app. Rule 4 holds: a new page is private. Mini apps with a server half and their own data (stage 2) and grants (stage 3) follow in the order above, in a sealed box on DorkOS Publish.
9. **Who may publish at first** is a key for one of our own accounts. Sign-in with the hosted account replaces it in the second stage.
10. **Pages are served from `dork.page`**, each page on a name of its own under it (operator, 2026-11-30). Rule 7 binds it: it is apart from the app's domain and the sign-in's, and it is used for nothing else. It needs its own entry in the Public Suffix List before any link is promised to last, so that no page can read or set another page's cookies.
11. **A person with only a Mac can publish** once the app publishes through the contract and they have an account on the hosted service. Rule 3's last sentence now applies only to a person with no such account.

12. **DorkOS Publish gets a public MCP server of its own**, so an agent that is not in DorkOS can publish (operator, 2026-11-30). It comes after the first stage works. It is a thin layer over the contract and adds no rule of its own: each tool is one call of the contract. A person signs in through the browser, or gives the agent a key for their account; each key and token is good for DorkOS Publish only, for one account, and can be ended. **Rule 5 still holds there.** An agent that comes in this way may publish, update, narrow and take down. To widen who can open a page it gets back a link, and a signed-in person gives the yes on a page of DorkOS Publish; no tool call alone widens. **Files do not ride in a tool call.** The tool answers with one upload address for each file the service does not have yet; each address works once and takes only the file with that hash and that size, and the agent sends the bytes over plain HTTP. The contract leaves room for this from its first version (what a key may do is part of the key).

### For the first stage

These are settled so its builder does not have to guess. Each is a requirement on the contract (DOR-5568).

- **Where the contract lives:** in `packages/cloud-api`, with the rest of what the app needs to reach the hosted side.
- **Who makes the copy** before the app is a client: the tool that calls the contract. The service still applies the limits, the allowed file types, and the rule that a file whose name says it holds a secret is refused.
- **The record of what happened:** the service keeps its own record of every publish, update, change of who can open, pin and takedown, with the key that did it. When the app is the client, the app's audit trail records it too, as rule 6's capabilities do.
- **The emailed link** is sent by the hosted service's own mail, never by an agent's address. It is short-lived and is limited in how often one address may ask. **Opening the link does not use it up.** Mail systems at large companies open every link in a message before the person does, so the link lands on a page with a button, and pressing the button is what lets the person in, once. The mail is sent from a domain set up so that it is not held as unwanted. A page's list may hold a whole email domain as well as single addresses. Adding an address or a domain to a page's list widens who can open it, so rule 5's yes applies when an agent does it.
- **A page may have all of these at once, and any one of them lets a person in:** several single email addresses, several whole email domains, and one password. How many addresses and domains a page may hold has a limit, since each one can cause mail to be sent; the service's operator can raise it. The list is in force whenever it holds at least one entry. Adding or taking away one address or one domain takes effect at once and changes nothing for the others. Each way added widens who can open the page. Changing the password shuts out everyone who had only the old one, and nobody on the list. For viewers that narrows. But a new password is a new way in, held by whoever set it: the owner sets one with no yes, and an agent that asks for one goes through the same yes as any widening. An agent that may only narrow shuts old-password holders out by turning the password off. "Anyone with the link" is wider than both and replaces them.
- **The owner can see who opened a page and when**, and who last changed it and when. Nobody else can. Someone who came in by the password is shown as that, since there is no address for them.
- **How the owner opens a private page** in the first stage: the same emailed link, as the first address on the page's list. The handoff from the app comes when the app is a client.
- **Keys** are given out by hand to our own accounts, one for each account, and one switch ends a key. The service's operator holds the switch that takes down a page or an account.

**What was already built for the withdrawn design.** The contract and the server already carry a content host for a person's DorkOS in the cloud, a report call and a takedown command (DOR-5418). They are removed under DOR-5569. Other records that still describe the withdrawn design are brought in line under DOR-5570.

**What this changes in the records this one amends.** The cases added on 2026-11-25 to ADRs `261015-042933`, `261124-194115` and `261125-113808` (a person's DorkOS in the cloud may hold the pages that person published, and run a published mini app's server half) are withdrawn. Those three records read as they did before 2026-11-25: a person's DorkOS in the cloud holds no published pages.

**What this changes in the specification.** `specs/publish-and-share/` was written for a page store and a page server inside the DorkOS server. Its amendment note of the same date says which parts stand as requirements on the service and which are cut again before any step is built.

## Amendment (2026-12-22): what the first stage was built as

The first stage is live (DOR-5709 records it). Four things were built differently from the amendment of 2026-11-30, and this record now says so. Everything else above stands, except where an item below says what it replaces or narrows.

1. **One key per install, not one per account.** A DorkOS install linked to a DorkOS account asks DorkOS Cloud for its own Publish key, and nobody pastes one (DOR-5683, `services/publishing/cloud-publish-key.ts`). Asking again ends the key before it, so each install holds one key and one switch still ends it. This replaces the keys given out by hand, one for each account (item 9, and "Keys" under "For the first stage"). Who may publish is every account with an active DorkOS plan (decided 2026-12-11 in place of an invite list), not our own accounts only.
2. **An agent key has full access.** A person makes keys for agents outside DorkOS on the account site, as many as they need, and each new key may publish, update, list, share, narrow and take down (Security's ruling of 2026-12-18). What a key may do is the whole rule, through the MCP server as through the API, and the server strips no ability (`packages/cloud-api`, `publish.ts` and `publish-mcp.ts`). This replaces item 12's "no tool call alone widens". Rule 5's yes is given once, by the person who makes the key and hands it to the agent, and ending the key takes it back. A key without `pages:share`, such as one made before sharing existed, is refused with `widening_needs_approval` ("This agent can't share pages. Give it a new agent key from your DorkOS account, or share the page there yourself."). A key the service makes for its own operators never holds `pages:share`.
3. **Inside DorkOS, the yes is asked in a turn that read words from outside.** Sharing a page by password or by link, asking for a new password, and stopping sharing are capabilities that ask a person each time a turn that read words from outside the team calls them (Security's ruling of 2026-12-12, `HELD_IN_A_MARKED_TURN`). Any other turn runs at the agent's own level, as every action does under the trust model. This narrows rule 5's card inside DorkOS: the level its owner set for the agent is the standing yes, and a card is asked only in a marked turn. Only this install's own key shares: the share tools are on the in-session MCP server, never on the remote `/mcp`.
4. **Pages lists.** The account site lists an account's pages. In the app, **Published pages** in the sidebar lists them, with Share, Update, Stop sharing and Take down on each; its switch is in the Control Center and is on by default.

Still not built: adding a person or a domain to a page's list from the app (DOR-5714; a person can on the account site, and an agent key can through the MCP server); pinning a version from the app; the stages after the first.

## Where this departs from the choices of 2026-10-06

- **Private first.** The earlier plan made free pages public and findable by search, and private pages a paid feature. The operator's rule on 2026-11-25 is to follow the standard, and comparable products start a new page private. So every new page is private, whatever the account, and who can see a page is no longer tied to what is paid. What is free and what is paid is not decided here, and no file in this repo names prices; the pricing page announces them.
- **No "keep it live" at first.** The October research offered a switch that kept a published doc syncing as it was edited. This record ships versions and "show the newest" first, and leaves live syncing to the live shared docs item.
- **The cloud holds published pages.** The October research ended with "no publish host by default". Since then a person's DorkOS in the cloud became the home of their cloud agents, and this record makes it the home of their pages too. (Withdrawn 2026-11-30: the home is DorkOS Publish.)
- **A mini app with a server half can be published.** The October research said an app with a server half is not something to publish and should be moved like an agent. The operator's rule on 2026-11-25 is that a published mini app is a live app, so its server half runs on the page's home, in a sealed box (rules 7 and 8).

## Consequences

### Positive

- A founder's agents can build tools the founder's customers use, not only tools the founder uses: a published mini app works for someone who has never heard of DorkOS.
- An agent can do the whole job: build the tool, publish it, and report the link. Someone with the say decides who sees it.
- One rule covers where things live: an agent in the cloud and a published page each have one always-on home and no sync. (Since 2026-11-30 a page's home on the hosted side is DorkOS Publish; it still has one home and no sync.)
- A copy a viewer takes is a way for a mini app to spread from one DorkOS to another.

### Negative

- A person with only a Mac cannot publish until they have an always-on home.
- Running other people's use of a mini app is real work: a sealed box for each published app that has a server half, limits on what it may use, and a way to stop one that misbehaves. On the hosted service that is DorkOS Cloud's half, through `packages/cloud-api`, contract first. (Since 2026-11-30 the box runs on DorkOS Publish, not on a person's DorkOS in the cloud.)
- A person's DorkOS in the cloud runs no agents. That still holds, since a mini app is not an agent, but it now runs published mini apps' server halves. This record amends ADR `261015-042933` to say so, and roadmap item 13 says so. `meta/PRINCIPLES.md` and the story's line about your own DorkOS in the cloud follow when it is built. (Withdrawn 2026-11-30: a person's DorkOS in the cloud runs no published mini app's server half; see the amendment.)
- A separate web address, a sandbox, reporting, scanning and takedown must land before public listing.
- A page is a copy, so a person can forget that an old version is still out. The app has to show what is published, to whom, and which version.
- A link on a DorkOS address stops working if its owner takes the page down or leaves that home.

### Still open, for the specification

(2026-12-09: the specification answers this list, in `specs/publish-and-share/` §16. What DorkOS Publish holds, its first-stage limits and its rules for each page are ADR `261207-140705` rule 12.)

- The sealed box: what it is built from (the limited process a mini app's server half can run in today is the starting point), what it may reach on the network, where its data is kept, and its limits.
- Whether a DorkOS server shared by several people may run a member's published mini app, and who on that server decides.
- Which named grants a publisher can give, how each is shown at the moment of publishing, and how what arrives through one is marked.
- How viewers are told apart when an app needs it: signed in or not, and what the app learns about them.
- How a page is served from a home that sleeps when idle: the home wakes, or pages are served apart from it.
- Who owns a page an agent published, and who owns a page made from a doc in a team space, given that a space holds its members' data.
- Whether an agent may publish a new version of a page that is already shared beyond its owner without a new yes. Security's suggestion is that it needs the same yes as widening.
- How a named person with no DorkOS account opens a private page: a password, or a code sent to them.
- Whether a folder of plain web files is published as a doc or as a mini app with no server half.
- How "the members of a space" is checked when the page's home is not the space's server, and which roadmap item that step waits for.
- What a page's copy contains for each kind of thing, and how it is checked to hold no secret.
- The limits on size, storage, use and how long a page stays up, and what happens to a link after a takedown.
- What the public contract with the hosted service needs. A DorkOS server a person runs must be able to publish with no hosted service.

## Alternatives considered

- **The laptop serves the page through a tunnel.** Rejected: the link dies when the laptop sleeps, and it puts the laptop's own server on the internet. Remote access stays what it is, the owner's own way in.
- **The page is a live view of the original.** Rejected for now: it is the sync that live shared docs will bring, and a saved copy is simpler to reason about and to keep safe.
- **Public by default.** Rejected: a founder's dashboard that becomes public by accident is the worst case, and a public default draws spam before the abuse controls exist.
- **A published mini app shows its page half only, and its server half runs only where someone installs it.** The architect's first proposal. Rejected by the operator: a published mini app should work for anyone it is shared with, including people who do not use DorkOS.
- **A published mini app's server half runs with its publisher's power.** Rejected: a viewer's use of an app must never act as the publisher. The box is sealed, and anything it may reach is a named grant.
- **One umbrella name for everything agents make.** Rejected: "mini app" and "doc" are already the words, and another product's word for its own feature would add a name without adding meaning.
