/**
 * The calls that moved onto the generated API client (DOR-5473) send exactly
 * the requests their hand-written calls did: method, URL and body (each key
 * below), JSON typing, the cookie, and the window's own `X-Client-Id` header
 * where one was sent.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAccountMethods } from '../account-methods';
import { createAccountSigninMethods } from '../account-signin-methods';
import { createCloudMethods } from '../cloud-methods';
import { createComputerMethods } from '../computer-methods';
import { createConnectorMethods } from '../connector-methods';
import { createFrameBridgeMethods } from '../frame-bridge-methods';
import { createGlobalMcpMethods } from '../global-mcp-methods';
import { createMarketplaceMethods } from '../marketplace-methods';
import { createMcpMethods } from '../mcp-methods';
import { createMeshMethods } from '../mesh-methods';
import { createOnboardingMethods } from '../onboarding-methods';
import { createPermissionMethods } from '../permission-methods';
import { createProfileMethods } from '../profile-methods';
import { createProjectMethods } from '../project-methods';
import { createPushMethods } from '../push-methods';
import { createQueuedChatMethods } from '../queued-chat-methods';
import { createRelayMethods } from '../relay-methods';
import { createRemoteAccessMethods } from '../remote-access-methods';
import { createSessionLocationMethods } from '../session-location-methods';
import { createSessionMethods } from '../session-methods';
import { createSystemMethods } from '../system-methods';
import { createTasksMethods } from '../task-methods';
import { createTeamMethods } from '../team-methods';
import { createWorkQueueMethods } from '../work-queue-methods';
import { answer } from './request-stub';

afterEach(() => vi.unstubAllGlobals());

const base = '/api';
const window1 = () => 'window-1';
const computer = createComputerMethods(base, window1);
const perms = createPermissionMethods(base);
const signin = createAccountSigninMethods(base);
const profile = createProfileMethods(base);
const tasks = createTasksMethods(base);
const queue = createWorkQueueMethods(base);
const locations = createSessionLocationMethods(base);
const cloud = createCloudMethods(base);
const system = createSystemMethods(base);
const conn = createConnectorMethods(base);
const relay = createRelayMethods(base, window1);
const mcp = createMcpMethods(base);
const accounts = createAccountMethods(base);
const market = createMarketplaceMethods(base);
const mesh = createMeshMethods(base);
const target = {
  installPath: '/x',
  latestVersion: '2.0.0',
  disclosed: null,
  contentHash: 'sha256:a',
};
const chats = createSessionMethods(base, window1, new Map(), new Map());
const A = 'POST /api/sessions/s1/answers';
const documentSave = {
  documentId: 'doc-1',
  eventId: '10000000-0000-4000-8000-000000000001',
  incarnation: {
    v: 1 as const,
    documentId: 'doc-1',
    physicalOpenedAt: '2026-10-15T00:00:00.000Z',
    channelCreatedAt: '2026-10-15T00:00:00.000Z',
    generation: 'a'.repeat(64),
  },
};
const stdio = { transport: 'stdio' as const, command: 'npx', args: [], env: {} };
const input = {
  leaseId: 'l1',
  generation: 2,
  kind: 'pointer',
  x: 1,
  y: 2,
  action: 'move',
} as const;

/** Calls that name this window in their own `X-Client-Id` header. */
const ownHeader: Record<string, () => Promise<unknown>> = {
  'GET /api/computers': () => computer.getComputer(),
  'POST /api/computers': () => computer.createComputer(),
  'PUT /api/computers/running': () => computer.startComputer(),
  'DELETE /api/computers/running': () => computer.stopComputer(),
  'POST /api/computers/sign-in-window': () => computer.signInComputer(),
  'POST /api/computers/sessions': () => computer.createComputerSession(),
  'POST /api/computers/control': () => computer.acquireComputerControl(),
  'DELETE /api/computers/control {"leaseId":"l1"}': () => computer.releaseComputerControl('l1'),
  [`POST /api/computers/input ${JSON.stringify(input)}`]: () => computer.sendComputerInput(input),
  'GET /api/computers/frame': () => computer.getComputerFrame(),
  // Both ids are escaped now; the hand-written call sent the session id raw.
  'POST /api/sessions/chat%20a/queue/m%2F1/steer': () =>
    createQueuedChatMethods(base, window1).steerQueuedChatMessage('chat a', 'm/1'),
};

