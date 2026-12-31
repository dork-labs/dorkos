/**
 * A stated verdict on every default in the user config: does it land on the side
 * that protects the person, and if not, why not.
 *
 * ## Why a registry rather than a principle
 *
 * "Default to the option that protects the user" is only worth stating if
 * someone can fail it. Written in a guide, it is advice the next schema author
 * may not read; written here, an unclassified default fails the build until they
 * say which it is. That is the shape {@link CONFIG_DISCLOSURE} already uses for
 * a neighbouring question ("may this field be disclosed?"), for the same reason:
 * a field nobody classified used to be exposed the moment it was added, and
 * nothing complained. Inverting that model caught a real leak.
 *
 * ## The three verdicts
 *
 * The axis is deliberately narrow, because a registry where every entry is a
 * security judgement is a registry that gets rubber-stamped:
 *
 * - `no-risk` — the default cannot send data off the machine, cannot grant an
 *   agent a capability, and enforces no bound. A preference. Most leaves.
 * - `safe` — the default IS the protective option on a real safety axis: a gate
 *   that starts closed, a bound that starts on, a list that starts empty, a
 *   credential slot that starts empty.
 * - `permissive` — the default is the permissive option on a real safety axis.
 *   Legal, and sometimes right, but it must be argued: every entry carries a
 *   reason, and the guard rejects an empty one.
 *
 * The point of `no-risk` is honesty. Claiming that `ui.theme` defaulting to
 * `'system'` is a safety verdict devalues the ten entries that are.
 *
 * ## What the guard enforces
 *
 * `__tests__/default-verdicts.test.ts` fails when a leaf of `UserConfigSchema`
 * appears in none of the three lists, when one appears in two, when a
 * `permissive` entry has no real reason, or when a listed path is not a leaf at
 * all (a rename left it behind). Adding a config field therefore means stating
 * what its default does — at the moment you add it, not at the next audit.
 *
 * ## Not the same question as carryover
 *
 * `config/protected/protected-state.ts` asks what must SURVIVE a wipe; this asks what a default
 * IS. They overlap but do not coincide: `auth.enabled` defaults `permissive`
 * and a protective value carries, while `rooms.maxTurnsPerAgentPerCascade`
 * defaults to a real bound (`safe`) and still needs one, because a person may
 * have tightened it further. The guard checks the one relationship that must hold: a carryover
 * rule only makes sense for a leaf that can lose something.
 *
 * @module services/core/safe-defaults/default-verdicts
 */
import { CLOUD_REMOTE_SAFE_DEFAULTS } from '../remote/remote-config-policy.js';

/**
 * What a config default does on the safety axis. See the module docs for the
 * full definition of each.
 */
export type DefaultVerdict = 'no-risk' | 'safe' | 'permissive';

/** A permissive default: the value it actually ships with, and the case for it. */
export interface PermissiveDefault {
  /**
   * The value `USER_CONFIG_DEFAULTS` really carries at this path. Recorded, not
   * derived, so the drift guard can compare the two: a one-line `.default(...)`
   * flip in the schema is likelier drift than a new field, and comparing a
   * declared value against the real one is the only way this registry can
   * notice it.
   */
  value: unknown;
  /** Why the permissive side is the right default here. */
  reason: string;
}

/**
 * Leaves whose default cannot send data off the machine, grant a capability, or
 * relax a bound. Preferences, identifiers, window dressing, and machine-managed
 * bookkeeping.
 *
 * Being on this list is a claim, not a shrug: it says someone looked and found
 * no safety axis. If a field later grows one — a preference that starts
 * triggering network calls — move it.
 */
