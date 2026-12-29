/**
 * The caller bars a capability may declare on its HTTP surface, and the fixed copy two of
 * them answer with. Moved out of `capabilities.ts`, which re-exports all of it.
 *
 * @module capability-caller-bars
 */
export * from './capability-connector-program.js';
export * from './capability-decision-subjects.js';
export * from './capability-package-source.js';
export * from './capability-place-bar.js';
export * from './capability-mini-app-bar.js';

/**
 * The caller bars a capability may declare on its HTTP surface
 * (`HttpSurface.callerBar`). A closed list: each value is one existing
 * check, run before the handler and before the input is read, on every door.
 *
 * - `account-decision`: who may make an account decision about this install's
 *   connections (`lib/http/account-decision-bar.ts`): a page on a trusted origin,
 *   never an agent, an approval token or any program credential header, and with
 *   login on, the owner's own browser session.
 * - `person`: the person bar the extension and system routes share
 *   (`lib/http/person-bar.ts`): no page on an origin outside the server's static
 *   set, never an agent identity or an approval token, and with login on, a
 *   browser session (so an API key alone is refused). With login off, a caller
 *   presenting a key and no agent identity passes, as those routes always let it.
 * - `chat-turn`: only a chat's own live turn, by its verified agent token (`chat-turn-bar.ts`).
 * - `agent-shell`: the `chat-turn` bar, for a command in that turn's own shell on this
 *   computer (`agent-shell-bar.ts`, DOR-5645): an HTTP request from this computer with no
 *   cookie, `Origin`, `Sec-Fetch-Site` or program credential, so no browser page and no other
 *   computer passes. A turn that has ended answers `call_ended`. Never on MCP or in-process.
 * - `program`: only a program, by its own verified API key (`program-bar.ts`, DOR-5463):
 *   `context.caller` names a program. A person in the app, an agent (by its header or
 *   its token), an approval retry and a browser session are refused with one fixed
 *   sentence; a session cookie beside a key never gets this far (the gate answers `401`).
 * - `this-computer`: the `person` bar, with its copy, then the place (`lib/http/this-computer-bar.ts`,
 *   DOR-4978): the request must be classed `this-computer`, so the LAN, a tunnel, remote access, a
 *   forwarding header, a hub and an agent computer are refused with {@link THIS_COMPUTER_ONLY}.
 *   Strict: a container-port request with a cookie is refused too.
 * - `account-owner`: the install's owner (`refuseUnlessAccountOwner`, `lib/http/account-owner-bar.ts`,
 *   DOR-4978): never an agent, an approval token or an API key, with login on the owner's own
 *   browser session. Unlike `account-decision` it has no origin rung, no program-header rung and no
 *   `401`; it refuses `person_only` or `owner_only` in the capability's own whole sentences
 *   ({@link AccountOwnerCopy}).
 * - `person-at-this-computer`: `requirePersonAtThisComputer` (`lib/http/person-at-this-computer-bar.ts`,
 *   DOR-4978), the one decision Settings → Backups runs: a person (never an agent, an approval token
 *   or a program credential; a signed-in person only if they own this install), at this computer or
 *   on an encrypted connection. It refuses `person_only` or `operator_only` in the capability's own
 *   whole sentences ({@link PersonAtThisComputerCopy}). No origin rung of its own, and not the
 *   `this-computer` bar: it admits the owner over an encrypted connection and a container-port
 *   request with a cookie.
 * - `front-door`: the owner-only front door (`lib/http/front-door-bar.ts`, DOR-4978): the same
 *   refusal function the hand routes for its subject run ({@link FrontDoorSubject}), ending in
 *   `refuseFrontDoorChange`, so every caller hears the status, code and sentence it heard there.
 * - `local-browser`: the Agent browser's human controls (`lib/http/local-browser-bar.ts`, DOR-4978):
 *   the decision its hand routes run, never the `this-computer` bar's: at this computer
 *   (`operator_only`), then the agent bar and, where a session is asked for, this computer's owner
 *   (`owner_only`), in {@link LOCAL_BROWSER_BAR_SENTENCES}; then, for a surface that names one of
 *   {@link LOCAL_BROWSER_PERSON_ONLY}, the person here (`person_only`) in that sentence.
 * - `decision-authority`: the bars every permission write runs (`lib/http/decision-authority-bar.ts`,
 *   DOR-4978): `resolveDecisionAuthority` (never an agent, by its header or its token, and never the
 *   holder of an approval token; with login on, a signed-in person, else `401 unauthenticated`),
 *   then `requireOperatorCookieUnderLogin` (with login on, a browser session, never an API key),
 *   each refused in {@link DECISION_AUTHORITY_REFUSAL}. Its pass carries the posture it rests on,
 *   which the write records as who made it. A surface that is not a permission write names what it
 *   guards (`HttpSurface.decisionSubject`) and runs that hand route's own check instead.
 * - `package-source`: who may change where packages come from (`lib/http/package-source-bar.ts`):
 *   the function `/api/marketplace/sources` runs, for the declared write
 *   (`HttpSurface.packageSourceWrite`): the person's session (`person_only`), then never an agent or
 *   the holder of an approval token, then this computer (both `operator_only`).
 * - `place`: only where the caller is, never who (`lib/http/place-bar.ts`, DOR-4978): at this
 *   computer (`isAtThisComputer`), else `operator_only` in the capability's own sentence
 *   (`HttpSurface.placeSentence`). A person, an agent and a program here all pass, so it proves
 *   nobody's authority: never with an audience, a network mode, a hold or an MCP surface. Not the
 *   `this-computer` bar, which is a person's: this one admits a container-port request with a cookie.
 * - `connector-program`: only a program, by its own verified API key, at the connector doors made
 *   for one (`lib/http/connector-program-bar.ts`): the check their hand routes run, for the declared
 *   door (`HttpSurface.connectorProgramDoor`), in its order and words. Not the `program` bar, which
 *   refuses every other caller with one sentence and never takes an approval token beside a key.
 * - `mini-app`: one of a mini app's own doors, named by `HttpSurface.miniAppDoor` ({@link MiniAppDoor},
 *   `routes/mini-app-bar.ts`, DOR-4978), for the mini app the path names. An agent may pass it, so it
 *   proves nobody's authority: never with an audience or an MCP surface, and on its own path only.
 */
