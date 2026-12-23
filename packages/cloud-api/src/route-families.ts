import type { V1_ROUTES, v1Path } from './routes.js';

/**
 * Who calls each family of `/v1` routes today.
 *
 * A route in this contract is not a promise that the DorkOS app calls it. Some
 * families are the app's, some are still reached by the app's older,
 * pre-`/v1` client under other paths, and some are written down ahead of the
 * app code that will call them. This table says which, so nobody reads an
 * unused family as dead or a planned one as built. A test on the app side
 * (`apps/server/src/services/core/cloud/__tests__/cloud-api-served.census.test.ts`)
 * holds the app to it, and `route-families.test.ts` holds every route in
 * `routes.ts` to exactly one family.
 */

/**
 * Who calls a route family.
 *
 * - `app`: non-test DorkOS app code calls at least one of the family's routes.
 * - `legacy-client`: the app reaches the same service only through its older,
 *   pre-`/v1` client, under other paths; no app code imports these routes yet.
 * - `planned`: nothing calls the family yet; the ticket that will is named.
 */
export type RouteServed = 'app' | 'legacy-client' | 'planned';

/** A key of {@link V1_ROUTES}. */
export type V1RouteKey = keyof typeof V1_ROUTES;

/** A key of {@link v1Path}. */
export type V1PathKey = keyof typeof v1Path;

/** The routes in one family, and who calls them. */
export type V1RouteFamily = {
  /** The family's fixed paths, as keys of `V1_ROUTES`. */
  readonly routes: readonly V1RouteKey[];
  /** The family's parameterised paths, as keys of `v1Path`. */
  readonly paths: readonly V1PathKey[];
} & (
  | { readonly served: 'app' }
  | {
      readonly served: 'legacy-client';
      /** The older client that calls the service instead, and how. */
      readonly via: string;
    }
  | {
      readonly served: 'planned';
      /** The DorkOS ticket whose app code will call the family. */
      readonly ticket: `DOR-${number}`;
    }
);

/**
 * Every `/v1` route family, keyed by name. Each key of `V1_ROUTES` and `v1Path`
 * belongs to exactly one family. A family is `app` as soon as one of its routes
 * has an app caller, so an `app` family can still hold a route nobody calls.
 */