const plain: Record<string, () => Promise<unknown>> = {
  // Every answer to a prompt is one door, by kind (DOR-4982).
  [`${A} {"kind":"approve","toolCallId":"t1","alwaysAllow":true,"alwaysAllowBreadth":"server"}`]:
    () => chats.approveTool('s1', 't1', 'server'),
  [`${A} {"kind":"deny","toolCallId":"t1","reason":"no"}`]: () =>
    chats.denyTool('s1', 't1', ' no '),
  [`${A} {"kind":"approve-batch","toolCallIds":["t1"]}`]: () => chats.batchApprove('s1', ['t1']),
  [`${A} {"kind":"deny-batch","toolCallIds":["t1"]}`]: () => chats.batchDeny('s1', ['t1']),
  [`${A} {"kind":"answer","toolCallId":"t1","answers":{"0":"x"}}`]: () =>
    chats.submitAnswers('s1', 't1', { 0: 'x' }),
  [`${A} {"kind":"elicitation","interactionId":"i1","action":"decline"}`]: () =>
    chats.submitElicitation('s1', 'i1', 'decline'),
  'POST /api/sessions/s1/interrupt': () => chats.interruptSession('s1'),
  'DELETE /api/sessions/s1/tasks/t1': () => chats.stopTask('s1', 't1'),
  'GET /api/projects?limit=200': () => createProjectMethods(base).listProjects(),
  'GET /api/projects/lookup?cwd=%2Fmy+repo%2B2': () =>
    createProjectMethods(base).resolveProject('/my repo+2'),
  'GET /api/team?limit=200': () => createTeamMethods(base).getTeamRoster(),
  'GET /api/team/a%2Fb%20c/rooms': () => createTeamMethods(base).listMemberRooms('a/b c'),
  'POST /api/onboarding/first-run {"path":"none"}': () =>
    createOnboardingMethods(base).chooseFirstRunPath({ path: 'none' }),
  'POST /api/onboarding/welcome': () => createOnboardingMethods(base).postOnboardingWelcome(),
  'POST /api/session-locations {"cwd":"/repo"}': () => locations.createSessionLocation('/repo'),
  'GET /api/session-locations/a%20b': () => locations.getSessionLocation('a b'),
  'POST /api/workbench/bridge {"kind":"proxy","port":5173,"path":"/"}': () =>
    createFrameBridgeMethods(base).getFrameBridgeStatus({ kind: 'proxy', port: 5173, path: '/' }),
  'POST /api/remote-access/enrolment': () => createRemoteAccessMethods(base).startRemoteEnrolment(),
  'POST /api/remote-access/mode {"mode":"managed"}': () =>
    createRemoteAccessMethods(base).setRemoteAccessMode('managed'),
  'POST /api/lan-access {"enabled":false}': () =>
    createRemoteAccessMethods(base).setLanAccess(false),
  // Sign-in: the account pin lives only in the body; no pin means no body (DOR-1651).
  'POST /api/runtimes/claude-code/login {"accountId":"two"}': () =>
    signin.delegateRuntimeLogin('claude-code', { accountId: 'two' }),
  'POST /api/runtimes/codex/login': () => signin.delegateRuntimeLogin('codex', {}),
  'GET /api/runtimes/claude-code/signins': () => signin.getClaudeSigninPolicy(),
  'POST /api/runtimes/claude-code/signins/organizations {"orgId":"o1","label":"Acme"}': () =>
    signin.changeClaudeSigninPolicy({ action: 'add-org', orgId: 'o1', label: 'Acme' }),
  'DELETE /api/runtimes/claude-code/signins/organizations/o%201': () =>
    signin.changeClaudeSigninPolicy({ action: 'remove-org', orgId: 'o 1' }),
  'POST /api/runtimes/claude-code/signins/folders {"accountId":"acc"}': () =>
    signin.changeClaudeSigninPolicy({ action: 'exclude-folder', accountId: 'acc' }),
  'DELETE /api/runtimes/claude-code/signins/folders/a%2Fc': () =>
    signin.changeClaudeSigninPolicy({ action: 'allow-folder', accountId: 'a/c' }),
  'PUT /api/runtimes/claude-code/signins/a%2Fc/confirmation': () =>
    signin.changeClaudeSigninPolicy({ action: 'accept', accountId: 'a/c' }),
  // Profile.
  'PATCH /api/profile {"displayName":"Sam"}': () => profile.updateProfile('Sam'),
  'DELETE /api/profile/avatar': () => profile.deleteProfileAvatar(),
  'POST /api/profile/identities/m%2F1': () => profile.setIdentityLinkedToMe('m/1', true),
  'DELETE /api/profile/identities/m%2F1': () => profile.setIdentityLinkedToMe('m/1', false),
  // Work queues.
  'GET /api/agents/a%20b/work-queue': () => queue.getWorkQueue('a b'),
  'PATCH /api/agents/a/work-queue {"enabled":true}': () =>
    queue.updateWorkQueue('a', { enabled: true }),
  'PUT /api/work-queues/stopped {"stopped":true}': () => queue.setWorkQueuesStopped(true),
  'PUT /api/agents/a/work-queue/order {"itemIds":["i1","i2"]}': () =>
    queue.reorderWorkQueue('a', ['i1', 'i2']),
  'POST /api/agents/a/work-queue/items {"title":"Ship","prompt":"Ship it"}': () =>
    queue.addWorkItem('a', { title: 'Ship', prompt: 'Ship it' }),
  'DELETE /api/agents/a/work-queue/items/i%2F1': () => queue.removeWorkItem('a', 'i/1'),
  'PATCH /api/agents/a%201/work-queue/items/i%2F1 {"status":"queued"}': () =>
    queue.requeueWorkItem('a 1', 'i/1'),
  // Tasks. `null` clears a schedule's effort, so it must reach the server as `null`.
  'GET /api/tasks?limit=200': () => tasks.listTasks(),
  // The task id is escaped now; the hand-written call sent it raw.
  'PATCH /api/tasks/task%20a {"effort":null}': () => tasks.updateTask('task a', { effort: null }),
  'DELETE /api/tasks/t1': () => tasks.deleteTask('t1'),
  'POST /api/tasks/t1/approve-file {"hash":"h1"}': () => tasks.approveTaskFile('t1', null, 'h1'),
  'POST /api/tasks/t1/approve-file {"capAt":"2026-01-01T00:00:00Z","hash":"h1"}': () =>
    tasks.approveTaskFile('t1', '2026-01-01T00:00:00Z', 'h1'),
  'GET /api/tasks/runs?scheduleId=t1&status=failed&limit=5&cursor=c1': () =>
    tasks.listTaskRuns({ scheduleId: 't1', status: 'failed', limit: 5, cursor: 'c1' }),
  'GET /api/tasks/runs': () => tasks.listTaskRuns(),
  'GET /api/tasks/runs/r1': () => tasks.getTaskRun('r1'),
  'POST /api/tasks/t1/trigger': () => tasks.triggerTask('t1', {}),
  'POST /api/tasks/t1/trigger {"permissionMode":"acceptEdits"}': () =>
    tasks.triggerTask('t1', { permissionMode: 'acceptEdits' }),
  'PATCH /api/tasks/runs/r1 {"status":"cancelled"}': () => tasks.cancelTaskRun('r1'),
  // Permissions. `null` puts an area back to its default, so it must reach the server.
  'GET /api/permissions': () => perms.getPermissions(),
  'GET /api/agents/agent%201/permissions': () => perms.getAgentPermissions('agent 1'),
  'GET /api/agents/agent%2F1/level': () => perms.getAgentLevel('agent/1'),
  'PATCH /api/agents/agent%201/permissions {"areas":{"files":null,"web":"ask"},"surface":"agent-page"}':
    () =>
      perms.patchAgentPermissions('agent 1', {
        areas: { files: null, web: 'ask' },
        surface: 'agent-page',
      }),
  'PUT /api/permissions/preset {"preset":"balanced","surface":"settings"}': () =>
    perms.setPermissionPreset({ preset: 'balanced', surface: 'settings' }),
  'PATCH /api/permissions/defaults {"areas":{"files":null},"surface":"settings"}': () =>
    perms.patchPermissionDefaults({ areas: { files: null }, surface: 'settings' }),
  'GET /api/permissions/history': () => perms.getPermissionHistory(),
  'GET /api/permissions/history?cursor=c': () =>
    perms.getPermissionHistory({ agentId: '', cursor: 'c', limit: 0 }),
  'GET /api/permissions/history?agentId=a+1&cursor=c&limit=5': () =>
    perms.getPermissionHistory({ agentId: 'a 1', cursor: 'c', limit: 5 }),
  'POST /api/permissions/history/e%2F1/reversal {}': () => perms.undoPermissionChange('e/1'),
  // Cloud. The bodyless writes send no body, as they always have.
  'POST /api/cloud/link-flows': () => cloud.startCloudLink(),
  'GET /api/cloud/account-link': () => cloud.getCloudLinkStatus(),
  'DELETE /api/cloud/link-flows/current': () => cloud.cancelCloudLink(),
  'DELETE /api/cloud/account-link': () => cloud.unlinkCloud(),
  'GET /api/cloud/status': () => cloud.getCloudStatus(),
  'POST /api/cloud/account-link/checks': () => cloud.checkCloudLink(),
  'GET /api/cloud/offers': () => cloud.getCloudOffers(),
  'POST /api/cloud/seats/s%2F1/assign {"subject":{"kind":"user","id":"u1"}}': () =>
    cloud.assignCloudSeat('s/1', { kind: 'user', id: 'u1' }),
  'POST /api/cloud/billing/portal {}': () => cloud.createCloudBillingSession('portal'),
  'POST /api/cloud/billing/checkout {"skuId":"k1"}': () =>
    cloud.createCloudBillingSession('checkout', 'k1'),
  'POST /api/cloud/account/exports': () => cloud.requestCloudAccountExport(),
  'POST /api/cloud/account/deletion': () => cloud.requestCloudAccountDeletion(),
  'PUT /api/cloud/credits/default {"runtime":"codex","useCredits":true}': () =>
    cloud.setCloudCreditsDefault('codex', true),
  'POST /api/cloud/communities {"idempotencyKey":"k","name":"Team"}': () =>
    cloud.startHostedCommunity({ idempotencyKey: 'k', name: 'Team' }),
  'POST /api/cloud/communities/c%2F1/keep {"expectedHeldCommunityIds":["c2"]}': () =>
    cloud.keepHostedCommunity('c/1', ['c2']),
  'POST /api/cloud/communities/c%2F1/restorations': () => cloud.restoreHostedCommunity('c/1'),
  'PUT /api/cloud/communities/moves/m%2F1/file': () => cloud.retryHostedCommunityMoveUpload('m/1'),
  // Connectors. A paged list asks for its first page at the full page size.
  'GET /api/connectors/providers': () => conn.getConnectorProviders(),
  'PUT /api/connectors/providers/a%2Fb/credential {"secret":"s"}': () =>
    conn.putConnectorCredential('a/b', 's'),
  'DELETE /api/connectors/providers/a%2Fb/credential': () => conn.deleteConnectorCredential('a/b'),
  'GET /api/connectors/catalog?q=work+mail&cursor=n%2Fp&limit=25': () =>
    conn.getConnectorCatalog({ query: 'work mail', cursor: 'n/p', limit: 25 }),
  'GET /api/connectors/connections?limit=200': () => conn.getConnectorConnections(),
  'GET /api/connectors/connections/c%2F1': () => conn.getConnectorConnection('c/1'),
  'GET /api/connectors/connections/c%2F1/events/definitions?cursor=x%2Fy': () =>
    conn.listConnectionEventDefinitions('c/1', 'x/y'),
  'GET /api/connectors/connections/c%2F1/events/subscriptions': () =>
    conn.listConnectionEventSubscriptions('c/1'),
  'POST /api/connectors/connections/c%2F1/events/subscriptions {"definitionId":"d"}': () =>
    conn.createConnectionEventSubscription('c/1', { definitionId: 'd' } as never),
  'DELETE /api/connectors/connections/c%2F1/events/subscriptions/s%2F1': () =>
    conn.deleteConnectionEventSubscription('c/1', 's/1'),
  'GET /api/connectors/connections/c%2F1/events/source': () => conn.getConnectionEventSource('c/1'),
  'PUT /api/connectors/connections/c%2F1/events/source {"webhookSecret":"w"}': () =>
    conn.configureConnectionEventSource('c/1', { webhookSecret: 'w' } as never),
  'POST /api/connectors/connections {"toolkit":"gmail","idempotencyKey":"k"}': () =>
    conn.startConnectorAuthentication({ toolkit: 'gmail', idempotencyKey: 'k' } as never),
  'GET /api/connectors/authentication-flows/f%2F1': () => conn.pollConnectorAuthentication('f/1'),
  'PATCH /api/connectors/connections/c%2F1 {"label":"Work"}': () =>
    conn.renameConnectorConnection('c/1', { label: 'Work' }),
  'POST /api/connectors/connections/c%2F1/reconnect {"idempotencyKey":"k"}': () =>
    conn.reconnectConnectorConnection('c/1', { idempotencyKey: 'k' } as never),
  'GET /api/connectors/connections/c%2F1/disconnect-impact': () =>
    conn.getConnectorDisconnectImpact('c/1'),
  'GET /api/connectors/apps/g%2Fm/actions?providerInstanceId=p+1': () =>
    conn.getConnectorAppActions('g/m', 'p 1'),
  'DELETE /api/connectors/connections/c%2F1': () => conn.disconnectConnectorConnection('c/1'),
  'GET /api/connectors/agents/a%2F1/connections?limit=200': () =>
    conn.getAgentConnectorConnections('a/1'),
  'GET /api/connectors/every-agent-grants?limit=200': () => conn.getEveryAgentConnectorGrants(),
  'GET /api/connectors/sessions/s%2F1/connections?limit=200': () =>
    conn.getSessionConnectorConnections('s/1'),
  'PUT /api/connectors/sessions/s%2F1/connections/c%2F1 {"on":false}': () =>
    conn.setSessionConnectorAccess('s/1', 'c/1', { on: false }),
  'POST /api/connectors/executions {"agentId":"a"}': () =>
    conn.executeConnector({ agentId: 'a' } as never),
  'GET /api/connectors/usage/agent?agentId=a&cursor=c&limit=5': () =>
    conn.getAgentConnectorUsage({ agentId: 'a', cursor: 'c', limit: 5 }),
  'GET /api/connectors/usage/operator?connectionId=c': () =>
    conn.getOperatorConnectorUsage({ connectionId: 'c' as never }),
  'POST /api/connectors/reconciliation/previews {"connectionId":"c"}': () =>
    conn.previewConnectorReconciliation({ connectionId: 'c' } as never),
  'POST /api/connectors/reconciliation/revisions {"previewId":"p"}': () =>
    conn.applyConnectorReconciliation({ previewId: 'p' } as never),
  'DELETE /api/connectors/connections/c%2F1/every-agent': () =>
    conn.stopSharingConnectorWithEveryAgent('c/1'),
  'POST /api/connectors/reviews {"reason":"r"}': () =>
    conn.createConnectorManagementReview({ reason: 'r' } as never),
  'GET /api/connectors/reviews?state=pending&limit=200': () =>
    conn.getConnectorManagementReviews('pending'),
  'GET /api/connectors/reviews/r%2F1': () => conn.getConnectorManagementReview('r/1'),
  'POST /api/connectors/reviews/r%2F1/decision {"decision":"denied"}': () =>
    conn.resolveConnectorManagementReview('r/1', { decision: 'denied' }),
  'POST /api/connectors/agent-requests/q%2F1/decision {"decision":"denied"}': () =>
    conn.resolveConnectorAgentRequest('q/1', { decision: 'denied' }),
  'POST /api/connectors/agent-requests/q%2F1/authentication-flows {"label":"Work"}': () =>
    conn.startConnectorAgentRequestAuthentication('q/1', { label: 'Work' } as never),
  'GET /api/connectors/agent-requests/q%2F1/authentication-flows/f%2F1': () =>
    conn.pollConnectorAgentRequestAuthentication('q/1', 'f/1'),
  'GET /api/connectors/access-changes/x%2F1': () => conn.getAccessChange('x/1'),
  'DELETE /api/connectors/holds/h%2F1': () => conn.cancelHeldConnectorAction('h/1'),
  // Files, diffs and system reads. A flag goes out only when it is on.
  'GET /api/directory?path=%2Fa+b&showHidden=true&limit=200': () =>
    system.browseDirectory('/a b', true),
  'GET /api/directory?limit=200': () => system.browseDirectory(undefined, false),
  'GET /api/directory/default': () => system.getDefaultCwd(),
  'PUT /api/config/agents/defaultAgent {"value":"a"}': () => system.setDefaultAgent('a'),
  'GET /api/files/content?cwd=%2Fr&path=a+b.md': () => system.readFileContent('/r', 'a b.md'),
  'GET /api/diff/baseline?cwd=%2Fr&path=a&sessionId=s1&mode=head': () =>
    system.readDiffBaseline('/r', 'a', 's1', 'head'),
  'POST /api/diff/baseline/advance {"cwd":"/r","path":"a","sessionId":"s1"}': () =>
    system.advanceDiffBaseline('/r', 'a', 's1'),
  'POST /api/diff/revert {"cwd":"/r","path":"a","sessionId":"s1"}': () =>
    system.revertDiffBaseline('/r', 'a', 's1'),
  'POST /api/files {"cwd":"/r","path":"d","type":"dir"}': () =>
    system.createEntry('/r', 'd', 'dir'),
  'POST /api/files {"cwd":"/r","path":"f","type":"file","content":"x"}': () =>
    system.createEntry('/r', 'f', 'file', 'x'),
  'DELETE /api/files?cwd=%2Fr&path=d&recursive=true': () =>
    system.deleteEntry('/r', 'd', { recursive: true }),
  'DELETE /api/files?cwd=%2Fr&path=f': () => system.deleteEntry('/r', 'f'),
  'POST /api/files/rename {"cwd":"/r","from":"a","to":"b"}': () =>
    system.renameEntry('/r', 'a', 'b'),
  'POST /api/files/reveal {"cwd":"/r","path":"a"}': () => system.revealEntry('/r', 'a'),
  'GET /api/commands?refresh=true&cwd=%2Fr&sessionId=s1&runtime=codex&limit=200': () =>
    system.getCommands(true, '/r', { sessionId: 's1', runtime: 'codex' }),
  'GET /api/commands?limit=200': () => system.getCommands(),
  'GET /api/health': () => system.health(),
  'GET /api/keep-awake': () => system.getKeepAwake(),
  'GET /api/templates': () => system.getTemplates(),
  'POST /api/config/mcp/rotate-token': () => system.rotateMcpLocalToken(),
  'POST /api/config/mcp/reveal-token': () => system.revealMcpLocalToken(),
  // Workbench, capabilities, runtime setup and activity. A flag or filter goes out only when set.
  'POST /api/workbench/sign {"kind":"serve","cwd":"/r","path":"a b.html"}': () =>
    system.createServeUrl('/r', 'a b.html'),
  'POST /api/workbench/sign {"kind":"serve","cwd":"/r"}': () => system.createServeUrl('/r'),
  'POST /api/workbench/sign {"kind":"proxy","port":5173}': () => system.createProxyUrl(5173),
  'POST /api/workbench/port-checks {"port":5173}': () => system.probeLoopbackPort(5173),
  'PUT /api/files/content {"cwd":"/r","path":"a.md","content":"x","expectedHash":"h1"}': () =>
    system.writeFile('/r', 'a.md', 'x', { expectedHash: 'h1' }),
  // A save that names its document sends both preconditions and `documentSave`, in this order.
  [`PUT /api/files/content ${JSON.stringify({ cwd: '/r', path: 'a.md', content: 'x', expectedContent: 'old', documentSave })}`]:
    () => system.writeFile('/r', 'a.md', 'x', { expectedContent: 'old', documentSave }),
  'PATCH /api/config {"a":{"b":1}}': () => system.updateConfig({ a: { b: 1 } }),
  'GET /api/models': () => system.getModels(),
  'GET /api/models?sessionId=s1&runtime=codex&account=a+1&cwd=%2Fr': () =>
    system.getModels({ sessionId: 's1', runtime: 'codex', account: 'a 1', cwd: '/r' }),
  'GET /api/capabilities': () => system.getCapabilities(),
  'GET /api/capabilities/catalog?detail=full&limit=200': () => system.getCapabilityCatalog(),
  'GET /api/capabilities/catalog?detail=full&limit=200&area=rooms': () =>
    system.getCapabilityCatalog({ area: 'rooms' }),
  'GET /api/runtimes/doe/inference': () => system.getDoeInference(),
  'GET /api/runtimes/opencode/provider': () => system.getOpenCodeDirectSetup(),
  'GET /api/runtimes/a%2Fb/credential': () => system.getRuntimeKeyStatus('a/b'),
  'GET /api/activity': () => system.listActivityEvents(),
  'GET /api/activity?limit=5&before=2026-01-02T00%3A00%3A00Z&categories=a%2Cb&actorType=agent&actorId=a+1&since=2026-01-01T00%3A00%3A00Z':
    () =>
      system.listActivityEvents({
        limit: 5,
        before: '2026-01-02T00:00:00Z',
        categories: 'a,b',
        actorType: 'agent',
        actorId: 'a 1',
        since: '2026-01-01T00:00:00Z',
      }),
  // Relay connections. A paged list asks for its first page at the full page size.
  'GET /api/relay/adapters?limit=200': () => relay.listRelayAdapters(),
  'GET /api/relay/adapters/catalog?limit=200': () => relay.getAdapterCatalog(),
  'GET /api/relay/bindings?limit=200': () => relay.getBindings(),
  'POST /api/relay/adapters {"type":"telegram","id":"t 1","config":{"token":"x"}}': () =>
    relay.addRelayAdapter('telegram', 't 1', { token: 'x' }),
  'PATCH /api/relay/adapters/t%2F1/config {"config":{"token":"x"}}': () =>
    relay.updateRelayAdapterConfig('t/1', { token: 'x' }),
  // Claude Code accounts. A folder with a space in it goes out as `+` now, not `%20`.
  'GET /api/runtimes/codex/accounts/usage': () => accounts.getAccountUsage('codex'),
  'GET /api/runtimes/claude-code/accounts/found': () => accounts.getFoundClaudeFolders(),
  'POST /api/runtimes/claude-code/accounts/found/dismiss {"path":"/Users/me/.claude2"}': () =>
    accounts.dismissFoundClaudeFolder('/Users/me/.claude2'),
  'GET /api/runtimes/claude-code/account-eligibility': () => accounts.getAccountEligibility(),
  'GET /api/runtimes/claude-code/account-eligibility?project=%2Fwork%2Frepo': () =>
    accounts.getAccountEligibility('/work/repo'),
  'PUT /api/runtimes/claude-code/project-accounts {"project":"/work/repo","allow":["a","b"]}': () =>
    accounts.setProjectAccounts('/work/repo', ['a', 'b']),
  'PUT /api/runtimes/claude-code/project-accounts {"project":"/work/repo","allow":null}': () =>
    accounts.setProjectAccounts('/work/repo', null),
  'POST /api/runtimes/claude-code/project-accounts/without-credits {"sessionId":"s1"}': () =>
    accounts.keepCreditsOutOfProject('s1'),
  'PUT /api/runtimes/claude-code/accounts/a%2F1/only-projects {"projects":["/p"]}': () =>
    accounts.setAccountOnlyProjects('a/1', ['/p']),
  'PUT /api/runtimes/claude-code/accounts/a%2F1/only-projects {"projects":null}': () =>
    accounts.setAccountOnlyProjects('a/1', null),
  'PUT /api/runtimes/claude-code/accounts/a%2F1/no-auto-move {"noAutoMove":true}': () =>
    accounts.setAccountNoAutoMove('a/1', true),
  'PUT /api/runtimes/claude-code/accounts/a%2F1/agents-may-pick {"agentsMayPick":false}': () =>
    accounts.setAccountAgentsMayPick('a/1', false),
  // Relay messages and endpoints. A subject or id with a slash in it is escaped now.
  'GET /api/relay/messages/m1': () => relay.getRelayMessage('m1'),
  'GET /api/relay/messages/m1/status': () => relay.getRelayDeliveryReceipt('m1'),
  'POST /api/relay/messages {"subject":"relay.agent.a","payload":{"x":1},"from":"relay.human.console","replyTo":"relay.human.r"}':
    () =>
      relay.sendRelayMessage({
        subject: 'relay.agent.a',
        payload: { x: 1 },
        from: 'relay.human.console',
        replyTo: 'relay.human.r',
      }),
  'GET /api/relay/endpoints': () => relay.listRelayEndpoints(),
  'DELETE /api/relay/endpoints/relay.agent.a': () => relay.unregisterRelayEndpoint('relay.agent.a'),
  'GET /api/relay/endpoints/relay.agent.a/inbox': () => relay.readRelayInbox('relay.agent.a'),
  'GET /api/relay/endpoints/relay.agent.a/inbox?status=failed&cursor=c&limit=5': () =>
    relay.readRelayInbox('relay.agent.a', { status: 'failed', cursor: 'c', limit: 5 }),
  // Web push. The list pages; the read-all loop asks for the largest page.
  'GET /api/push/subscriptions?limit=200': () => createPushMethods(base).listPushSubscriptions(),
  // Managed MCP servers. The path-only verbs send no body: the route reads none.
  'GET /api/agents/a%2F1/mcp-servers?limit=200': () => mcp.listAgentMcpServers('a/1'),
  [`POST /api/agents/a%2F1/mcp-servers {"name":"fs","connection":${JSON.stringify(stdio)}}`]: () =>
    mcp.addAgentMcpServer({ agentId: 'a/1', name: 'fs', connection: stdio }),
  'POST /api/agents/a/mcp-servers/s%2F1/import': () =>
    mcp.importAgentMcpServer({ agentId: 'a', name: 's/1' }),
  'PATCH /api/agents/a/mcp-servers/s%2F1 {"enabled":false}': () =>
    mcp.updateAgentMcpServer({ agentId: 'a', name: 's/1', enabled: false }),
  'DELETE /api/agents/a/mcp-servers/s%2F1': () => mcp.removeAgentMcpServer('a', 's/1'),
  'PUT /api/agents/a/mcp-servers/s%2F1/enabled': () => mcp.enableAgentMcpServer('a', 's/1'),
  'DELETE /api/agents/a/mcp-servers/s%2F1/enabled': () => mcp.disableAgentMcpServer('a', 's/1'),
  'POST /api/agents/a/mcp-servers/s%2F1/checks': () => mcp.testAgentMcpServer('a', 's/1'),
  'PUT /api/agents/a/mcp-servers/s%2F1/client {"clientId":"c"}': () =>
    mcp.setMcpClientCredentials('a', 's/1', { clientId: 'c', clientSecret: '' }),
  'PUT /api/agents/a/mcp-servers/s%2F1/client {"clientId":"c","clientSecret":"k"}': () =>
    mcp.setMcpClientCredentials('a', 's/1', { clientId: 'c', clientSecret: 'k' }),
  'POST /api/mcp-servers/s%2F1/tools': () =>
    createGlobalMcpMethods(base).checkGlobalMcpServerTools('s/1'),
  'GET /api/mcp-servers': () => createGlobalMcpMethods(base).listGlobalMcpServers(),
  'GET /api/mcp-servers/s%2F1/allows': () =>
    createGlobalMcpMethods(base).listGlobalMcpStandingAllows('s/1'),
  // Marketplace. A package name with a slash in it goes out escaped; a space in a query goes out as `+`.
  'GET /api/marketplace/packages/%40org%2Fname?marketplace=mk': () =>
    market.getMarketplacePackage('@org/name', 'mk'),
  'POST /api/marketplace/packages/%40org%2Fname/previews {"marketplace":"mk"}': () =>
    market.previewMarketplacePackage('@org/name', { marketplace: 'mk' }),
  'POST /api/marketplace/packages/n/previews {}': () => market.previewMarketplacePackage('n'),
  'POST /api/marketplace/packages/n/install {"force":true}': () =>
    market.installMarketplacePackage('n', { force: true }),
  'POST /api/marketplace/packages/n/uninstall {"purge":true,"projectPath":"/p"}': () =>
    market.uninstallMarketplacePackage('n', { purge: true, projectPath: '/p' }),
  'GET /api/marketplace/updates': () => market.checkMarketplaceUpdates(),
  'GET /api/marketplace/updates?projectPath=%2Fmy+repo%2B2': () =>
    market.checkMarketplaceUpdates('/my repo+2'),
  [`POST /api/marketplace/updates {"apply":true,"targets":[${JSON.stringify(target)}]}`]: () =>
    market.applyMarketplaceUpdates({ targets: [target] }),
  // Each target goes back as it was shown.
  [`POST /api/marketplace/updates {"apply":true,"targets":[${JSON.stringify(target)}],"projectPath":"/p"}`]:
    () => market.applyMarketplaceUpdates({ targets: [target], projectPath: '/p' }),
  'POST /api/marketplace/held-back/%40o%2Fn/review': () => market.reviewHeldBackPackage('@o/n'),
  'GET /api/marketplace/held-back?limit=200': () => market.listHeldBackPackages(),
  'GET /api/marketplace/dev-links?limit=200': () => market.listDevLinks(),
  'POST /api/marketplace/dev-links/previews {"path":"/w","scope":"global"}': () =>
    market.previewDevLink({ path: '/w', scope: 'global' }),
  'POST /api/marketplace/dev-links {"path":"/w","scope":"global","via":"app"}': () =>
    market.linkDevLink({ path: '/w', scope: 'global', via: 'app' }),
  'DELETE /api/marketplace/dev-links/flow?scope=project&projectPath=%2Fw': () =>
    market.unlinkDevLink('flow', { scope: 'project', projectPath: '/w' }),
  'GET /api/marketplace/installed?limit=200': () => market.listInstalledPackages(),
  'GET /api/marketplace/installed?projectPath=%2Fp&verify=true&limit=200': () =>
    market.listInstalledPackages('/p', { verify: true }),
  'GET /api/marketplace/installed/%40o%2Fn': () => market.listPackageInstallations('@o/n'),
  'POST /api/marketplace/packages/n/check-files {}': () => market.checkPackageFiles('n'),
  'POST /api/marketplace/packages/n/check-files {"projectPath":"/p"}': () =>
    market.checkPackageFiles('n', { projectPath: '/p' }),
  'POST /api/marketplace/packages/n/keep-files {"keepKey":"k"}': () =>
    market.keepPackageFiles('n', { keepKey: 'k' }),
  'GET /api/marketplace/sources?limit=200': () => market.listMarketplaceSources(),
  'GET /api/marketplace/update-notices?limit=200': () => market.listUpdateNotices(),
  'POST /api/marketplace/update-notices/skip {"installPath":"/p/flow","version":"1.4.2"}': () =>
    market.skipSecurityUpdate('/p/flow', '1.4.2'),
  'POST /api/marketplace/sources {"name":"s","source":"github.com/o/r"}': () =>
    market.addMarketplaceSource({ name: 's', source: 'github.com/o/r' }),
  'POST /api/marketplace/sources/refreshes {"name":"a/b"}': () =>
    market.refreshMarketplaceSource('a/b'),
  'DELETE /api/marketplace/sources?name=a+b%2Fc': () => market.removeMarketplaceSource('a b/c'),
  // Mesh. An id goes out escaped now (the hand-written calls sent it raw); a space in a query goes out as `+`.
  'GET /api/mesh/agents?limit=200': () => mesh.listMeshAgents(),
  'GET /api/mesh/agents?runtime=codex&capability=x+y&limit=200': () =>
    mesh.listMeshAgents({ runtime: 'codex', capability: 'x y' }),
  'GET /api/mesh/agents/ag1': () => mesh.getMeshAgent('ag1'),
  'POST /api/mesh/agents {"path":"/p"}': () => mesh.registerMeshAgent('/p'),
  'POST /api/mesh/agents {"path":"/p","overrides":{"name":"n"},"approver":"me","scanRoot":"/r"}':
    () => mesh.registerMeshAgent('/p', { name: 'n' }, 'me', '/r'),
  'PATCH /api/mesh/agents/ag1 {"name":"x"}': () => mesh.updateMeshAgent('ag1', { name: 'x' }),
  'DELETE /api/mesh/agents/a%2F1': () => mesh.unregisterMeshAgent('a/1'),
  'DELETE /api/mesh/agents/ag1/data': () => mesh.deleteAgentData('ag1'),
  'POST /api/mesh/denied {"path":"/p"}': () => mesh.denyMeshAgent('/p'),
  'POST /api/mesh/denied {"path":"/p","reason":"why","denier":"me"}': () =>
    mesh.denyMeshAgent('/p', 'why', 'me'),
  'GET /api/mesh/denied?limit=200': () => mesh.listDeniedMeshAgents(),
  'DELETE /api/mesh/denied?path=%2Fa+b': () => mesh.clearMeshDenial('/a b'),
  'GET /api/agents/pauses?limit=200': () => mesh.listAgentPauses(),
  'POST /api/agents/a%2F1/pause {"reason":"why"}': () => mesh.pauseAgent('a/1', 'why'),
  'POST /api/agents/a%2F1/pause {}': () => mesh.pauseAgent('a/1'),
  'POST /api/agents/a%2F1/resume {}': () => mesh.resumeAgent('a/1'),
  'GET /api/mesh/status': () => mesh.getMeshStatus(),
  'GET /api/mesh/topology': () => mesh.getMeshTopology(),
  'GET /api/mesh/topology?namespace=ns+1': () => mesh.getMeshTopology('ns 1'),
  'PUT /api/mesh/topology/access {"sourceNamespace":"a","targetNamespace":"b","action":"deny"}':
    () => mesh.updateMeshAccessRule({ sourceNamespace: 'a', targetNamespace: 'b', action: 'deny' }),
};