export type HttpCallerBar =
  | 'account-decision'
  | 'person'
  | 'chat-turn'
  | 'agent-shell'
  | 'program'
  | 'this-computer'
  | 'account-owner'
  | 'person-at-this-computer'
  | 'front-door'
  | 'local-browser'
  | 'decision-authority'
  | 'package-source'
  | 'place'
  | 'connector-program'
  | 'mini-app';

/** The one sentence the `decision-authority` bar refuses with (`person_only`, or `unauthenticated`). */
export const DECISION_AUTHORITY_REFUSAL =
  'Only a person can change permissions. Agents can ask the person.';

/** The one sentence the `this-computer` bar refuses a caller elsewhere with (`operator_only`). */
export const THIS_COMPUTER_ONLY = 'Do this at the computer running DorkOS.';

/**
 * Whether a caller bar runs the person bar with its own copy (`HttpSurface.personCopy`), and so
 * stands in for the person proof: `person` and `this-computer`.
 *
 * @param bar - A capability's declared bar, if any.
 */
export function runsPersonBar(bar: HttpCallerBar | undefined): boolean {
  return bar === 'person' || bar === 'this-computer';
}

/**
 * Whether a caller bar's own pass stands in for the person proof, so the mount mints none and the
 * audience check reads the pass instead: the person bars ({@link runsPersonBar}),
 * `account-owner`, `person-at-this-computer`, `front-door`, `local-browser`, `decision-authority`
 * and `package-source`.
 *
 * @param bar - A capability's declared bar, if any.
 */
export function barStandsInForPerson(bar: HttpCallerBar | undefined): boolean {
  return (
    runsPersonBar(bar) ||
    bar === 'account-owner' ||
    bar === 'person-at-this-computer' ||
    bar === 'front-door' ||
    bar === 'local-browser' ||
    bar === 'decision-authority' ||
    bar === 'package-source'
  );
}