export const NO_RISK_DEFAULTS: readonly string[] = [
  'version',
  // Absent by default: no old approval waits to be bound, so it binds nothing
  // and approves nothing (DOR-3068). Only the '0.126.1' migration writes it.
  'extensions.legacyUnsourced',
  // Absent by default: no old approval waits for its places, so it gives none
  // (DOR-4891). Only the '0.140.0' migration writes it.
  'extensions.legacySlotless',
  'server.port',
  'server.cwd',
  'server.boundary',
  'server.open',
  'ui.theme',
  'ui.dismissedUpgradeVersions',
  // The owner's own telemetry destinations (DOR-5000): the list starts empty,
  // so none of these leaves has a value until an owner adds one.
  'telemetry.destinations.list[].id',
  'telemetry.destinations.list[].name',
  'telemetry.destinations.list[].enabled',
  'telemetry.destinations.list[].format',
  'telemetry.destinations.list[].url',
  'telemetry.destinations.list[].host',
  'telemetry.destinations.list[].projectKeyRef',
  'telemetry.destinations.list[].endpoint',
  'telemetry.destinations.list[].headers[].name',
  'telemetry.destinations.list[].headers[].valueRef',
  'ui.sidebar.pinned[].kind',
  'ui.sidebar.pinned[].path',
  'ui.sidebar.pinned[].roomId',
  'ui.sidebar.pinnedApps',
  'ui.sidebar.groups[].id',
  'ui.sidebar.groups[].name',
  'ui.sidebar.groups[].items[].kind',
  'ui.sidebar.groups[].items[].path',
  'ui.sidebar.groups[].items[].roomId',
  'ui.sidebar.groups[].sortMode',
  'ui.sidebar.groups[].collapsed',
  'ui.sidebar.groups[].displayFilter',
  'ui.sidebar.groups[].muted',
  'ui.sidebar.groups[].kind',
  'ui.sidebar.groups[].rules.runtimes',
  'ui.sidebar.groups[].rules.namespaces',
  'ui.sidebar.groups[].rules.statuses',
  'ui.sidebar.groups[].rules.lastActiveWithinMs',
  'ui.sidebar.groups[].rules.pathPrefix',
  'ui.sidebar.sections',
  'ui.sidebar.muted[].kind',
  'ui.sidebar.muted[].path',
  'ui.sidebar.muted[].roomId',
  // Where the app last was, per community owner. Restoring a room reauthorizes
  // it server-side, so a default here opens nothing the owner could not.
  'ui.communityNavigation.version',
  'ui.communityNavigation.owners[].ownerKey',
  'ui.communityNavigation.owners[].installationDestination.path',
  'ui.communityNavigation.owners[].installationDestination.search',
  'ui.communityNavigation.owners[].order',
  'ui.communityNavigation.owners[].destinations[].ref',
  'ui.communityNavigation.owners[].destinations[].roomId',
  'ui.communityNavigation.owners[].destinations[].threadId',
  'ui.communityNavigation.owners[].destinations[].scrollAnchorEntryId',
  'ui.sidebar.gettingStarted.retired',
  'ui.sidebar.digest.lastShownDate',
  'ui.promos.dismissedIds',
  'ui.shapes.active',
  'ui.shapes.agentDefaults',
  'ui.shapes.autoFollowAgent',
  'ui.statusBar.pins',
  'ui.composer.richText',
  // Where each mini app's tab shows. An empty list means every tab follows its
  // mini app's own default; nothing here grants anything.
  'ui.panelTabs[].tab',
  'ui.panelTabs[].show.agents',
  'ui.panelTabs[].show.rooms',
  'ui.panelTabs[].show.pages',
  'ui.panelTabs[].hide.agents',
  'ui.panelTabs[].hide.rooms',
  'ui.panelTabs[].hide.pages',
  // When the person saw the "agents now work without asking" notice. It gates
  // that notice and nothing else: no capability, no bound, nothing sent. A wipe
  // that lands it back on `null` shows the notice once more.
  'ui.trustNoticeSeenAt',
  // How a chat with one agent is drawn, and whether its working session can be
  // opened (DOR-3074). Views only: nothing is sent, granted or bounded.
  'ui.dmView',
  'ui.showSessions',
  // Whether agents are drawn as Block Buddies (DOR-3065). A view only.
  'avatars.blockBuddies.enabled',
  // Bookkeeping for the one-shot permission upgrade sweep: which server version
  // already ran it. It grants nothing and no gate reads it.
  'permissions.upgradeSweptVersion',
  // Which apps that step shared, for the trust notice to name. It grants
  // nothing: the sharing itself is the connection's own access level, and a
  // wipe that empties the list only drops the notice's line.
  'permissions.sharedAtUpgrade',
  // How loud DorkOS is, and how long before it tries a louder channel. No data
  // moves on any of these: the sounds and the browser notification are this
  // machine talking to the person at it, and `phoneAfterMinutes` cannot deliver
  // anywhere until a device is separately subscribed — an explicit opt-in that
  // does not exist yet (spec `notification-system`, W3 T10). **When it does,
  // move `escalation.phoneAfterMinutes` out of this list**: a number that starts
  // an outbound send is a safety verdict, not a preference.
  'notifications.escalation.phoneAfterMinutes',
  'notifications.sounds.knock',
  'notifications.sounds.allClear',
  'notifications.sounds.turnEnd',
  'notifications.notifyOnTurnCompleteWhileAway',
  'notifications.browserPermissionPrimerDismissed',
  'logging.level',
  'logging.maxLogSizeKb',
  'logging.maxLogFiles',
  'relay.enabled',
  'relay.dataDir',
  'scheduler.enabled',
  'scheduler.retentionCount',
  // Keeping the computer awake while agents work (spec `keep-awake`). It moves
  // no data and widens no access: it stops idle sleep through the OS's own
  // tool, ends with the server's process, and costs battery, which the Sleep
  // setting says in plain words.
  'keepAwake.whileAgentsWork',
  // How long the Activity feed keeps its rows (spec `audit-trail` §3.5). It
  // holds no message content, moves nothing off the machine and grants
  // nothing, and the audit log keeps every action whatever it says.
  'activity.retentionDays',
  // How long the turn usage ledger keeps its rows (DOR-5017). Numbers only,
  // kept on this computer, never sent anywhere; at least a month by schema.
  'turnUsage.retentionMonths',
  // When an idle agent working copy is tidied away, and how long a queued merge
  // waits its turn. Neither enforces a safety bound: the reap sweep removes
  // nothing that is dirty, unmerged, or being worked in right now — a gate that
  // is asked before the number is, and is pinned red-before/green-after in
  // `room-worktree-manager.ts`'s tests — so no value of the first can lose
  // work, and the second buys patience rather than any file, byte or turn.
  // Both are operator-only to WRITE — one governs a deletion on disk — which is
  // a different question from what their defaults do, and the module docs above
  // say so.
  'rooms.repo.worktreeReapDays',
  'rooms.repo.mergeQueueWaitMs',
  'onboarding.completedSteps',
  'onboarding.skippedSteps',
  'onboarding.startedAt',
  'onboarding.dismissedAt',
  'onboarding.completedAt',
  'onboarding.runtimeDefaultSetAt',
  // The first-run path, the welcome entry and the runtime to undo to (spec
  // `one-minute-onboarding` §7). Each defaults to `null`, which picks nothing,
  // posts nothing and arms nothing: credits are recorded only after a person
  // picked the DorkOS path AND a new link was approved.
  'onboarding.firstRunPath',
  'onboarding.welcomeEntryId',
  'onboarding.priorRuntime',
  'tours.seen',
  'tours.declined',
  // The user profile (spec user-profile-onboarding): empty/null defaults send
  // nothing, grant nothing, and relax no bound. No PROTECTIVE_CARRYOVERS rule:
  // no leaf has a "more protective" direction — losing a profile to a config
  // wipe loses a preference, not a protection, and `rolePromptDismissedAt`
  // resetting merely re-shows one dismissible card.
  'profile.roles',
  'profile.tools',
  'profile.displayName',
  // Who wrote the stored display name (DOR-1022). The default is `null` — "no
  // record" — and null draws no hint, which is the quiet side rather than the
  // protective one: this leaf guards nothing, sends nothing, and bounds nothing.
  // A wipe losing it costs one line of small print under a name, and there is no
  // `PROTECTIVE_CARRYOVERS` rule for the same reason there is none on
  // `profile.displayName` itself — nothing here has a more-protective direction.
  'profile.displayNameSource.kind',
  'profile.displayNameSource.agentName',
  'profile.rolePromptDismissedAt',
  'profile.identityPromptDismissedAt',
  // Zone, hours and away (spec `heartbeats` §3.5): `null` means "not told yet",
  // Monday to Friday 9 to 5, and "here". None guards, sends or bounds anything.
  'profile.timezone',
  'profile.workingHours.days',
  'profile.workingHours.start',
  'profile.workingHours.end',
  'profile.away.until',
  'profile.away.note',
  'agents.defaultDirectory',
  'agents.defaultAgent',
  'agents.dorkBot',
  'workspace.enabled',
  'workspace.rootPath',
  'workspace.portBase',
  'workspace.portBlockSize',
  'workspace.defaultProvider',
  'workspace.retentionCap',
  // When the one-time global-sharing question was last answered. `null` means
  // never asked, which is the state that CAUSES the question rather than
  // silencing it, so nothing about it is a safety axis — the closed door is the
  // empty `harness.global.harnesses` list beside it, which is `safe`.
  'harness.global.askedAt',
  'workbench.defaultViewers',
  'workbench.terminalGraceTtlMinutes',
  'workbench.autoOpenDiff',
  // Fields OF a configured raw-MCP server entry. The protective default is
  // structural: `connectors.rawMcpServers` ships EMPTY, so no tool endpoint
  // exists until a person writes one; these leaves carry no default of their
  // own (they exist only inside an entry someone added).
  'connectors.rawMcpServers[].slug',
  'connectors.rawMcpServers[].displayName',
  'connectors.rawMcpServers[].url',
  'connectors.rawMcpServers[].transport',
  'runtimes.default',
  // The load gate (DOR-4209). When a held job's wait first tells a person, and
  // the person's own additions to the built-in heavy list. The notice holds
  // nothing back and lets nothing through, and an empty `add` leaves the
  // built-in list exactly as shipped, which is the bound; both are preferences.
  'runtimes.loadGate.maxWaitMinutes',
  'runtimes.loadGate.heavyCommands.add',
  // Fields OF a registered Claude account (spec claude-code-accounts). The
  // protection is structural, exactly as it is for the raw-MCP entries above:
  // `runtimes.claudeCode.accounts` ships EMPTY, so no account is known until a
  // person registers one, and these leaves carry no default of their own. A path
  // an id and a human label send nothing and grant nothing on their own — which
  // account WORK runs on is `defaultAccount`, classified `safe` below.
  'runtimes.claudeCode.accounts[].id',
  'runtimes.claudeCode.accounts[].path',
  'runtimes.claudeCode.accounts[].label',
  // A display color, `null` meaning the default for its position: it only
  // changes how an account is drawn (DOR-2379).
  'runtimes.claudeCode.accounts[].color',
  // The standalone default account's color, `null` meaning the default for its
  // position (DOR-2492). Display only, like a row's color.
  'runtimes.claudeCode.defaultAccountColor',
  // Found account folders a person hid from Settings (spec claude-account-ui
  // §7.4). Ships EMPTY, so every found folder is offered; a hidden one only
  // stops being suggested. Nothing is registered, sent or granted either way.
  'runtimes.claudeCode.dismissedFolders',
  // Which projects one registered Claude account may work in (spec
  // `flow-multiproject` §8). Absent reads as "any project", exactly how every
  // account behaved before the rule existed. Its two siblings,
  // `defaultAccountOnlyProjects` and `projectAccounts`, are argued in
  // `PERMISSIVE_DEFAULTS` because a wipe carries them; this one rides on its
  // registry row, which a wipe does not carry, so there is nothing to lose.
  'runtimes.claudeCode.accounts[].onlyProjects',
  // An account a person kept out of automatic moves (Re-seat P0). Absent reads
  // as "may be picked", exactly how every account behaved before the flag
  // existed, and it rides on its registry row, which a wipe does not carry.
  'runtimes.claudeCode.accounts[].noAutoMove',
  // The extension copies a person said "Not now" to in the Activity inbox
  // (DOR-2517). Ships EMPTY, so every extension waiting to run is asked about;
  // an entry only stops the inbox asking again. It approves, runs and grants
  // nothing either way, and losing it only means being asked once more.
  'extensions.dismissedApprovals',
  // The code sources a person trusts outright (spec `flow-multiproject` §9.3).
  // Ships EMPTY, so nothing runs without its own approval until a person says
  // yes to a source. No protective carry-over: a wipe empties it, which is
  // stricter, never looser.
  'extensions.trustedSources[].source',
  'extensions.trustedSources[].trustedAt',
  // The rooms each mini app may read and reply in as the person (DOR-3017).
  // Ships ABSENT, which means none: no mini app reaches any room until a
  // person picks one. A wipe empties it, which is stricter, never looser.
  'extensions.roomAccess',
  // The agent each mini app may forward the person's comments to (DOR-3325).
  // Ships ABSENT, which means none: no mini app forwards anything until a
  // person picks an agent. A wipe empties it, which is stricter, never looser.
  'extensions.forwardAgents',
  // The per-runtime execution defaults all ship `null`, which means "let the
  // runtime choose" — byte-for-byte the behavior before the fields existed. No
  // safety axis: a model id and an effort rung send nothing off the machine,
  // grant no capability, and enforce no bound. Spend is the nearest thing to an
  // axis and it does not qualify — the default picks no model at all, so an
  // upgrade cannot move anybody onto a more expensive one.
  'runtimes.claudeCode.defaultModel',
  'runtimes.claudeCode.defaultEffort',
  'runtimes.opencode.defaultModel',
  'runtimes.codex.defaultModel',
  'runtimes.codex.defaultEffort',
  // A model preference, never a payer: the credits ladder still decides who
  // pays, and `null` lets DorkOS pick (ADR 261010-143211).
  'runtimes.doe.defaultModel',
  'runtimes.opencode.enabled',
  // Admission alone sends nothing: Doe requires an explicit inference choice.
  'runtimes.doe.enabled',
  'runtimes.opencode.binaryPath',
  'runtimes.opencode.port',
  'runtimes.codex.enabled',
  'runtimes.codex.binaryPath',
  // `auto` follows DorkOS's own default, which is app-server since
  // DOR-2719 phase 3; `exec` stays available (ADR 261005-113107).
  'runtimes.codex.transport',
];

