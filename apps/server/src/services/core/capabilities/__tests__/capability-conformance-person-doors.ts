/**
 * The deps of a person's doors on the capability mount (DOR-4978) for the
 * conformance suite: each refuses or answers on its own before reaching a
 * real store, as the suite asks of a wired capability.
 */
import { createTestDb } from '@dorkos/test-utils/db';
import type { CapabilityDeps } from '../capability-definition.js';

/**
 * A person's MCP servers for every agent, chat from the web switched off,
 * agent folders where no agent lives, the owner's connection doors and the
 * person's extension doors and lists, an empty Inbox and no push devices, the
 * crash-report intake, no feedback reports, the port check, no terminals, a project's
 * agent-file status and writes, the instructions views, no approval waiting, an empty claim feed, the profile and read-state doors,
 * which refuse any call with no room author before these run, no chat
 * that ran out of usage, no document channel for a canvas document's doors, no approval cards, and no Agent browser.
 */
export const conformancePersonDoorDeps: Pick<
  CapabilityDeps,
  | 'globalMcpPersonDeps'
  | 'sessionRelayDeps'
  | 'agentHomeDeps'
  | 'connectionOwnerDeps'
  | 'extensionPersonDeps'
  | 'extensionDecisionListDeps'
  | 'programDeps'
  | 'notificationReadDeps'
  | 'pushDoorDeps'
  | 'clientErrorDeps'
  | 'feedbackHistoryDeps'
  | 'feedbackSendDeps'
  | 'searchDoorDeps'
  | 'portCheckDeps'
  | 'connectionAccessDeps'
  | 'providerKeyDeps'
  | 'terminalDoorDeps'
  | 'sessionLocationDeps'
  | 'harnessStatusDeps'
  | 'harnessWriteDeps'
  | 'instructionsViewDeps'
  | 'pendingApprovalDeps'
  | 'mcpConfigDeps'
  | 'claimFeedDeps'
  | 'claimChatDeps'
  | 'profileDoorDeps'
  | 'readStateDoorDeps'
  | 'continueOptionsDeps'
  | 'canvasDocReadDeps'
  | 'canvasDocWriteDeps'
  | 'telemetryDestinationDeps'
  | 'publishingDeps'
  | 'localBrowserDoorDeps'
  | 'approvalWithdrawDeps'