/**
 * What a `front-door` bar guards (`HttpSurface.frontDoorSubject`): a closed list, each one the
 * subject its hand routes refuse with, and so the one refusal function they share
 * (`lib/http/front-door-bar.ts`). A new one is an edit here, with its route named.
 *
 * - `remote access`: managed remote access (`routes/remote-access.ts`): the cookie bar under
 *   login, the trusted-caller bar, the connection bar, then `refuseFrontDoorChange`.
 * - `MCP servers for every agent`: turning one on or changing who gets it
 *   (`mcp.set_global_server_access`, once `PATCH /api/mcp-servers/:name`): `refuseFrontDoorChange`
 *   alone, answered `operator_only`.
 * - `your own tunnel`: opening it (`PUT /api/tunnel`): the cookie bar, the trusted-caller bar,
 *   then the front door, in that route's own words. Not `remote access`, which has a connection bar.
 * - `which sources DorkOS trusts`: trusting, or no longer trusting, a code source
 *   (`extensions.trust_source`, `extensions.stop_trusting_source`, once
 *   `/api/extensions/trusted-sources`' hand routes): the person bar in their words, then
 *   `refuseFrontDoorChange`, answered `operator_only`.
 * - `the DorkOS account link`: unlinking (`DELETE /api/cloud/account-link`): the `account-owner`
 *   bar, then the front door.
 * - `sign-in checks`: reading the owner's (`GET /api/owner-factors`): the front door, then a
 *   signed-in session (`owner_only`). A change also asks for this computer, so it is not this one.
 * - `a runtime's sign-in`: starting one (`POST /api/runtimes/:type/login`): this computer, then
 *   the front door.
 * - `model settings`: the DorkOS model setup (`PUT /api/runtimes/doe/inference`): this computer,
 *   the `account-owner` bar, then the front door.
 * - `chatting from the web`: what the web may do here (`PATCH /api/session-relay/level`), and
 *   linking to a hub (`POST /api/session-relay/hub-link`): the owner in person, `operator_only`
 *   in two sentences of its own.
 * - `network access`: opening DorkOS to the network (`POST /api/lan-access`): the cookie bar, the
 *   trusted-caller bar, then the front door. Asked per call (the `frontDoorPerCall` request
 *   fact), since turning it off asks nobody.
 */
export const FRONT_DOOR_SUBJECTS = [
  'remote access',
  'MCP servers for every agent',
  'your own tunnel',
  'which sources DorkOS trusts',
  'the DorkOS account link',
  'sign-in checks',
  "a runtime's sign-in",
  'model settings',
  'chatting from the web',
  'network access',
] as const;

/** One of {@link FRONT_DOOR_SUBJECTS}. */
export type FrontDoorSubject = (typeof FRONT_DOOR_SUBJECTS)[number];

/**
 * The two sentences the `local-browser` bar refuses with before any person check, as the Agent
 * browser's hand routes say them (`routes/local-browser.ts`): a caller not at this computer
 * (`operator_only`), and one the agent bar or this computer's owner refuses (`owner_only`).
 */
export const LOCAL_BROWSER_BAR_SENTENCES = {
  elsewhere: 'Use DorkOS on this computer to control its browser.',
  notOwner: 'Only this DorkOS owner can choose its browser.',
} as const;

/**
 * The sentences the `local-browser` bar's person check may refuse with
 * (`HttpSurface.localBrowserPersonOnly`, `person_only`), each the one a hand route says. Only these
 * are ever sent, so a new one is an edit here.
 */
export const LOCAL_BROWSER_PERSON_ONLY = [
  'Only you can do this, from DorkOS.',
  'Only you can share a browser.',
  'Only you can change browser sharing.',
] as const;

/** One of {@link LOCAL_BROWSER_PERSON_ONLY}. */
export type LocalBrowserPersonOnly = (typeof LOCAL_BROWSER_PERSON_ONLY)[number];

/** The codes the person bar's origin and agent refusals answer with. */
export type PersonBarCode = 'person_only' | 'operator_only';