describe('calls on the generated client', () => {
  it.each([
    ...Object.entries(ownHeader).map(([sent, call]) => [sent, call, 'window-1'] as const),
    ...Object.entries(plain).map(([sent, call]) => [sent, call, null] as const),
  ])('%s', async (sent, call, clientId) => {
    const fetchMock = answer({});
    // `{}` may not parse as the method's answer; only the request matters here.
    await call().catch(() => undefined);
    const [url, init] = fetchMock.mock.calls[0]!;
    const headers = new Headers(init?.headers);
    const body = init?.body === undefined ? '' : ` ${String(init.body)}`;
    expect(`${init?.method ?? 'GET'} ${String(url)}${body}`).toBe(sent);
    expect(headers.get('X-Client-Id')).toBe(clientId);
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(init?.credentials).toBe('include');
  });
});

describe('a managed MCP change a person confirms', () => {
  type Opts = { approvalToken?: string };
  it.each([
    ['add', (o: Opts) => mcp.addAgentMcpServer({ agentId: 'a', name: 'f', connection: stdio }, o)],
    ['import', (o: Opts) => mcp.importAgentMcpServer({ agentId: 'a', name: 'f' }, o)],
    ['update', (o: Opts) => mcp.updateAgentMcpServer({ agentId: 'a', name: 'f' }, o)],
  ])('%s carries the approval token, and only on the retry', async (_verb, call) => {
    const fetchMock = answer([]);
    await call({});
    await call({ approvalToken: 't-1' });
    const [first, retry] = fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers));
    expect(first!.has('X-DorkOS-Approval')).toBe(false);
    expect(retry!.get('X-DorkOS-Approval')).toBe('t-1');
    expect(retry!.get('Content-Type')).toBe('application/json');
  });
});
