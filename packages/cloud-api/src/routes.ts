import { communityEnc, enc } from './route-segments.js';

/**
 * Every path in the `/v1` contract, in one place.
 *
 * The paths are here so a caller never hand-builds one and so the conformance
 * fixtures can name a route without repeating a string. Nothing here is a URL:
 * the origin is a runtime value the caller supplies, and no host appears
 * anywhere in this package. Which of them the app calls, which only its older
 * client reaches, and which are planned is `V1_ROUTE_FAMILIES`
 * (`route-families.ts`); a route added here joins a family there.
 */

/** The `/v1` paths that take no path parameter. */
export const V1_ROUTES = {
  session: '/v1/session',
  account: '/v1/account',
  accountExport: '/v1/account/export',
  /**
   * Ask to delete the account, answered with `AccountDeletionResponseSchema`.
   * Nothing is deleted until the person follows the emailed link.
   */
  accountDeletion: '/v1/account/deletion',
  deviceCode: '/v1/device/code',
  deviceToken: '/v1/device/token',
  instances: '/v1/instances',
  instancesHeartbeat: '/v1/instances/heartbeat',
  instancesRevoke: '/v1/instances/revoke',
  connections: '/v1/connections',
  connectionsCatalog: '/v1/connections/catalog',
  connectionsUsage: '/v1/connections/usage',
  connectionsAuthenticationFlows: '/v1/connections/authentication-flows',
  connectionsAuthorityCommands: '/v1/connections/authority-commands',
  connectionsExecutions: '/v1/connections/executions',
  connectionsEventsPull: '/v1/connections/events/pull',
  connectionsEventsAck: '/v1/connections/events/ack',
  entitlements: '/v1/entitlements',
  balance: '/v1/balance',
  usage: '/v1/usage',
  priceList: '/v1/price-list',
  nudge: '/v1/nudge',
  /** Everything the service will sell the caller, answered with `OffersResponseSchema`. */
  offers: '/v1/offers',
  checkout: '/v1/checkout',
  topup: '/v1/topup',
  portal: '/v1/portal',
  /**
   * @deprecated since 0.135, remove in 0.200; remove earlier when `/v2` replaces `/v1`.
   * Withdrawn: DorkOS Cloud does not offer refunds through this API, and the
   * service answers `not_found`; kept so `/v1` code naming it still compiles.
   */
  refunds: '/v1/refunds',
  statement: '/v1/statement',
  inferenceTokens: '/v1/inference/tokens',
  inferenceModels: '/v1/inference/models',
  orgs: '/v1/orgs',
  addresses: '/v1/addresses',
  remoteStatus: '/v1/remote/status',
  remoteOpen: '/v1/remote/open',
  remoteClose: '/v1/remote/close',
  remoteWakeTokens: '/v1/remote/wake-tokens',
  /**
   * Consent to managed remote access. `POST` is a person's browser session
   * (answered with `RemoteEnrolmentSchema`); `DELETE` is the instance's own key
   * or a person's session (answered with `RemoteEnrolmentWithdrawnSchema`).
   */
  remoteEnrolment: '/v1/remote/enrolment',
  /**
   * A machine asks a person to approve managed remote access. Instance API key
   * only; answered with `RemoteEnrolmentRequestSchema`.
   */
  remoteEnrolmentRequests: '/v1/remote/enrolment/requests',
  remoteAddress: '/v1/remote/address',
  remoteCustomAddress: '/v1/remote/address/custom',
  remoteCredentialsIssue: '/v1/remote/credentials/issue',
  remoteCredentialsConfirm: '/v1/remote/credentials/confirm',
  /**
   * An instance revokes its own tunnel credentials. Instance API key only, no
   * body; answered with `RemoteCredentialRevokeResponseSchema`.
   */
  remoteCredentialsRevoke: '/v1/remote/credentials/revoke',
  remoteCommands: '/v1/remote/commands',
  remoteCommandsAck: '/v1/remote/commands/ack',
  /**
   * Batched activity from an instance. Every request names its batch in the
   * `REMOTE_EVENTS_IDEMPOTENCY_HEADER` header.
   */
  remoteEvents: '/v1/remote/events',
  /** Where the caller's account stands against the remote limits, answered with `RemoteUsageResponseSchema`. */
  remoteUsage: '/v1/remote/usage',
  /**
   * Who this hub belongs to, and the keys it serves with. Hub instance key
   * only; answered with `HubAssignmentSchema`.
   */
  hubAssignment: '/v1/hubs/self/assignment',
  /** The hub applied an assignment. Answered with `HubAssignmentConfirmResponseSchema`. */
  hubAssignmentConfirm: '/v1/hubs/self/assignment/confirm',
  /**
   * `PUT` when the hub next has a schedule due (`HubNextWakeRequestSchema`).
   * Hub instance key only; answered 204.
   */
  hubNextWake: '/v1/hubs/self/next-wake',
  /**
   * `POST` a hub's request for a wake pass (`WakePassMintRequestSchema`),
   * answered 201 with `WakePassMintResponseSchema`; `DELETE` revokes every
   * pass the hub holds, answered 204. Hub instance key only.
   */
  hubWakePasses: '/v1/hubs/self/wake-passes',
  /**
   * `GET` why the hub was last woken (`HubLastWakeResponseSchema`), so it can
   * audit the wake. Hub instance key only; answered 200.
   */
  hubLastWake: '/v1/hubs/self/last-wake',
  /**
   * `POST` from a person's own computer, with its instance key and no body, to
   * wake its own account's hub so it can deliver a notice. Answered 202 with
   * `HubWakeResponseSchema`; capped for each computer (`hub-wake.ts`).
   */
  instancesHubWake: '/v1/instances/hub-wake',
  /**
   * `POST` from a linked machine, with its instance key, for the DorkOS Publish
   * key it publishes with (`PublishCredentialSchema`). Each call gives a fresh
   * key and ends the machine's one before (`publish-credential.ts`).
   */
  instancesPublishCredential: '/v1/instances/publish-credential',
  /**
   * `POST` from a linked machine, with its instance key, to forget its own
   * install's analytics (`InstanceAnalyticsForgetRequestSchema`). Answered 202
   * with `InstanceAnalyticsForgetResponseSchema`; a machine forgets only itself.
   */
  instancesAnalyticsForget: '/v1/instances/analytics/forget',
  /** DorkOS Publish: the key the request carried (`PublishKeySchema`). Any working key. */
  publishKey: '/v1/publish/key',
  /** DorkOS Publish, step one: send a file list (`PublishUploadRequestSchema`). */
  publishUploads: '/v1/publish/uploads',
  /** DorkOS Publish: list the account's pages (`PublishPageListSchema`). */
  publishPages: '/v1/publish/pages',
  /**
   * DorkOS Publish's MCP server (`publish-mcp.ts`): Streamable HTTP, `POST`
   * only and stateless; `GET` and `DELETE` answer 405. Signed in with an
   * account key, the same as every Publish call.
   */
  publishMcp: '/v1/publish/mcp',
  /**
   * Which hub this agent computer works for, and the code it links with. That
   * computer's own instance key only; answered with `AgentComputerAssignmentSchema`.
   */
  agentComputerAssignment: '/v1/agent-computers/self/assignment',
  /**
   * `PUT` whether this agent computer is in the middle of work
   * (`AgentComputerActivityRequestSchema`). That computer's own instance key
   * only; answered 204.
   */
  agentComputerActivity: '/v1/agent-computers/self/activity',
  /**
   * The account's cloud agent computers. `GET` lists them
   * (`CloudComputerListResponseSchema`); `POST` makes one
   * (`CloudComputerCreateResponseSchema`).
   */
  computers: '/v1/computers',
  /** The account directory, answered with `DirectorySchema`. */
  directory: '/v1/directory',
  /**
   * This instance's report. `PUT` sends it (`DirectoryReportResponseSchema`);
   * `DELETE` removes it when the link or the report is turned off
   * (`DirectoryRemovedResponseSchema`).
   */
  directoryInstanceSelf: '/v1/directory/instances/self',
  /** `PATCH` the account's settings, answered with `DirectorySettingsSchema`. */
  directorySettings: '/v1/directory/settings',
  communities: '/v1/communities',
  communitiesNameCheck: '/v1/communities/name-check',
  communitiesMoves: '/v1/communities/moves',
  /** The Community servers where this account signs a person in, answered with `CommunitySignInResponseSchema`. */
  communitiesSignIn: '/v1/communities/sign-in',
} as const;