/**
 * What one surface says when the person bar refuses, so the reader is told what
 * DorkOS did not do and what to do instead. Fixed strings, never chosen at
 * runtime. A page on another site always reads {@link PERSON_BAR_CROSS_SITE}.
 */
export interface PersonBarCopy {
  /** The code for the origin and agent refusals. */
  readonly code: PersonBarCode;
  /**
   * What the cookie refusal names as the thing being changed, as a noun phrase
   * that completes "only a person signed in to DorkOS can change …".
   */
  readonly subject: string;
  /** The `detail` for a caller that named itself an agent. */
  readonly agent: string;
}

/**
 * What the person bar tells a page on another site, on every surface. Fixed:
 * it never repeats the request's `Origin`.
 */
export const PERSON_BAR_CROSS_SITE = 'Open this from the DorkOS app.';

/**
 * The fixed sentences an `account-decision` bar may refuse a signed-in
 * non-owner with (`HttpSurface.ownerOnly`), one per area. Only these are
 * ever sent, so a new one is an edit here.
 */
export const ACCOUNT_DECISION_OWNER_ONLY = [
  'Only the owner of this DorkOS can manage the connections on its DorkOS account.',
  // The document channels' metrics (`debug.doc_channel_metrics`, DOR-4978).
  'Only the owner can read document metrics.',
] as const;

/** One of {@link ACCOUNT_DECISION_OWNER_ONLY}. */
export type AccountDecisionOwnerOnly = (typeof ACCOUNT_DECISION_OWNER_ONLY)[number];

/**
 * The whole sentences an `account-owner` bar may refuse with (`HttpSurface.accountOwnerCopy`), one
 * or two per area. Only these are ever sent, so a new one is an edit here.
 */
export const ACCOUNT_OWNER_SENTENCES = [
  'Only the owner can set up DorkOS.',
  // The monthly spend limit and an app's price per run (`connectors.set_spending_*`, DOR-4978).
  'Only a person can change spending, in the DorkOS app.',
  'Only the owner of this DorkOS can change spending.',
  'This page is private. Open it in your browser.',
  'Only the owner can use this computer.',
  // The DorkOS account's owner writes that take no hold (`services/core/cloud/doors/cloud-owner-writes.ts`),
  // word for word as their hand routes said them (`routes/cloud-owner-bar.ts`).
  'Only you can stop linking this computer to a DorkOS account, from the DorkOS app.',
  'Only the owner of this DorkOS can stop linking this computer to a DorkOS account.',
  'Only you can check this computer’s DorkOS account link, from the DorkOS app.',
  'Only the owner of this DorkOS can check this computer’s DorkOS account link.',
  'Only you can change who holds a seat, from the DorkOS app.',
  'Only the owner of this DorkOS can change who holds a seat.',
  'Only you can choose what runs on your DorkOS credits, from the DorkOS app.',
  'Only the owner of this DorkOS can choose what runs on DorkOS credits.',
  'Only you can dismiss a note about your DorkOS credits, from the DorkOS app.',
  'Only the owner of this DorkOS can dismiss a note about DorkOS credits.',
  'Only you can move a space to your DorkOS account, from the DorkOS app.',
  'Only the owner of this DorkOS can move a space to the DorkOS account.',
  // Removing a group of Relay's dead letters (`relay.remove_dead_letters`, DOR-4978).
  'Only you can clear dead letters, from the DorkOS app.',
  'Only the owner of this DorkOS can clear dead letters.',
  // The person's Claude sign-in list (`runtimes.*_signin*`, DOR-4978): one sentence for both.
  'Only you can change Claude sign-ins, in the app.',
  // Removing a key DorkOS reaches apps with (`connectors.remove_provider_key`, DOR-4978).
  'Only you can change the keys DorkOS uses to reach apps, in the app.',
  'Only the owner of this DorkOS can change the keys it uses.',
  // A chat connection's person settings: confirming them (`relay.confirm_connection_settings`,
  // `relay.unconfirm_connection_settings`) and handing them over (`relay.add_connection`,
  // `relay.save_connection`, `relay.test_connection`), as their hand routes said them (DOR-4978).
  'Only a person can confirm this setting.',
  'Only the owner of this DorkOS can confirm this setting.',
  'Only a person can give a connection this setting.',
  'Only the owner of this DorkOS can give a connection this setting.',
  // Unlinking the DorkOS account and the DorkOS model setup, inside the `front-door` bar's own
  // subjects (`lib/http/front-door-bar.ts`), as their hand routes say them.
  'Only you can unlink this computer from its DorkOS account, from the DorkOS app.',
  'Only the owner of this DorkOS can unlink this computer from its DorkOS account.',
  'Only the owner can change model settings.',
  // Running a message that waits for a chat's background work now (`POST /api/sessions/:id/process/switch`).
  'Only you can switch now, from the DorkOS app.',
  'Only the owner of this DorkOS can switch a chat now.',
  // Putting an agent on DorkOS credits (`mesh.update_agent`): the confirm's sentence, for both.
  'Only the owner can change this account.',
  // Clearing the mark on an agent's HEARTBEAT.md (`heartbeat.clear_file_mark`).
  'Only a person can clear a file’s mark, in the DorkOS app.',
  'Only the owner of this DorkOS can clear a file’s mark.',
] as const;