> = {
  // `/api/approvals/{id}/full-detail`: no card is kept here (DOR-4978).
  approvalWithdrawDeps: { db: createTestDb() },
  // `/api/local-browser`: behind the `local-browser` bar, so a call with no mount pass is refused
  // before any of these run (DOR-4978).
  localBrowserDoorDeps: {
    modes: () => {
      throw new Error('no Agent browser runs in conformance');
    },
    profiles: {
      list: () => [],
      get: () => undefined,
      bind: () => undefined,
      unbind: () => undefined,
    },
    sharing: { agent: () => undefined },
    controls: {} as never,
    removal: {} as never,
    refusalOf: () => undefined,
    audit: () => undefined,
  },
  // `/api/programs`: behind the person bar, so a call with no mount pass is refused
  // before any of these run (DOR-5313).
  programDeps: {
    db: {} as NonNullable<CapabilityDeps['programDeps']>['db'],
    savedKey: { refresh: async () => undefined, id: async () => undefined, idNow: () => undefined },
    ownerId: () => undefined,
    createKey: async () => ({ id: 'conformance-key', key: 'conformance-key' }),
    removeKey: () => undefined,
    audit: () => undefined,
  },
  // `/api/extensions`: the doors are behind the person bar, so a call with no mount pass is
  // refused before any of these run; the lists read no mini apps (DOR-4978).
  extensionPersonDeps: {
    manager: {
      listPublic: () => [],
      listShadowedPublic: () => [],
      listRecords: () => [],
      // The rescans (DOR-4978): nothing to scan, and no folder's mini apps change.
      requestRefresh: () => undefined,
      updateCwd: async () => ({ added: [], removed: [] }),
      // One mini app's own reads and its server start: none is installed.
      get: () => undefined,
    } as unknown as NonNullable<CapabilityDeps['extensionPersonDeps']>['manager'],
    broadcastReloaded: () => undefined,
    personActor: () => ({ actorType: 'user', actorLabel: 'You' }),
    // Its saved data: no mini app is installed, so each read answers not found.
    dorkHome: '/made-up/conformance-home',
  },
  // `/api/extension-decisions`: no extension system runs, so there is nothing to wait for.
  extensionDecisionListDeps: {},
  // `/api/connectors`: behind the account-decision bar, so a call with no mount proof is
  // refused before any of these run (DOR-4978).
  // The app catalog has no bar: with no request it refuses itself, once this says no cloud call failed.
  connectionOwnerDeps: {
    cloudRefusalCode: () => undefined,
  } as unknown as NonNullable<CapabilityDeps['connectionOwnerDeps']>,
  // The owner's access doors: behind the same bar, refused before any of these run.
  connectionAccessDeps: {} as NonNullable<CapabilityDeps['connectionAccessDeps']>,
  // `/api/connectors/providers`: nothing set up.
  providerKeyDeps: {
    bootstrapper: {
      listStatuses: async () => [],
      appConnections: async () => ({
        ways: [],
        newApps: { status: 'setup_needed', reason: 'nothing_set_up' },
      }),
      // Removing a key is behind the owner bar, refused before either of these runs.
      credentialNameFor: () => undefined,
      reload: async () => {
        throw new Error('no provider runs in conformance');
      },
    },
    credentialStore: {
      put: async () => {
        throw new Error('no key is saved in conformance');
      },
      delete: async () => undefined,
    },
  },
  // `GET /api/notifications`: an empty Inbox (DOR-4978).
  // Its writes refuse a caller the mount handed no answer about, before these run.
  notificationReadDeps: {
    service: {
      list: () => ({ notifications: [], nextBeforeId: null, unreadCount: 0 }),
      markRead: () => ({ ok: true, marked: 0, unreadCount: 0 }),
      markAllRead: () => ({ ok: true, marked: 0, unreadCount: 0 }),
    },
  },
  // `/api/push`: person-only reads and writes refused before the store, like the Inbox's writes.
  pushDoorDeps: {
    subscriptions: { upsert: () => ({}) as never, remove: () => 0, list: () => [] },
    channel: { publicKey: () => null },
  },
  // `/api/sessions/{id}/continue-options` and `/continue`: a person's; no chat ran out.
  continueOptionsDeps: { read: async () => 'no-limit', cancel: async () => 'NO_LIMIT' },
  // `/api/errors` drops every report, and `/api/workbench` finds nothing listening and no page.
  clientErrorDeps: { capture: async () => undefined },
  // `/api/feedback/mine`: this install sent no reports.
  feedbackHistoryDeps: { list: async () => [] },
  // Sending one and searching both need the request, so each refuses before these run.
  feedbackSendDeps: {
    identityOf: async () => undefined,
    serverLog: async () => undefined,
    chatExcerpt: async () => undefined,
    roomExcerpt: async () => undefined,
    send: async () => ({ ok: false }),
  },
  searchDoorDeps: {
    answer: () => ({ ok: true, response: { results: [], warnings: [] } }),
    roomScope: () => new Map(),
    readableSessions: () => new Set(),
  },
  portCheckDeps: {
    probe: async () => false,
    personalComputer: () => true,
    frameScripts: async () => ({ bridge: 'unknown' }),
  },
  // `/api/terminal`: opening one is refused below the mount, and closing one closes nothing.
  terminalDoorDeps: {
    create: async () => {
      throw new Error('no terminal opens in conformance');
    },
    destroy: () => undefined,
  },
  // `/api/session-locations`: a call with no request is refused before the store.
  sessionLocationDeps: {
    store: {
      findByCwd: () => undefined,
      countFor: () => 0,
      save: () => undefined,
      owned: () => undefined,
      allocateLocationChat: () => ({ kind: 'missing' }),
      allocateAgentChat: () => ({ kind: 'missing' }),
    },
  },
  // `/api/harness/status`: no project folder is there.
  harnessStatusDeps: { read: async () => ({ ok: false, refusal: 'missing' }) },
  // Behind the person bar and the decision-authority bar, so a call with no mount pass is refused
  // before these run.
  harnessWriteDeps: {
    sync: async () => ({ ok: false, refusal: 'missing' }),
    moveSkill: async () => ({ ok: false, refusal: 'missing' }),
  },
  instructionsViewDeps: {
    template: async () => {
      throw new Error('no instructions are read in conformance');
    },
    agent: async () => undefined,
  },
  // `/api/approvals/pending`: nothing waits, and with no request it answers its own failure.
  pendingApprovalDeps: {
    approvals: { pendingFolders: () => [], listPending: () => [] },
    resolveProjects: async () => undefined,
  },
  // `/api/mcp-config`: no runtime here, and no folder is there.
  mcpConfigDeps: {
    hasRuntime: () => false,
    read: async () => {
      throw new Error('no folder');
    },
    pathRefusal: () => null,
  },
  // Claiming a waiting chat: none waits, so every id is refused.
  claimChatDeps: {
    store: { getById: () => undefined, claim: () => undefined },
    bindingStore: {
      create: async () => {
        throw new Error('no chat route is made in conformance');
      },
      getById: () => undefined,
    },
  },
  // `/api/relay/unclaimed-chats`: an empty feed, and no connection here can leave a chat.
  claimFeedDeps: {
    store: {
      list: () => [],
      getById: () => undefined,
      ignore: () => undefined,
      block: () => undefined,
    },
  },
  // `/api/profile` and `PUT /api/read-cursors`: no room author off the REST path, so each
  // call is refused before any of these run (DOR-4978).
  profileDoorDeps: {} as NonNullable<CapabilityDeps['profileDoorDeps']>,
  readStateDoorDeps: {} as NonNullable<CapabilityDeps['readStateDoorDeps']>,
  // A canvas document's reads (DOR-5595): no document channel, so each answers `503`.
  canvasDocReadDeps: { channel: () => undefined },
  canvasDocWriteDeps: { channel: () => undefined },
  // `GET /api/agents/current` and the persona move: no agent lives in any folder.
  agentHomeDeps: { agentAt: async () => null },
  // `/api/telemetry-destinations`: behind the person bar, so a call with no mount pass is
  // refused before any of these run (DOR-5000).
  telemetryDestinationDeps: {} as NonNullable<CapabilityDeps['telemetryDestinationDeps']>,
  // `/api/mcp-servers`: person-only, so the anonymous probe is refused before any of these run.
  globalMcpPersonDeps: {
    store: {} as NonNullable<CapabilityDeps['globalMcpPersonDeps']>['store'],
    ledger: {} as NonNullable<CapabilityDeps['globalMcpPersonDeps']>['ledger'],
    agents: () => [],
    ownerExists: () => true,
  },
  // `/api/session-relay`: the experiment is off, so each door answers its own `/api` 404.
  sessionRelayDeps: {
    isHub: () => false,
    enabled: () => false,
    ownerExists: () => false,
    readPin: () => null,
    updatePin: async () => null,
    clearPin: () => undefined,
    closeRelay: () => undefined,
    dial: { connected: () => false, homeProblem: () => null },
    suggestedName: () => 'conformance',
    presence: () => ({ active: false, devices: [] }),
    devices: () => [],
    passkeys: { readKeys: () => null, keysUnreadable: () => false },
    withPinLock: async (change) => change(),
    link: async () => ({ ok: false, reason: 'bad-code' }),
    recordAudit: () => undefined,
  },
  // Published pages (publish-and-share §8): no DorkOS Publish address and no key, so every
  // page call answers `no_account` before it reads a file or a record; the key doors are
  // behind the person bar.
  publishingDeps: {
    copy: {} as NonNullable<CapabilityDeps['publishingDeps']>['copy'],
    records: {} as NonNullable<CapabilityDeps['publishingDeps']>['records'],
    keys: { read: async () => undefined, set: async () => {}, clear: async () => {} },
    serviceUrl: () => undefined,
    copyLimits: () => ({ versionBytes: 1, versionFiles: 1 }),
    docThread: {} as NonNullable<CapabilityDeps['publishingDeps']>['docThread'],
    agentFolderOf: () => undefined,
    agentIdOf: () => undefined,
    agentNameOf: () => undefined,
    pageRoomIdOf: () => undefined,
    channelNamed: () => undefined,
    turnReadOutsideWords: () => false,
    recordMarkRefused: () => undefined,
    markOutside: () => undefined,
    audit: () => undefined,
  },
};