export const V1_ROUTE_FAMILIES = {
  account: {
    served: 'app',
    routes: ['session', 'account', 'accountExport', 'accountDeletion'],
    paths: [],
  },
  device: {
    served: 'legacy-client',
    via: 'cloud-link-client.ts: the device flow on `/api/auth/device/*`',
    routes: ['deviceCode', 'deviceToken'],
    paths: [],
  },
  instances: {
    served: 'legacy-client',
    via: 'cloud-link-client.ts: `/api/instances/heartbeat` and `/api/instances/revoke`',
    routes: ['instances', 'instancesHeartbeat', 'instancesRevoke'],
    paths: ['instanceOrg'],
  },
  instanceSelf: {
    served: 'app',
    routes: ['instancesHubWake', 'instancesPublishCredential', 'instancesAnalyticsForget'],
    paths: ['instanceViewerOpen'],
  },
  connections: {
    served: 'legacy-client',
    via: 'cloud-link-client.ts: every call on `/api/instances/connectors/*`',
    routes: [
      'connections',
      'connectionsCatalog',
      'connectionsUsage',
      'connectionsAuthenticationFlows',
      'connectionsAuthorityCommands',
      'connectionsExecutions',
      'connectionsEventsPull',
      'connectionsEventsAck',
    ],
    paths: [
      'connection',
      'connectionUsage',
      'toolkitVersion',
      'toolkitOperations',
      'toolkitEvents',
      'authenticationFlow',
      'authorityCommand',
      'execution',
    ],
  },
  billing: {
    served: 'app',
    routes: [
      'entitlements',
      'balance',
      'usage',
      'priceList',
      'nudge',
      'offers',
      'checkout',
      'topup',
      'portal',
      'refunds',
      'statement',
    ],
    paths: [],
  },
  inference: {
    served: 'app',
    routes: ['inferenceTokens', 'inferenceModels'],
    paths: ['inferenceTokenRevoke'],
  },
  orgs: {
    served: 'app',
    routes: ['orgs'],
    paths: [
      'org',
      'orgMembers',
      'orgMember',
      'orgInvitations',
      'orgInvitation',
      'invitationAccept',
      'orgAgents',
    ],
  },
  seats: {
    served: 'app',
    routes: [],
    paths: [
      'orgSeats',
      'seat',
      'seatAssign',
      'seatSuspend',
      'seatResume',
      'seatRelease',
      'seatGrants',
      'seatAddons',
      'seatAddon',
      'seatInbox',
      'seatInboxPull',
      'seatInboxAck',
      'seatPresence',
    ],
  },
  agents: {
    served: 'planned',
    ticket: 'DOR-4953',
    routes: [],
    paths: ['agent', 'agentClaimApprove'],
  },
  addresses: {
    served: 'planned',
    ticket: 'DOR-4953',
    routes: ['addresses'],
    paths: ['address'],
  },
  remote: {
    served: 'app',
    routes: [
      'remoteStatus',
      'remoteOpen',
      'remoteClose',
      'remoteWakeTokens',
      'remoteEnrolment',
      'remoteEnrolmentRequests',
      'remoteAddress',
      'remoteCustomAddress',
      'remoteCredentialsIssue',
      'remoteCredentialsConfirm',
      'remoteCredentialsRevoke',
      'remoteCommands',
      'remoteCommandsAck',
      'remoteEvents',
      'remoteUsage',
    ],
    paths: [
      'orgRemoteDesignation',
      'remoteEnrolmentRequest',
      'remoteEnrolmentRequestApprove',
      'remoteEnrolmentRequestDeny',
    ],
  },
  hubs: {
    served: 'app',
    routes: [
      'hubAssignment',
      'hubAssignmentConfirm',
      'hubNextWake',
      'hubWakePasses',
      'hubLastWake',
    ],
    paths: ['hubWakePass'],
  },
  agentComputers: {
    served: 'planned',
    ticket: 'DOR-2932',
    routes: ['agentComputerAssignment', 'agentComputerActivity'],
    paths: [],
  },
  computers: {
    served: 'planned',
    ticket: 'DOR-2932',
    routes: ['computers'],
    paths: ['computer', 'computerStart', 'computerStop', 'computerLinkCode'],
  },
  directory: {
    served: 'planned',
    ticket: 'DOR-2949',
    routes: ['directory', 'directoryInstanceSelf', 'directorySettings'],
    paths: ['directorySpace'],
  },
  publish: {
    served: 'app',
    routes: ['publishKey', 'publishUploads', 'publishPages', 'publishMcp'],
    paths: [
      'publishUploadBlob',
      'publishUploadCommit',
      'publishUploadAddress',
      'publishPage',
      'publishVersionFiles',
      'publishVersionDownload',
      'publishPageWays',
      'publishPagePassword',
      'publishPageList',
      'publishPageListRemove',
      'publishPagePin',
      'publishPageUnpin',
      'publishPageOpens',
      'publishPageWideningRequests',
      'publishWideningRequest',
    ],
  },
  communities: {
    served: 'app',
    routes: ['communities', 'communitiesNameCheck', 'communitiesMoves', 'communitiesSignIn'],
    paths: [
      'communityClaimLink',
      'communityKeep',
      'communityRestore',
      'communitySeatPreview',
      'communityMove',
      'communityMoveCancel',
    ],
  },
} as const satisfies Record<string, V1RouteFamily>;

/** The name of one `/v1` route family. */
export type V1RouteFamilyName = keyof typeof V1_ROUTE_FAMILIES;