/** One of {@link ACCOUNT_OWNER_SENTENCES}. */
export type AccountOwnerSentence = (typeof ACCOUNT_OWNER_SENTENCES)[number];

/** What one surface behind the `account-owner` bar says, as two whole sentences. */
export interface AccountOwnerCopy {
  /** The `person_only` refusal: an agent, an approval token, a key, or no session with login on. */
  readonly personOnly: AccountOwnerSentence;
  /** The `owner_only` refusal: a person signed in to an account that does not own this install. */
  readonly ownerOnly: AccountOwnerSentence;
}

/**
 * The whole sentences a `person-at-this-computer` bar may refuse a caller that is not a person
 * with (`person_only`, {@link PersonAtThisComputerCopy.personOnly}). Only these are ever sent, so a
 * new one is an edit here.
 */
export const PERSON_AT_THIS_COMPUTER_PERSON_ONLY = [
  // Settings → Backups (`config.list_backups`, `config.remove_backup`, `config.move_backup`, DOR-4978).
  'Only you can do this, from DorkOS.',
] as const;

/** One of {@link PERSON_AT_THIS_COMPUTER_PERSON_ONLY}. */
export type PersonAtThisComputerPersonOnly = (typeof PERSON_AT_THIS_COMPUTER_PERSON_ONLY)[number];

/**
 * The whole sentences a `person-at-this-computer` bar may refuse a caller elsewhere with
 * (`operator_only`, {@link PersonAtThisComputerCopy.notHere}). Only these are ever sent.
 */
export const PERSON_AT_THIS_COMPUTER_NOT_HERE = [
  // Settings → Backups (DOR-4978).
  'Do this on the computer DorkOS runs on.',
] as const;

/** One of {@link PERSON_AT_THIS_COMPUTER_NOT_HERE}. */
export type PersonAtThisComputerNotHere = (typeof PERSON_AT_THIS_COMPUTER_NOT_HERE)[number];

/** What one surface behind the `person-at-this-computer` bar says, as two whole sentences. */
export interface PersonAtThisComputerCopy {
  /** The `person_only` refusal: an agent, an approval token, a key, or a member who is not the owner. */
  readonly personOnly: PersonAtThisComputerPersonOnly;
  /** The `operator_only` refusal: another computer on plain `http` (the LAN, a forwarding header). */
  readonly notHere: PersonAtThisComputerNotHere;
}