/**
 * Leaves whose default is the protective option: a gate that starts closed, a
 * bound that starts on, a list or credential slot that starts empty. Each maps
 * to the value `USER_CONFIG_DEFAULTS` really carries, so the drift guard fails
 * when a `.default(...)` flips underneath the verdict.
 *
 * Most need no carryover rule in `config/protected/protected-state.ts` — a wipe lands on them for
 * free. **Several do have one anyway**, and the distinction matters: the
 * `rooms.*` bounds all ship at a real bound, and a person can tighten PAST
 * them. Landing back on the shipped default would still loosen
 * what they set.
 */
export const SAFE_DEFAULTS: Readonly<Record<string, unknown>> = {
  // The person's own changes on top of the preset start empty: nothing is added
  // to what the preset says (spec `agent-permissions`). The preset itself is
  // argued in PERMISSIVE_DEFAULTS, and an Ask or Blocked entry a person added
  // carries across a wipe (PROTECTIVE_CARRYOVERS).
  'permissions.defaults.areas': {},
  'permissions.defaults.actions': {},
  // Public exposure starts off, with no hostname, token, or edge passcode.
  'tunnel.enabled': false,
  // Devices on the same network stay out until a person lets them in (DOR-2930).
  'server.lanAccess': false,
  'browser.enabled': false,
  // The computer experiment is off until a person enables it.
  'computers.enabled': false,
  // Chatting from the web stays off until a person opts in (DOR-2946).
  'sessionRelay.enabled': false,
  // Agent computers stay off until a person opts in (DOR-5164).
  'remoteComputers.enabled': false,
  // Docs stay off until a person tries them (DOR-2993).
  'docs.enabled': false,
  // Spaces stay hidden until a person opts in (DOR-2740).
  'spaces.enabled': false,
  // No account is open to agents' own picks until a person opens it
  // (DOR-5033). Absent reads as closed, and the '0.142.0' migration writes
  // `false` on every stored row.
  'runtimes.claudeCode.accounts[].agentsMayPick': undefined,
  // No official space until a release or a person names one (spec
  // `official-community-space` D4).
  'spaces.official.url': '',
  // The external A2A surface starts unmounted, so no agent outside DorkOS can
  // reach the ones inside it until a person opens that door (DOR-1304).
  'a2a.enabled': false,
  'runtimes.environment.inherit.claudeCode': [],
  'runtimes.environment.inherit.codex': [],
  'runtimes.environment.inherit.opencode': [],
  'runtimes.environment.inherit.doe': [],
  // No directory is put ahead of the runtimes' own PATH until the owner names one.
  'runtimes.environment.pathPrepend': [],
  'tunnel.domain': null,
  'tunnel.authtoken': null,
  'tunnel.auth': null,
  // Nothing is scanned until a person names a root.
  'mesh.scanRoots': [],
  // Which backend holds what an agent remembers (spec `agent-memory`, D7). A
  // real axis rather than a preference: `'builtin'` is one markdown file beside
  // the agent, on this machine, and every other value this key could name is a
  // backend that holds the same notes somewhere else. The default lands on the
  // one that keeps them here. No PROTECTIVE_CARRYOVERS rule: a wipe lands back
  // on `'builtin'`, which IS the protective value, so there is nothing a
  // carryover could restore that recovery does not already give.
  'memory.provider': 'builtin',
  // The two ceilings on turns agent messaging may start (DOR-791). `null` on
  // either would mean no ceiling at all, which is exactly what shipped before
  // them, so a NUMBER is the protective side of this axis and both ship with
  // one. They are `safe` rather than `permissive` for that reason and not
  // because the numbers are small: 5,000 turns an hour is a real backstop, not
  // an everyday limit, and ADR 260824-120429 argues that trade in full. A person
  // can set either lower, which is why both also carry across a wipe.
  'relay.maxAgentTurnsPerAgentPerHour': 1000,
  'relay.maxAgentTurnsTotalPerHour': 5000,
  // Automatic replies are limited by default (DOR-1428). The three numbers
  // beneath this switch are permissive at the values they now ship — see
  // PERMISSIVE_DEFAULTS — but the switch itself is the protective side of a
  // real axis: off means no bound of any kind runs.
  'rooms.turnLimitsEnabled': true,
  // How many turns one agent may take inside one exchange. A real bound at its
  // default, and the tightest a person might want is lower, so it carries.
  'rooms.maxTurnsPerAgentPerCascade': 10,
  // How long a room waits, and when it gives up. Neither is a spend bound, so
  // the safe value is simply the shipped one.
  'rooms.replyWaitMinutes': 10,
  'rooms.lateReplyCeilingMinutes': 60,
  // The engaged window's two ceilings. Both ARE bounds: they are what stops
  // `engaged` becoming `always` with extra steps, and a person can set either
  // lower. Raised to 60 and 15 by DOR-2823: people expect an answer to a reply
  // an hour later, and agents talking to each other stay at the old 10 and 5
  // whatever these say (`AGENT_POST_WINDOW`), so the longer values only reach a
  // person's own conversation.
  'rooms.engagedWindowMinutes': 60,
  'rooms.engagedWindowPosts': 15,
  // The collect window's two ceilings (room-participation spec §10.4). Both are
  // bounds on how many turns a burst of messages costs — a pause of zero and a
  // cap of one would be one turn per message — so the shipped values are the
  // bounded side, and the protective direction for both is HIGHER.
  'rooms.collectDebounceMs': 500,
  'rooms.collectMaxEntries': 20,
  'rooms.responseGate': 'routing',
  // How many conversations one agent may work in at once. A bound that starts
  // on — well short of the six writers per folder DOR-500 measured as damaging —
  // and the tightest a person might want is `1`, which is why it carries.
  'rooms.maxConcurrentTurnsPerAgent': 3,
  // The two welcome-back bounds (spec `team-room-home`, D5.2). Both bound the
  // noise a return can produce: four hours before an absence counts at all, and
  // at most three posts when it does. Both carry across a wipe, in opposite
  // directions — `maxPosts` is a cap, so tightening it means lowering it, while
  // `absenceThresholdMinutes` is a threshold something has to cross, so
  // tightening it means RAISING it (`direction: 'higher'`).
  'welcomeBack.absenceThresholdMinutes': 240,
  'welcomeBack.maxPosts': 3,
  // Upload size and count caps are real limits at their defaults.
  'uploads.maxFileSize': 10485760,
  'uploads.maxFiles': 10,
  // The copy maker's limits for one published page (DOR-5405): real bounds,
  // at the most DorkOS Publish's contract states.
  'publishing.limits.versionBytes': 1000000,
  'publishing.limits.versionFiles': 100,
  // Spin-off chats running at once: the fixed number it was before it became a
  // setting (DOR-3413), a real bound at its default.
  'runtimes.maxAgentChats': 8,
  // An automatic account move keeps agent work off the main sign-in (DOR-5190):
  // the person's own account stays theirs unless they allow it.
  'runtimes.agentsUseMainSignIn': false,
  // The load gate (DOR-4209): on, at a real bound on how busy the machine may
  // be and how many heavy jobs run at once, with nothing taken off the built-in
  // heavy list. The hard cap is the point a held job runs anyway, so a LONGER
  // cap holds back more; a person can tighten the load and slots by lowering
  // them and the cap by raising it, so those three carry across a wipe.
  'runtimes.loadGate.enabled': true,
  'runtimes.loadGate.maxLoad': 16,
  'runtimes.loadGate.slots': 1,
  'runtimes.loadGate.hardCapMinutes': 240,
  'runtimes.loadGate.heavyCommands.remove': [],
  // The three ceilings a merge into a room's own files is refused against (spec
  // `project-rooms` §3.6). Real bounds at their defaults, on the same footing as
  // the upload caps above: what they hold back is content member agents wrote,
  // arriving in a tree the server owns. A person can tighten any of them, so all
  // three carry across a wipe.
  'rooms.repo.maxFileBytes': 5242880,
  'rooms.repo.maxRepoBytes': 524288000,
  'rooms.repo.maxRoomMdBytes': 24576,
  // No user extension runs its code until a person approves it (DOR-516).
  'extensions.enabled': [],
  'extensions.disabled': [],
  'extensions.approvedToRun': [],
  'extensions.approvedSources': {},
  // Empty with an empty `approvedToRun`: nothing is approved, so no missing
  // entry can stand for "full access" to anything (DOR-2686).
  'extensions.approvedPermissions': {},
  // DorkOS never moves a skill out of an agent tool's own folder on its own
  // until a person turns this on, and even then only inside the agent folders
  // DorkOS owns (DOR-1853). A gate that starts closed on a real
  // safety axis: the move shares a skill with five agent tools and nothing can
  // un-share it.
  'harness.autoAdopt': false,
  // No installed package writes a shell command into a coding agent's hook files
  // until a person approves those exact commands (DOR-522).
  'harness.approvedHooks': [],
  // Wiped to empty as well, and that is the safe direction here too: clearing a
  // refusal re-arms nothing, it only means the next sync asks again (DOR-1849).
  'harness.refusedHooks': [],
  // Wiped, every agent is pinned again on its next turn to what its folder
  // holds then (DOR-3068). That is the one door a wipe opens, and only to
  // whatever was already on disk when the person wiped it.
  'harness.approvedFolderConfig': [],
  'harness.approvedFolderConfigParts': {},
  'harness.refusedFolderConfig': [],
  // Wiped, every changed repo setting waits for a person again, and each repo is
  // compared against whatever its default branch says next (DOR-3298).
  'harness.approvedRepoConfig': [],
  'harness.refusedRepoConfig': [],
  'harness.repoBaselines': {},
  // No agent's own folder allow list applies until a person approves those exact
  // rules (DOR-3039). Clearing a refusal only means the next turn asks again.
  'permissions.approvedFolderAllows': [],
  'permissions.refusedFolderAllows': [],
  'permissions.approvedFolderAllowRules': {},
  // No source is trusted until the owner adds one (fewer-asks §7.2): every read marks as before.
  // The list itself starts empty, so the path to one entry has no value on a fresh install.
  'permissions.trustedSources[]': undefined,
  // Outside text starts at Ask (fewer-asks §7.1): every read marks as before. Turns a stranger
  // starts take only Ask.
  'permissions.outsideText': 'ask',
  'permissions.strangerTurns': 'ask',
  // Nothing DorkOS installed for all your projects is shared into your home
  // directory until you say which agent tools may see it (DOR-1924). An empty
  // list IS off, so the empty default is the closed door.
  'harness.global.harnesses': [],
  'mcp.rateLimit.enabled': true,
  'mcp.rateLimit.maxPerWindow': 60,
  'mcp.rateLimit.windowSecs': 60,
  // ALL telemetry is opt-in (ADR 260727-181825, superseding 260713-143958's
  // Tier 1 posture), and the notice gate starts un-shown on top of that.
  // Nothing is seeded for the three anonymous channels, so a `false` in the file
  // is always a person's: no stored value is off (`telemetry-notice.ts`).
  'telemetry.install': undefined,
  'telemetry.heartbeat': undefined,
  'telemetry.usage': undefined,
  // The person hears about every update, security fixes included (DOR-3069).
  'marketplace.updateNotices': 'all',
  'telemetry.userHasDecided': false,
  'telemetry.lastPromptedVersion': null,
  'telemetry.errorReporting': false,
  // Nothing is seeded (DOR-4999 part 2): no stored value is a no on a source
  // build, and follows `usage` on an official build (ADR 261122-133041).
  'telemetry.linkAnalyticsToAccount': undefined,
  'telemetry.aiMetadata': false,
  // The per-build default's shown marker (ADR 261122-133041) starts `null`:
  // never shown, so nothing stands in for an answer. Its leaves read undefined.
  'telemetry.channelNotice.version': undefined,
  'telemetry.channelNotice.informed': undefined,
  'telemetry.channelNotice.cardShown': undefined,
  'telemetry.channelNotice.valuesStored': undefined,
  // Consented data still goes to dorkos.ai only while a channel is on; this
  // only lets an owner stop it going there (DOR-5000).
  'telemetry.destinations.alsoSendToDorkos': true,
  // No Claude account is chosen, so DorkOS points at whatever the environment
  // already pointed at and reaches for no other sign-in. The directory this names
  // is where that account's credential material lives, which puts it on the same
  // axis as the references below: the slot starts empty (spec claude-code-accounts).
  'runtimes.claudeCode.defaultAccount': null,
  // Credential references start empty (ADR-0315).
  'runtimes.opencode.provider': null,
  'runtimes.opencode.baseURL': null,
  'runtimes.codex.credentialRef': null,
  // No model, endpoint, budget, payer, key or named account is chosen by default.
  'runtimes.doe.profiles': undefined,
  'runtimes.doe.inference.source': undefined,
  'runtimes.doe.inference.provider': undefined,
  'runtimes.doe.inference.protocol': undefined,
  'runtimes.doe.inference.endpoint': undefined,
  'runtimes.doe.inference.model': undefined,
  'runtimes.doe.inference.contextWindow': undefined,
  'runtimes.doe.inference.maxOutputTokens': undefined,
  'runtimes.doe.inference.credentialRef': undefined,
  'runtimes.doe.inference.credentialEndpoint': undefined,

  providers: {},
  // One runtime's own stop. `null` adds nothing of its own: the runtime follows
  // `runtimes.defaultTrustStop`, which is argued in PERMISSIVE_DEFAULTS. A person
  // who set one runtime to Ask keeps it across a wipe (PROTECTIVE_CARRYOVERS).
  'runtimes.claudeCode.defaultTrustStop': null,
  'runtimes.codex.defaultTrustStop': null,
  'runtimes.opencode.defaultTrustStop': null,
  'runtimes.doe.defaultTrustStop': null,
  // No account link, so no identity leaves the machine.
  'cloud.instanceToken': null,
  'cloud.instanceName': null,
  // No name to keep, so the next link never reuses one nobody chose.
  'cloud.instanceNameChosen': false,
  'cloud.linkedAccountLabel': null,
  // No earlier link to continue, so a first link asks for nothing it did not have.
  'cloud.previousLinkProof': null,
  // No runtime runs on DorkOS credits, and no offer is owed: nothing is spent
  // that a person did not choose (ADR 261001-000811).
  'cloud.credits.defaults': {},
  'cloud.credits.offer': 'none',
  // No agent allowed onto credits, and no account the choices belong to yet.
  'cloud.credits.agents': [],
  // No beat's cheap check runs on credits until a person answers the offer (spec `heartbeats` §6.3).
  'heartbeats.triageOnCredits': null,
  // No room chosen: the "nothing is running" notice (DOR-3675) goes to the team room, as a
  // numbers-only DorkOS notice that wakes nothing. Operator-only, so no agent can move it.
  'heartbeats.idleAlertRoomId': null,
  'cloud.credits.linkedTo': null,
  // Managed remote access starts off, with no consent, link or credential (DOR-2086).
  ...CLOUD_REMOTE_SAFE_DEFAULTS,
  // Waking the computer for scheduled runs starts off: it powers the machine up
  // while nobody is there and needs a one-time admin grant (spec `keep-awake`).
  'keepAwake.wakeForScheduledTasks': false,
  // No company certificates: the desktop app trusts only the system's own
  // authorities until a person names a file (DOR-3361).
  'network.extraCaCertsPath': null,
};