/** One of the fixed `/v1` paths. */
export type V1Route = (typeof V1_ROUTES)[keyof typeof V1_ROUTES];

/**
 * The `/v1` paths that take a path parameter, as builders.
 *
 * Each takes opaque identifiers and returns a path. Identifiers are
 * percent-encoded on the way in, and a dot segment is refused outright, so an
 * identifier cannot change which route is called. See {@link enc} for why
 * percent-encoding alone is not enough.
 */
export const v1Path = {
  /**
   * The route for one connection.
   *
   * @param connectionId - The connection's opaque identifier.
   */
  connection: (connectionId: string) => `/v1/connections/${enc(connectionId)}`,
  /**
   * The usage route for one connection.
   *
   * @param connectionId - The connection's opaque identifier.
   */
  connectionUsage: (connectionId: string) => `/v1/connections/${enc(connectionId)}/usage`,
  /**
   * The route for one toolkit's catalog version.
   *
   * @param toolkit - The toolkit's opaque identifier.
   */
  toolkitVersion: (toolkit: string) => `/v1/connections/toolkits/${enc(toolkit)}/version`,
  /**
   * The route for one toolkit's operations.
   *
   * @param toolkit - The toolkit's opaque identifier.
   */
  toolkitOperations: (toolkit: string) => `/v1/connections/toolkits/${enc(toolkit)}/operations`,
  /**
   * The route for one toolkit's events.
   *
   * @param toolkit - The toolkit's opaque identifier.
   */
  toolkitEvents: (toolkit: string) => `/v1/connections/toolkits/${enc(toolkit)}/events`,
  /**
   * The route for one authentication flow.
   *
   * @param flowId - The flow's opaque identifier.
   */
  authenticationFlow: (flowId: string) => `/v1/connections/authentication-flows/${enc(flowId)}`,
  /**
   * The route for one authority command.
   *
   * @param commandId - The command's opaque identifier.
   */
  authorityCommand: (commandId: string) => `/v1/connections/authority-commands/${enc(commandId)}`,
  /**
   * The route for one execution attempt.
   *
   * @param attemptId - The attempt's opaque identifier.
   */
  execution: (attemptId: string) => `/v1/connections/executions/${enc(attemptId)}`,
  /**
   * The route that relinks one instance to an organization.
   *
   * @param instanceId - The instance's opaque identifier.
   */
  instanceOrg: (instanceId: string) => `/v1/instances/${enc(instanceId)}/org`,
  /**
   * The revoke route for one minted inference token.
   *
   * @param tokenId - The token's opaque identifier.
   */
  inferenceTokenRevoke: (tokenId: string) => `/v1/inference/tokens/${enc(tokenId)}/revoke`,
  /**
   * The route for one organization.
   *
   * @param orgId - The organization's opaque identifier.
   */
  org: (orgId: string) => `/v1/orgs/${enc(orgId)}`,
  /**
   * The members route for one organization.
   *
   * @param orgId - The organization's opaque identifier.
   */
  orgMembers: (orgId: string) => `/v1/orgs/${enc(orgId)}/members`,
  /**
   * The route for one membership.
   *
   * @param orgId - The organization's opaque identifier.
   * @param memberId - The member's opaque identifier.
   */
  orgMember: (orgId: string, memberId: string) => `/v1/orgs/${enc(orgId)}/members/${enc(memberId)}`,
  /**
   * The invitations route for one organization.
   *
   * @param orgId - The organization's opaque identifier.
   */
  orgInvitations: (orgId: string) => `/v1/orgs/${enc(orgId)}/invitations`,
  /**
   * The route for one invitation within an organization.
   *
   * @param orgId - The organization's opaque identifier.
   * @param invitationId - The invitation's opaque identifier.
   */
  orgInvitation: (orgId: string, invitationId: string) =>
    `/v1/orgs/${enc(orgId)}/invitations/${enc(invitationId)}`,
  /**
   * The route that accepts one invitation.
   *
   * @param invitationId - The invitation's opaque identifier.
   */
  invitationAccept: (invitationId: string) => `/v1/invitations/${enc(invitationId)}/accept`,
  /**
   * The seats route for one organization.
   *
   * @param orgId - The organization's opaque identifier.
   */
  orgSeats: (orgId: string) => `/v1/orgs/${enc(orgId)}/seats`,
  /**
   * The agents route for one organization.
   *
   * @param orgId - The organization's opaque identifier.
   */
  orgAgents: (orgId: string) => `/v1/orgs/${enc(orgId)}/agents`,
  /**
   * The remote-designation route for one organization. `POST` designates an
   * instance (`RemoteDesignationRequestSchema` → `RemoteDesignationSchema`);
   * `GET` reads the current one (`RemoteDesignationStatusSchema`).
   *
   * @param orgId - The organization's opaque identifier.
   */
  orgRemoteDesignation: (orgId: string) => `/v1/orgs/${enc(orgId)}/remote/designation`,
  /**
   * The route for one enrolment request. `GET` reads where it stands
   * (`RemoteEnrolmentRequestStatusSchema`), with the API key of the instance
   * that made it.
   *
   * @param requestId - The request's opaque identifier.
   */
  remoteEnrolmentRequest: (requestId: string) => `/v1/remote/enrolment/requests/${enc(requestId)}`,
  /**
   * The route where a person approves one enrolment request. A person's browser
   * session only; takes `RemoteEnrolmentApproveRequestSchema` and answers with
   * `RemoteEnrolmentRequestStatusSchema`.
   *
   * @param requestId - The request's opaque identifier.
   */
  remoteEnrolmentRequestApprove: (requestId: string) =>
    `/v1/remote/enrolment/requests/${enc(requestId)}/approve`,
  /**
   * The route where a person declines one enrolment request. A person's browser
   * session only, no body; answers with `RemoteEnrolmentRequestStatusSchema`.
   *
   * @param requestId - The request's opaque identifier.
   */
  remoteEnrolmentRequestDeny: (requestId: string) =>
    `/v1/remote/enrolment/requests/${enc(requestId)}/deny`,
  /**
   * The route for one agent.
   *
   * @param agentId - The agent's opaque identifier.
   */
  agent: (agentId: string) => `/v1/agents/${enc(agentId)}`,
  /**
   * The route that approves one agent claim.
   *
   * @param agentId - The agent's opaque identifier.
   * @param claimId - The claim's opaque identifier.
   */
  agentClaimApprove: (agentId: string, claimId: string) =>
    `/v1/agents/${enc(agentId)}/claims/${enc(claimId)}/approve`,
  /**
   * The route for one seat.
   *
   * @param seatId - The seat's opaque identifier.
   */
  seat: (seatId: string) => `/v1/seats/${enc(seatId)}`,
  /**
   * The assign route for one seat.
   *
   * @param seatId - The seat's opaque identifier.
   */
  seatAssign: (seatId: string) => `/v1/seats/${enc(seatId)}/assign`,
  /**
   * The suspend route for one seat.
   *
   * @param seatId - The seat's opaque identifier.
   */
  seatSuspend: (seatId: string) => `/v1/seats/${enc(seatId)}/suspend`,
  /**
   * The resume route for one seat.
   *
   * @param seatId - The seat's opaque identifier.
   */
  seatResume: (seatId: string) => `/v1/seats/${enc(seatId)}/resume`,
  /**
   * The release route for one seat.
   *
   * @param seatId - The seat's opaque identifier.
   */
  seatRelease: (seatId: string) => `/v1/seats/${enc(seatId)}/release`,
  /**
   * The grants route for one seat.
   *
   * @param seatId - The seat's opaque identifier.
   */
  seatGrants: (seatId: string) => `/v1/seats/${enc(seatId)}/grants`,
  /**
   * The add-ons route for one seat.
   *
   * @param seatId - The seat's opaque identifier.
   */
  seatAddons: (seatId: string) => `/v1/seats/${enc(seatId)}/addons`,
  /**
   * The route for one add-on kind on one seat.
   *
   * @param seatId - The seat's opaque identifier.
   * @param kind - The add-on's opaque identifier.
   */
  seatAddon: (seatId: string, kind: string) => `/v1/seats/${enc(seatId)}/addons/${enc(kind)}`,
  /**
   * The read-only inbox browse route for one seat.
   *
   * @param seatId - The seat's opaque identifier.
   */
  seatInbox: (seatId: string) => `/v1/seats/${enc(seatId)}/inbox`,
  /**
   * The inbox pull route for one seat.
   *
   * @param seatId - The seat's opaque identifier.
   */
  seatInboxPull: (seatId: string) => `/v1/seats/${enc(seatId)}/inbox/pull`,
  /**
   * The inbox acknowledgement route for one seat.
   *
   * @param seatId - The seat's opaque identifier.
   */
  seatInboxAck: (seatId: string) => `/v1/seats/${enc(seatId)}/inbox/ack`,
  /**
   * The presence route for one seat.
   *
   * @param seatId - The seat's opaque identifier.
   */
  seatPresence: (seatId: string) => `/v1/seats/${enc(seatId)}/presence`,
  /**
   * The route for one address.
   *
   * @param addressId - The address's opaque identifier.
   */
  address: (addressId: string) => `/v1/addresses/${enc(addressId)}`,
  /**
   * The route that issues a fresh owner-claim link for one hosted community,
   * answered with `CommunityClaimLinkSchema`. Only while the community is
   * `pending_owner`, and refused with `conflict` otherwise; the previous link
   * stops working.
   *
   * @param communityId - The community's permanent identifier.
   */
  communityClaimLink: (communityId: string) =>
    `/v1/communities/${communityEnc(communityId)}/claim-link`,
  /**
   * The route that keeps one hosted community open. Takes
   * `CommunityKeepRequestSchema` and answers with `CommunityKeepResponseSchema`;
   * a stale `expectedHeldCommunityIds` is refused with `conflict`.
   *
   * @param communityId - The community's permanent identifier.
   */
  communityKeep: (communityId: string) => `/v1/communities/${communityEnc(communityId)}/keep`,
  /**
   * The route that reopens one held community, answered with
   * `HostedCommunitySchema`. It never puts another community on hold: a
   * community that does not fit is refused with `entitlement_required`, and a
   * hold the host placed with `forbidden`.
   *
   * @param communityId - The community's permanent identifier.
   */
  communityRestore: (communityId: string) => `/v1/communities/${communityEnc(communityId)}/restore`,
  /**
   * The route that previews what one more invite does to the seats a hosted
   * space counts, answered with `CommunitySeatPreviewSchema`. A `GET` that
   * makes no invite, holds no seat and promises nothing. Only an owner or an
   * admin of the space may ask, and another member is `forbidden`; a space the
   * caller cannot see is `not_found`, the same as one that does not exist. When one more person would be refused, the answer is
   * `person_seat_required` with the service's words and an `actionUrl`.
   *
   * @param communityId - The community's permanent identifier.
   */
  communitySeatPreview: (communityId: string) =>
    `/v1/communities/${communityEnc(communityId)}/seat-preview`,
  /**
   * The route for one move, answered with `CommunityMoveSchema`.
   *
   * @param moveId - The move's opaque identifier.
   */
  communityMove: (moveId: string) => `/v1/communities/moves/${enc(moveId)}`,
  /**
   * The route that cancels one move, answered with `CommunityMoveSchema`.
   * Allowed until the move is `ready`, and refused with `conflict` after that.
   * Cancelling removes the new community and everything uploaded for it.
   *
   * @param moveId - The move's opaque identifier.
   */
  communityMoveCancel: (moveId: string) => `/v1/communities/moves/${enc(moveId)}/cancel`,
  /**
   * Delete one cloud agent computer, its disk and its snapshots, answered with
   * `CloudComputerDeletedResponseSchema`. The person only, with a recent
   * sign-in.
   *
   * @param computerId - The computer's opaque identifier.
   */
  computer: (computerId: string) => `/v1/computers/${enc(computerId)}`,
  /**
   * Start one cloud agent computer, answered with
   * `CloudComputerTransitionResponseSchema`. Takes an optional
   * `CloudComputerStartRequestSchema` body saying why.
   *
   * @param computerId - The computer's opaque identifier.
   */
  computerStart: (computerId: string) => `/v1/computers/${enc(computerId)}/start`,
  /**
   * Stop one cloud agent computer, answered with
   * `CloudComputerTransitionResponseSchema`.
   *
   * @param computerId - The computer's opaque identifier.
   */
  computerStop: (computerId: string) => `/v1/computers/${enc(computerId)}/stop`,
  /**
   * Hand the service the link code the hub minted for one of its account's
   * agent computers (`AgentComputerLinkCodeRequestSchema`). Hub instance key
   * only; answered 204.
   *
   * @param computerId - The computer's opaque identifier.
   */
  computerLinkCode: (computerId: string) => `/v1/computers/${enc(computerId)}/link-code`,
  /**
   * Ask one of the account's computers to dial its hub, answered with
   * `ViewerOpenResponseSchema`.
   *
   * @param instanceId - The computer's instance identifier.
   */
  instanceViewerOpen: (instanceId: string) => `/v1/instances/${enc(instanceId)}/viewer-open`,
  /**
   * `DELETE` one of the hub's wake passes, answered 204, also for a pass
   * already revoked, expired or unknown. Hub instance key only.
   *
   * @param passId - The pass's id from its mint.
   */
  hubWakePass: (passId: string) => `/v1/hubs/self/wake-passes/${enc(passId)}`,
  /**
   * Forget one space in the account directory, answered with
   * `DirectoryRemovedResponseSchema`.
   *
   * @param spaceId - The directory's identifier for the space.
   */
  directorySpace: (spaceId: string) => `/v1/directory/spaces/${enc(spaceId)}`,
  /**
   * DorkOS Publish, step two: `PUT` one blob's raw bytes, answered 204.
   *
   * @param uploadId - The upload from step one.
   * @param sha256 - The blob's sha256, as lowercase hex.
   */
  publishUploadBlob: (uploadId: string, sha256: string) =>
    `/v1/publish/uploads/${enc(uploadId)}/blobs/${enc(sha256)}`,
  /**
   * DorkOS Publish, step three: commit an upload (`PublishCommitRequestSchema`).
   * May answer `sharing_off` when it changes what a page with a way in shows.
   *
   * @param uploadId - The upload from step one.
   */
  publishUploadCommit: (uploadId: string) => `/v1/publish/uploads/${enc(uploadId)}/commit`,
  /**
   * DorkOS Publish: a single-use upload address (`PublishUploadAddressSchema`).
   * `PUT` one blob's raw bytes with no `Authorization` header, answered 204.
   * A caller opens the `url` the service gave, never one built here: this
   * exists for the service and its tests.
   *
   * @param token - The address's opaque token.
   */
  publishUploadAddress: (token: string) => `/v1/publish/upload-addresses/${enc(token)}`,
  /**
   * DorkOS Publish: `GET` a page with its versions, or `DELETE` it to take it down.
   * Taking it down never answers `sharing_off`.
   *
   * @param pageId - The page's identifier.
   */
  publishPage: (pageId: string) => `/v1/publish/pages/${enc(pageId)}`,
  /**
   * DorkOS Publish: one version's file list (`PublishVersionFilesSchema`).
   *
   * @param pageId - The page's identifier.
   * @param version - The version number.
   */
  publishVersionFiles: (pageId: string, version: number | string) =>
    `/v1/publish/pages/${enc(pageId)}/versions/${enc(String(version))}/files`,
  /**
   * DorkOS Publish: one version's files as one zip, an attachment.
   *
   * @param pageId - The page's identifier.
   * @param version - The version number.
   */
  publishVersionDownload: (pageId: string, version: number | string) =>
    `/v1/publish/pages/${enc(pageId)}/versions/${enc(String(version))}/download`,
  /**
   * DorkOS Publish: turn one way in on or off (`PublishSetWaysRequestSchema`).
   * Turning a way on (password or link) may answer `sharing_off`; turning a way
   * off never does.
   *
   * @param pageId - The page's identifier.
   */
  publishPageWays: (pageId: string) => `/v1/publish/pages/${enc(pageId)}/ways`,
  /**
   * DorkOS Publish: a new password (`PublishNewPasswordRequestSchema`). May
   * answer `sharing_off`.
   *
   * @param pageId - The page's identifier.
   */
  publishPagePassword: (pageId: string) => `/v1/publish/pages/${enc(pageId)}/password`,
  /**
   * DorkOS Publish: add one list entry (`PublishListAddRequestSchema`). May
   * answer `sharing_off`.
   *
   * @param pageId - The page's identifier.
   */
  publishPageList: (pageId: string) => `/v1/publish/pages/${enc(pageId)}/list`,
  /**
   * DorkOS Publish: remove one list entry (`PublishListRemoveRequestSchema`).
   * Never answers `sharing_off`.
   *
   * @param pageId - The page's identifier.
   */
  publishPageListRemove: (pageId: string) => `/v1/publish/pages/${enc(pageId)}/list/remove`,
  /**
   * DorkOS Publish: show one version (`PublishPinRequestSchema`). May answer
   * `sharing_off` when it changes what a page with a way in shows.
   *
   * @param pageId - The page's identifier.
   */
  publishPagePin: (pageId: string) => `/v1/publish/pages/${enc(pageId)}/pin`,
  /**
   * DorkOS Publish: show the newest version again (`PublishUnpinRequestSchema`).
   * May answer `sharing_off` when it changes what a page with a way in shows.
   *
   * @param pageId - The page's identifier.
   */
  publishPageUnpin: (pageId: string) => `/v1/publish/pages/${enc(pageId)}/unpin`,
  /**
   * DorkOS Publish: who opened the page (`PublishOpenLogSchema`).
   *
   * @param pageId - The page's identifier.
   */
  publishPageOpens: (pageId: string) => `/v1/publish/pages/${enc(pageId)}/opens`,
  /**
   * DorkOS Publish: ask a person to approve a widening (`PublishWideningRequestSchema`).
   * Never answers `sharing_off`: with no approval path it answers
   * `approval_unavailable`, whatever the switch says.
   *
   * @param pageId - The page's identifier.
   */
  publishPageWideningRequests: (pageId: string) =>
    `/v1/publish/pages/${enc(pageId)}/widening-requests`,
  /**
   * DorkOS Publish: a widening request's state (`PublishWideningStateSchema`).
   *
   * @param requestId - The request's identifier.
   */
  publishWideningRequest: (requestId: string) => `/v1/publish/widening-requests/${enc(requestId)}`,
} as const;