/**
 * What a capability's "Confirm it's you" hold (`HttpSurface.stepUp`) names as the thing only the
 * owner may change: a closed list, each one the subject its hand routes pass to the front-door
 * bar (`refuseFrontDoorChange`), so the mount's hold and theirs refuse in the same words. A new
 * one is an edit here.
 *
 * - `a runtime's sign-in`: a runtime's key or the address its prompts go to (`holdCredentialSave`,
 *   `routes/runtimes-http.ts`); the only subject a `credential` hold may name.
 * - `remote access`: who can reach this computer from elsewhere (`routes/remote-access.ts`).
 * - `what a chat connection may do`: turning a chat connection back on
 *   (`relay.turn_on_connection`, once `PUT /api/relay/adapters/:id/enabled`), and the
 *   connection routes that stay by hand.
 * - `what agents may do`: a raise of the preset or the defaults, or an Undo
 *   (`permissions.set_preset`, `permissions.set_defaults`, `permissions.undo_change`, DOR-4978),
 *   as `routes/permissions.ts` held them.
 * - `where each Claude account may be used`: a widening of which Claude accounts work in which
 *   projects, whether agents move to one on their own, or whether agents may pick one
 *   (`runtimes.set_project_accounts` and its three siblings, DOR-4978), as their hand routes
 *   held them.
 * - `who can reach DorkOS`, `the accounts and keys DorkOS uses`, `which code DorkOS runs` and
 *   `how DorkOS is set up`: an Owner-only front-door setting in a settings patch, by its stake
 *   (`FRONT_DOOR_STAKES`, `front-door-settings.ts`), as `PATCH /api/config` held it. Its
 *   statement names one per call (`StepUpStatement.subject`, from `subjects`).
 * - `which extensions run`: turning a mini app on (`extensions.enable_extension`, DOR-4978), as
 *   `PUT /api/extensions/:id/enabled` held it.
 * - `which sources DorkOS trusts`: trusting a code source (`extensions.trust_source`, DOR-4978),
 *   as `POST /api/extensions/trusted-sources` held it.
 * - `which code runs here`: a package's code starting to run here: an install, an update, a dev
 *   link and a yes to a held-back package (`services/marketplace/doors/`).
 * - `where packages come from`: adding a package source (`POST /api/marketplace/sources`).
 * - `chatting from the web`: raising what the web may do here (`PATCH /api/session-relay/level`), and
 *   linking to a hub (`POST /api/session-relay/hub-link`).
 * - `Network access`: opening DorkOS to the network (`POST /api/lan-access`).
 * - `which setup commands run here`: a person's yes to a workspace's setup or removal commands
 *   (`workspaces.create_workspace`, `workspaces.delete`, DOR-4978), as their hand routes held it.
 * - `connected apps`: sending an app's updates to an agent or mini app
 *   (`connectors.add_event_subscription`, DOR-4978), and the connection routes that stay by hand.
 * - `the keys DorkOS uses to reach apps`: saving one (`routes/connector-providers.ts`).
 * - `the DorkOS account`: what runs on its credits by default (`PUT /api/cloud/credits/default`).
 * - `which document routes are on`: allowing a document's event route
 *   (`canvas.allow_doc_route`, DOR-4978).
 * - `the secrets extensions hold`: a person saving a mini app's secret (`extensions.set_secret`,
 *   DOR-4978), as `PUT /api/extensions/:id/secrets/:key` held it.
 */
export const STEP_UP_SUBJECTS = [
  "a runtime's sign-in",
  'remote access',
  'what a chat connection may do',
  'what agents may do',
  'where each Claude account may be used',
  'who can reach DorkOS',
  'the accounts and keys DorkOS uses',
  'which code DorkOS runs',
  'how DorkOS is set up',
  'which sources DorkOS trusts',
  'which extensions run',
  'which code runs here',
  'where packages come from',
  'chatting from the web',
  'Network access',
  'which Shape runs here',
  'which setup commands run here',
  'connected apps',
  'the keys DorkOS uses to reach apps',
  'the DorkOS account',
  'which document routes are on',
  'the secrets extensions hold',
] as const;

/** One of {@link STEP_UP_SUBJECTS}. */
export type StepUpSubject = (typeof STEP_UP_SUBJECTS)[number];

/**
 * Which hand hold helper the mount calls for a capability that declares `HttpSurface.stepUp`:
 * `credential` is `holdCredentialSave` (this computer only, then the front-door bar, then the
 * hold); `setting` is `runFrontDoorWrite` (the front-door bar, then the hold); `hold` is
 * `holdForStepUp` alone, behind the capability's own caller bar (compose requires one, or the
 * `recheck` on the confirm), as the spending routes held.
 */