/**
 * Leaves whose default is the permissive option, each with the argument for it.
 *
 * Every entry here is a deliberate, reviewable trade — not an oversight. Keep
 * the list short and the reasons concrete; "it is convenient" is not a reason,
 * and a reason that no longer holds means the default should move, not that the
 * text should be softened.
 */
export const PERMISSIVE_DEFAULTS: Readonly<Record<string, PermissiveDefault>> = {
  'harness.folderConfigPinned': {
    value: false,
    reason:
      "On its first start with the folder settings pin (DOR-3068), DorkOS pins the agents that already existed, as they stand, so a person's own agents don't all stop at once; only agents seen after that, whose homes run anything, wait for a person. Once set it is closed to agent writes (operator-only) and carried across a wipe (PROTECTIVE_CARRYOVERS), so a wipe never re-pins.",
  },
  'harness.repoBaselinesPinned': {
    value: false,
    reason:
      "On its first start with the repo settings check (DOR-3298), DorkOS pins the repos it already knew, as they stand, so a person's own projects don't all stop at once; only repos seen after that wait for a person. A fresh install knows almost none. Once set it is closed to agent writes (operator-only) and carried across a wipe (PROTECTIVE_CARRYOVERS), so a wipe never re-pins.",
  },
  'runtimes.claudeCode.defaultAccountOnlyProjects': {
    value: null,
    reason:
      "Main (this computer's own Claude sign-in) may work in any project by default, which is exactly how it behaved before account rules existed (spec `flow-multiproject` §8); a rule nobody asked for would stop work on the one account every install has. A person who keeps Main to some projects narrows where a credential is used, so that rule is closed to agent writes (operator-only) and carried across a wipe (PROTECTIVE_CARRYOVERS).",
  },
  'runtimes.claudeCode.projectAccounts': {
    value: {},
    reason:
      'No project limits which accounts it may use by default, which is how every project behaved before account rules existed (spec `flow-multiproject` §8). A list a person sets for a project narrows which credentials work there, so it is closed to agent writes (operator-only) and carried across a wipe (PROTECTIVE_CARRYOVERS).',
  },
  'tasks.agentModeControl': {
    value: true,
    reason:
      "The owner's rule (DOR-3703, Nov 2): an agent may set its own schedule's mode up to its own level from its own chat. Everything past that still asks or is refused: another agent's task, an approval, a caller outside the chat, a turn that read outside words, a linked worktree. Every change is audited and shown on the task. Off is the kill switch, closed to agent writes (operator-only).",
  },
  'heartbeats.enabled': {
    value: true,
    reason:
      'Agents wake on their own by default (spec `heartbeats` §3.6, PRINCIPLES "proactive co-workers"), but only an agent whose HEARTBEAT.md asks for timed beats runs a turn on a timer; the rest wake on events, and a beat that finds nothing runs no model. Every beat is in the record, and one switch turns them all off.',
  },
  'auth.enabled': {
    value: false,
    reason:
      'Login off by default is progressive disclosure: a single-user local install shows no account concept at all. The relaxation is bounded by two other gates that read this value — `exposure-guard.ts` refuses every non-loopback bind and every tunnel start while login is off, and `host-guard.ts` runs the DNS-rebinding guard specifically in this posture — so the permissive default cannot be combined with exposure.',
  },
  'mcp.enabled': {
    value: true,
    reason:
      'The external tool endpoint answers by default because wiring an agent to DorkOS is the product. It is not ungated: `mcp-auth.ts` fails closed for everything but the handshake and read-only tools, and the per-instance local token gates the rest.',
  },
  'uploads.allowedTypes': {
    value: ['*/*'],
    reason:
      'Accepts every MIME type, because an agent working on a real codebase receives arbitrary file types and a curated allowlist would reject legitimate work. The size and count caps stay on and are a real bound regardless; a person who narrows this list further has that narrowing carried across a wipe and closed to agent writes, same as those two (DOR-1505).',
  },
  'remoteAccess.enabled': {
    value: true,
    reason:
      'The master switch for reaching DorkOS from another device ships on, so an upgrade closes no door a person already opened. On grants nothing by itself: each way in (the own tunnel, managed remote access, network access) starts off and needs its own setup by a person at this computer, and every request from another device still needs a session or a key. Off is the one-switch way to close them all, open to an agent too, and PROTECTIVE_CARRYOVERS keeps it off through a wipe (DOR-3650).',
  },
  'rooms.repo.enabled': {
    value: true,
    reason:
      "A room may have files of its own by default: a git checkout under the DorkOS data directory that member agents run tools in. The narrow reading is that shipping ON grants nothing on the day it lands — no room has files until a member sets them up, which any member agent may now do without asking (DOR-3468) — but the switch is what decides whether that surface can exist at all, and calling it a preference would make the carryover rule beside it read as ceremony. So it is argued here instead. The relaxation is bounded rather than open: every merge is server-mediated and serialized, refused for an escaping symlink or an over-cap file, and nothing in a room's files executes at sync or merge time (git does not clone hooks). Nothing in a room can widen what an agent is permitted to do — permission mode, capability tiers and standing grants stay member-owned and unreachable from room content. Turning it off is one setting that puts every room back to behaving exactly as it does today, nothing on disk is deleted, and PROTECTIVE_CARRYOVERS keeps that off through a wipe.",
  },
  'welcomeBack.enabled': {
    value: true,
    reason:
      'Agents may greet you on your return by default, because a coordination layer whose agents worked all night and said nothing about it has not coordinated anything. The permissive side is bounded rather than open: only agents with a real change to report qualify, at most `maxPosts` of them speak, an absence has to pass `absenceThresholdMinutes` to count, and the posts ride the ordinary room path, so the cascade guard and both automatic-turn spend caps hold them like any other turn.',
  },
  'welcomeBack.offersEnabled': {
    value: true,
    reason:
      'The only default in this table that spends money on its own, and it is listed here rather than argued away: an offer runs an agent for a turn, and shipping ON says yes to that before the person does. The case for it is that the offer is the part of a return worth reading — a note saying what happened is history, a note ending in "want me to open the PR?" is the next thing you would have had to go and ask for — and a spend switch nobody ever finds is a feature nobody has. The relaxation is bounded rather than open: only agents that already earned a note are asked, at most `maxPosts` of them, at most one turn each per return, and every offer rides the ordinary room path, so both automatic-turn caps hold it like any other turn. It is also the most visible one here — the switch states the cost in the sentence beside it, turning it off is one click, and PROTECTIVE_CARRYOVERS keeps that off through a wipe.',
  },
  // The three raised room bounds (DOR-1428, plan `room-turn-limits-overhaul`).
  // Grouped rather than argued three times: they are one decision, and the
  // reason is the same sentence in each.
  'rooms.maxAgentDepth': {
    value: 30,
    reason:
      "Agents get thirty replies in a row rather than three, because three is not a conversation: two agents working something out spend the first two hops agreeing what the question is. The old default was chosen to be obviously safe and turned out to be obviously too small — it stopped exchanges the person had asked for, and the room said so in a notice that read as a fault. It is still a bound in code, still resets on the person's own message, and the hourly caps below are what actually holds the bill.",
  },
  'rooms.maxAutomaticTurnsPerRoomPerHour': {
    value: 1000,
    reason:
      'The per-room hourly cap is raised in proportion to the reply limit above: at sixty an hour a single busy room hit it during ordinary work, and a cap that fires during ordinary work teaches people to turn caps off. It still keeps one runaway room from eating the whole install allowance, which is the job it exists for.',
  },
  'rooms.maxAutomaticTurnsTotalPerHour': {
    value: 5000,
    reason:
      'The install-wide cap, and the one that names the real exposure: a fresh install can now spend about five thousand automatic model turns in an hour if two agents talk in circles all night. That is deliberate — this cap is the backstop, not the everyday limit, and it is set where it stops a runaway rather than where it stops work. ADR 260823-000218 owns the trade in full, including the fact that the numbers are editable and the room says which cap stopped it.',
  },
  'harness.autoSync': {
    value: true,
    reason:
      "Projecting `.agents/` and installed plugins into a project's harness directories is what makes an installed skill actually reach the agent; without it, every install would silently do nothing. Writes are confined to harness directories inside projects the person has already opened.",
  },
  'publishedPages.enabled': {
    value: true,
    reason:
      'Sharing pages ships on from 0.153.2 (DOR-5302): the Published pages screen shows, and a person may share a page by password. On does nothing by itself: nothing is published, shared or sent to DorkOS Cloud until a person (or an agent, through the held share tools) acts on one page, and every share is audited. The three share tools stay off the remote /mcp, and a turn that read outside words asks first. Off is one switch, the Published pages row in the Control Center, closed to agent writes except to turn it off (operator-only).',
  },
  'runtimes.claudeCode.persistentSession': {
    value: true,
    reason:
      'A warm agent holds a process open between messages — the same executable, the same permissions, the same per-dispatch boundary check — so nothing about what it may DO changes and no gate is relaxed. It is listed here rather than as `no-risk` because it does spend something on its own: memory, up to about 1 GB per warm agent. That is bounded in code rather than by this leaf (`runtimes.claudeCode.maxWarmProcesses` caps how many stay warm, and the idle reaper closes the rest), and turning it back off is one switch away: the `Warm agents` row in the Control Center (#1209), which is where the control that left Settings → Experiments now lives.',
  },
  // The two once-per-install Trusted steps (DOR-2739). `null` means "not run
  // yet", and running a step loosens a default, so the unset stamp is the
  // permissive side and a set one is carried across a wipe.
  'permissions.trustedStoresAppliedAt': {
    value: null,
    reason:
      'ADR 261006-225605: the open mesh rule is applied once per install, and the stamp is what stops a second run. A wipe that dropped it would re-open a mesh the person closed in Team → Access on the next boot, so a set stamp carries across a wipe (PROTECTIVE_CARRYOVERS).',
  },
  'permissions.sharedAppsAppliedAt': {
    value: null,
    reason:
      'ADR 261006-225605 and decision D1: each connected app nobody held is shared with every agent once, and named in the trust notice. The stamp is what stops a second run, which would share again an app the person had since chosen agents for, so a set stamp carries across a wipe (PROTECTIVE_CARRYOVERS).',
  },
  // Trusted by default (DOR-2739). Both are one decision, argued once each.
  'permissions.preset': {
    value: 'trusted',
    reason:
      'ADR 261006-225605: in-circle capability defaults to full power; every use is recorded by the audit trail (`audit_events`), and outsider-origin turns seed nothing (`permissionSeedForOrigin`). Safety limits and Reach & secrets still ask, and the Careful preset turns asking back on everywhere at once; a Careful choice carries across a wipe (PROTECTIVE_CARRYOVERS).',
  },
  'runtimes.defaultTrustStop': {
    value: 'autonomy',
    reason:
      'ADR 261006-225605: in-circle capability defaults to full power; every use is recorded by the audit trail (`audit_events`), and outsider-origin turns seed nothing (`permissionSeedForOrigin`). A new session of our own agents edits files and runs commands without asking; a stop a person set to Ask or Act carries across a wipe (PROTECTIVE_CARRYOVERS).',
  },
  'runtimes.claudeCode.maxWarmProcesses': {
    value: null,
    reason:
      'Unset sizes the number of agents that may run at once to the machine: one per 2 GB of memory, at least 12 (the old fixed number) and at most 32 (DOR-3012). It is a resource bound, not a capability grant: nothing about what an agent may do changes, and every turn passes the same gates. What it relaxes is memory, on a machine that has it; a person who wants fewer sets a number.',
  },
  'scheduler.maxConcurrentRuns': {
    value: 4,
    reason:
      'Four scheduled runs at once instead of one moves a resource throttle off the FLOOR of its own declared range (1–10) — it is not a capability grant, because nothing about what a run may do changes, and every run still passes the same approval gates and the same file clamp. What it relaxes is queueing: one slow run no longer holds up every schedule behind it. The bound the schema already enforces is unchanged, and a person who wants the old behavior sets it back to 1.',
  },
};

