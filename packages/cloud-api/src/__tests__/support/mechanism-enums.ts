/**
 * Every enum this package exports under its own name, with the one-line reason
 * it is mechanism rather than catalog.
 *
 * A new exported enum fails the test below until somebody writes its reason
 * here. That is the point: the question "is this mechanism or is this catalog?"
 * has to be answered by a person, once, in writing — a machine cannot tell
 * `'priority'` from a subscription tier by looking at it.
 */
export const MECHANISM_ENUMS: Record<string, string> = {
  HubSecretSettingKindSchema:
    'the kinds of secret a hub can list after signing everyone out; defined by the protocol',
  HubSecretSettingProviderSchema:
    'who a listed secret is for: services the app already names for the owner`s own keys, so no typed name crosses the wire; not what anyone bought or what Cloud routes to',
  ProblemCodeSchema: 'failure codes describe the protocol, not what anybody bought',
  PublishAbilitySchema: 'what a DorkOS Publish key may do; abilities the protocol defines',
  PublishAbilityReadSchema: 'the same abilities, read tolerantly; an unknown one grants nothing',
  PublishLimitKindSchema: 'which stated Publish limit a refusal met; names no amount',
  PublishMalformedReasonSchema:
    'why a Publish request could not be read; the protocol`s own refusals',
  PublishMcpToolNameSchema:
    'the tools the Publish MCP server offers; each is one call of the protocol',
  PublishMcpToolErrorCodeSchema:
    'why a Publish MCP tool refused; the protocol`s own refusals, plus one for widening',
  PublishNotPublishableReasonSchema:
    'why a file list cannot be published; rules about files, not plans',
  ScopeSchema: 'scopes are abilities the protocol defines',
  AuthenticationKindSchema: 'which authentication flow to run; names no vendor',
  ConnectionStatusSchema: 'the lifecycle of a connection',
  ConnectionGrantSubjectSchema:
    'whose calls a grant answers for: one agent, every agent, or one extension',
  ConnectionOperationClassificationSchema: 'what an operation can do: read, write or destructive',
  RemoteAccessCapabilitySchema: 'how the tunnel behaves, not what was bought',
  CustomAddressCapabilitySchema: 'whether the mechanism is available, not its price',
  SupportCapabilitySchema: 'which channel, not which subscription',
  CostBasisSchema: 'where a price came from, not what the price is',
  OfferIntervalSchema: 'how often a charge repeats, not what is on sale',
  AmountKindSchema: 'whether an amount counts money or credits, not what either is worth',
  UsageStateSchema: 'how a credit or subscription position reads at a glance',
  UsageGroupBySchema: 'how to group a query',
  InferenceRefusalReasonSchema: 'conditions a caller can act on',
  InferenceFormatSchema: 'which wire a request is encoded in, named by its endpoint field',
  OrgKindSchema: 'personal or shared; a structural fact',
  MemberRoleSchema: 'what a member may do',
  InvitationStatusSchema: 'how far an invitation has got',
  SeatKindSchema: 'whether a seat holds a person or an agent',
  SeatStatusSchema: 'where a seat is in its lifecycle',
  AgentClaimStatusSchema: 'how far a claim to an identity has got',
  AddressStatusSchema: 'whether an address is live or has been retired',
  InboxSourceKindSchema: 'where an item arrived from',
  PresenceStateSchema: 'how reachable a seat is',
  RemoteModeSchema: 'how remote access is arranged',
  RemoteStateSchema: 'where the tunnel is in its lifecycle',
  CustomAddressStatusSchema: 'where a hostname is in its setup',
  CertificateStateSchema: 'where a certificate is in its issuance',
  RemoteCommandOutcomeSchema: 'what an instance did with a command it leased',
  RemoteCeilingUnitSchema: 'what a usage figure is counted in, not what anybody bought',
  RemoteCeilingStateSchema: 'where an account stands against a limit, not which limit it has',
  HostedCommunityStateSchema: 'the Community server`s own lifecycle, not what anybody bought',
  HostedSpaceKindSchema: 'a team space or an open community; a structural fact',
  HostedCommunityHoldReasonSchema: 'which way out of a hold to offer; names no allowance',
  CommunityNameUnavailableReasonSchema: 'why a short name cannot be used right now',
  CommunityMoveStateSchema: 'the stages of reading an owner export into a new community',
  CommunityMoveFailureCodeSchema: 'what went wrong with an export, in terms a person can act on',
  WakePassReasonSchema: 'why a pass may wake its hub; names no allowance',
  HubAssignmentStateSchema: 'whether a hub belongs to a person yet; names no allowance',
  CloudComputerStateSchema: 'where an agent computer is in its life, not what anybody bought',
  CloudComputerStopReasonSchema: 'why an agent computer is stopped, in terms the app can show',
  CloudComputerStartReasonSchema: 'what woke a computer (a turn, a viewer, a beat), for metering',
  DirectoryInstanceRoleSchema: 'which of three program roles an instance plays; a structural fact',
  DirectoryAvailabilitySchema: 'whether something reported recently, derived from a timestamp',
  DirectoryReachLevelSchema: 'how far a person let the web reach a computer, set at that computer',
  DirectoryReportReachSchema: 'whether a computer offers its own page, set at that computer',
  DirectorySpaceSourceSchema: 'how the account learned of a space, not what it costs',
  DirectorySpaceRoleSchema: 'what a person may do in a space, not what they bought',
  DirectorySpaceStateSchema: 'whether a space is open or archived',
};