export const STEP_UP_HOLD_KINDS = ['credential', 'setting', 'hold'] as const;

/** One of {@link STEP_UP_HOLD_KINDS}. */
export type StepUpHoldKind = (typeof STEP_UP_HOLD_KINDS)[number];

/**
 * A capability's "Confirm it's you" hold, served by the hand routes' own hold helpers
 * (DOR-4978, mount gap D): the same `428` body, the same audit rows, the same held input. Never
 * with a confirm-first hold or an MCP surface (compose refuses both). A `credential` or `setting`
 * hold names what the front-door bar guards; a `hold` runs no front-door bar, so names nothing.
 */
export type HttpStepUp =
  | {
      /** Which hold helper runs it. See {@link StepUpHoldKind}. */
      readonly kind: 'credential' | 'setting';
      /** What the front-door bar names as the thing only the owner may change. */
      readonly subject: StepUpSubject;
      /**
       * For a `setting` hold whose subject depends on the call: the subjects its statement may
       * name instead (`StepUpStatement.subject`), each on the closed list. A statement naming
       * one off this list is refused before anything is held.
       */
      readonly subjects?: readonly StepUpSubject[];
    }
  | {
      readonly kind: 'hold';
      readonly subject?: undefined;
      readonly subjects?: undefined;
      /**
       * Hold without a caller bar, for a door anyone may call that holds only the owner's own
       * calls (a chat connection's setting writes, DOR-4978): the confirming request must still
       * be the install's owner, or the confirm answers the `account-owner` bar's `403` in
       * `accountOwnerCopy`, as the hand routes' commits did. With it, compose requires
       * `accountOwnerCopy` and no caller bar.
       */
      readonly recheck?: 'account-owner';
    };

/**
 * The sentences a capability's own bad-input refusal may say (`HttpSurface.inputRefusal`), one
 * per route that had its own: a closed list, so a new one is an edit here.
 */