/**
 * The verdict for one config leaf.
 *
 * @param path - A dot-path as `configSchemaLeafPaths()` reports it.
 * @returns The verdict, or `undefined` when nobody has classified the leaf.
 */
export function verdictFor(path: string): DefaultVerdict | undefined {
  if (Object.hasOwn(PERMISSIVE_DEFAULTS, path)) return 'permissive';
  if (Object.hasOwn(SAFE_DEFAULTS, path)) return 'safe';
  if (NO_RISK_DEFAULTS.includes(path)) return 'no-risk';
  return undefined;
}

/**
 * The default value a verdict claims this leaf ships with, for the drift guard
 * to compare against `USER_CONFIG_DEFAULTS`.
 *
 * `no-risk` leaves carry no recorded value: their whole point is that the value
 * has no safety consequence, so pinning it would be churn on every preference
 * tweak.
 *
 * @param path - A dot-path as `configSchemaLeafPaths()` reports it.
 * @returns The recorded value, or `undefined` when none is recorded.
 */
export function recordedDefaultFor(path: string): { value: unknown } | undefined {
  if (Object.hasOwn(PERMISSIVE_DEFAULTS, path)) {
    return { value: PERMISSIVE_DEFAULTS[path]!.value };
  }
  if (Object.hasOwn(SAFE_DEFAULTS, path)) return { value: SAFE_DEFAULTS[path] };
  return undefined;
}