export const INPUT_REFUSAL_SENTENCES = [
  // The spending routes (`connectors.set_spending_limit`, `connectors.set_spending_price`).
  'Enter an amount, like 40.',
  'Enter an amount, like 0.30.',
  'No such app.',
  // Turning an MCP server every agent gets on or off (`mcp.set_global_server_access`).
  'Send enabled or excludedAgents.',
  // The agent computer's desktop actions (`computers.send_input`).
  'That isn’t a desktop action.',
  // Returning control of the agent computer (`computers.return_control`, DOR-4978).
  'Send the control lease to return.',
  // Removing a group of Relay's dead letters (`relay.remove_dead_letters`).
  'Send both `source` and `reason`.',
  // The person's Claude sign-in list (`runtimes.*_signin*`, DOR-4978).
  'Enter an organization ID and a label.',
  'Choose an organization from this list.',
  'Choose an account from this computer.',
  'Choose a folder from this list.',
  'Choose a sign-in from this list.',
  // Choosing a remote access mode (`remote-access.select_mode`), with the failure's `issues`.
  'Choose off, byo or managed.',
  // A connection's notifications (`connectors.*_event_*`, DOR-4978), never with `issues`.
  'Check the notification settings and try again.',
  // Trusting a code source, or no longer (`extensions.trust_source`, `extensions.stop_trusting_source`).
  'Send the source to trust, like owner/repo.',
  'Send the source to stop trusting, like owner/repo.',
  // Which Claude accounts work in which projects (`runtimes.set_project_accounts` and siblings).
  'Send the project folder as `project` and the account ids as `allow` (or null).',
  'Send the project folders as `projects` (or null for any project).',
  'Send `noAutoMove` as true or false.',
  'Send `agentsMayPick` as true or false.',
  // Keeping DorkOS credits out of a chat's project (`runtimes.keep_credits_out_of_project`).
  'Send the chat as `sessionId`.',
  // The Agent browser's human controls (`local-browser.*`, DOR-4978).
  'Check your browser choice and try again.',
  // Saving settings with a body that is not an object (`config.update`, DOR-4978).
  'Request body must be a JSON object',
  // One mini app's own reads and its server start (`extension-store-capabilities.ts`, DOR-4978).
  'Use an extension id in lowercase, like my-extension.',
  'Use a valid extension ID.',
  'Send ?project=<folder>.',
  // A mini app's video link (`extensions.create_media_ticket`).
  'Use a path inside this app.',
  // Answering what a mini app asks (`extensions.answer_decision` and siblings), with `issues`.
  'Send an action, and keep notes under 2000 characters.',
  'Send { accept: true | false }.',
  // The rooms a mini app may use (`extensions.get_room_access`, `extensions.set_room_access`).
  'Use a valid mini app ID.',
  'Pick at most 50 rooms.',
  // Starting work in a new chat for a mini app (`extensions.start_work`).
  'Keep the prompt, title and reason within their length limits.',
  // Confirming a chat connection's settings (`relay.confirm_connection_settings`).
  'Say which settings you confirmed.',
  // What the web may do here (`session-relay.set_level`, DOR-4978), with the failure's `issues`.
  'Choose chat or full.',
  // The network access switch (`lan-access.set`, DOR-4978), with the failure's `issues`.
  'Send { "enabled": true } or { "enabled": false }.',
  // Reading a message's delivery status (`relay.get_delivery_status`, DOR-4978).
  'That isn’t a message id.',
  // Finishing one of a document's file saves (`canvas.recover_doc_file_save`, DOR-4978).
  'That save recovery request isn’t valid.',
  // Allowing one of a document's routes (`canvas.allow_doc_route`, DOR-4978).
  'The route request is not valid.',
  // A chat's own canvas, and cancelling a chat's handoff (`sessions.*_canvas*`,
  // `sessions.cancel_continue`, DOR-4978).
  'That chat id isn’t valid.',
  'Say which document, by its id.',
  // The runtime setup screens (`runtimes.list_doe_credits_models`, `runtimes.set_doe_inference`,
  // `runtimes.start_login`, `runtimes.dismiss_found_folder`, DOR-4978), with the failure's `issues`.
  'Choose a model protocol.',
  'Check the model, endpoint, and token limits.',
  'Choose an account from Runtimes.',
  'Send the folder to hide as `path`.',
  // A person's yes to a mini app's code (`extensions.approve_run`, `extensions.approve_set`).
  'Send the path and version of the extension you were shown.',
  'Send the plugin and the extensions you were shown.',
  // A mini app's settings for one project (`extensions.set_project_settings`).
  'Send { project, value }.',
  // Saving a folder to start chats in (`sessions.save_location`).
  'Choose a valid chat folder.',
  // A runtime's key (`routes/runtimes.ts`, `routes/runtimes-doe-setup.ts`), never with the key.
  'An API key is required.',
  'An OpenRouter key is required.',
  'Send the service name and its API key.',
  'Enter an API key and model settings.',
  // A key DorkOS reaches apps with (`PUT /api/connectors/providers/:provider/credential`).
  'DorkOS doesn’t use a key of this kind. Nothing was saved.',
  // What runs on DorkOS credits by default (`PUT /api/cloud/credits/default`).
  'Name a runtime and whether to use credits.',
  // Linking this computer to a hub (`session-relay.link_hub`).
  'That isn’t a link code. Copy it again from your hub.',
] as const;

/** One of {@link INPUT_REFUSAL_SENTENCES}. */
export type InputRefusalSentence = (typeof INPUT_REFUSAL_SENTENCES)[number];

/**
 * What a capability answers when its input fails its schema, in place of the mount's generic
 * `invalid_request` (DOR-4978): its route's own `400 invalid_request` with this `detail`, and
 * with the failure's `issues` only when {@link HttpInputRefusal.issues} says so, as the hand
 * route answered.
 */
export interface HttpInputRefusal {
  /** The sentence for any failure {@link HttpInputRefusal.fields} does not name. */
  readonly detail: InputRefusalSentence;
  /**
   * Also send the failure's `issues`, as a hand route that called `validationProblem` with its
   * own `detail` did. Absent, the answer carries the sentence alone.
   */
  readonly issues?: true;
  /** By input field: the sentence when the first failing check is on that field. */
  readonly fields?: Readonly<Record<string, InputRefusalSentence>>;
}
