import {
  expect,
  type APIRequestContext,
  type APIResponse,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';
import { test } from '../../fixtures/base';
import { describeViolation, runAxe } from '../../axe.js';
import { ConnectionsPage } from '../../pages/ConnectionsPage.js';

const PROVIDER = 'composio';
const PROJECT_KEY = 'dorkos-offline-composio-project-key';
const WEBHOOK_SECRET = 'whsec_dorkos_offline_browser_fixture';
const PUBLIC_ORIGIN = 'https://offline-events.example';

interface EventBrowserHarness {
  apiUrl: string;
  gotoConnections: (page: Page) => Promise<void>;
}

interface ConnectionSummary {
  connectionId: string;
  label: string;
  lifecycle: string;
}

interface EventSubscription {
  id: string;
  state: string;
}

interface SeededAgent {
  agentDir: string;
  agentId: string;
}

interface OwnerAgentRequest {
  requestId: string;
  status: string;
  agent: { id: string; displayName: string };
}

/** Register real-route notification browser cases inside the credential-sequential suite. */
export function registerEventNotificationTests(harness: EventBrowserHarness): void {
  test.describe('Connections — account notifications', () => {
    test.beforeEach(async ({ request }) => {
      await cleanupComposio(request, harness.apiUrl);
      await setFixtureMode(request, harness.apiUrl, 'ready');
    });

    test.afterEach(async ({ request }) => {
      await cleanupComposio(request, harness.apiUrl);
    });

    test('uses exact consent, recovers pending setup, and reconciles a lost revoke response', async ({
      page,
      request,
    }, testInfo) => {
      test.setTimeout(90_000);
      const connectionId = await connectComposioGmail(request, harness.apiUrl, 'events work');
      await seedAgent(request, harness.apiUrl);
      await setFixtureMode(request, harness.apiUrl, 'unavailable');
      await harness.gotoConnections(page);

      const accountTrigger = new ConnectionsPage(page)
        .yourApp('Gmail', 'events work')
        .getByRole('button')
        .first();
      const detail = await openAccount(page, 'events work');
      await detail.getByLabel('Public DorkOS address').fill(PUBLIC_ORIGIN);
      await detail.getByLabel('Signing secret').fill(WEBHOOK_SECRET);
      await detail.getByRole('button', { name: 'Save setup' }).click();
      await expect(detail.getByText('Webhook endpoint', { exact: true })).toBeVisible();
      await expect(detail.getByLabel('Signing secret')).toHaveValue('');

      await choose(page, detail, 'Account activity', 'New message');
      await choose(page, detail, 'Agent', 'E2E Test Agent');
      const createRequest = page.waitForRequest(
        (candidate) =>
          candidate.method() === 'POST' &&
          candidate
            .url()
            .endsWith(`/api/connectors/connections/${connectionId}/events/subscriptions`)
      );
      const createResponse = page.waitForResponse(
        (candidate) =>
          candidate.request().method() === 'POST' &&
          candidate
            .url()
            .endsWith(`/api/connectors/connections/${connectionId}/events/subscriptions`)
      );
      await detail.getByRole('button', { name: 'Set up notification' }).click();
      const [submitted, pendingResponse] = await Promise.all([createRequest, createResponse]);
      expect(pendingResponse.status()).toBe(202);
      expect(submitted.postDataJSON()).toMatchObject({
        agentId: expect.any(String),
        destination: { kind: 'agent', id: expect.any(String) },
        filter: {},
        manageExistingTrigger: false,
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      });
      expect(submitted.postDataJSON().destination.id).toBe(submitted.postDataJSON().agentId);
      const pendingRow = detail
        .getByTestId('connection-notification-list')
        .getByRole('listitem')
        .filter({ hasText: 'New message' });
      await expect(pendingRow).toHaveAttribute('data-state', 'pending');
      await expect(
        pendingRow.getByText('Setting up. DorkOS keeps trying on its own.', { exact: true })
      ).toBeVisible();

      await setFixtureMode(request, harness.apiUrl, 'ready');
      await expect(pendingRow).toHaveAttribute('data-state', 'active', { timeout: 45_000 });
      const ownerProjection = await request.get(
        `${harness.apiUrl}/api/connectors/connections/${connectionId}/events/subscriptions`
      );
      expect(ownerProjection.ok()).toBe(true);
      const projected = (await ownerProjection.json()) as {
        subscriptions: Array<Record<string, unknown>>;
      };
      expect(projected.subscriptions).toContainEqual(
        expect.objectContaining({
          connectionId,
          agentId: submitted.postDataJSON().agentId,
          destination: submitted.postDataJSON().destination,
          state: 'active',
        })
      );

      await choose(page, detail, 'Account activity', 'Message with unknown timing');
      await expect(detail.getByText('Delivery timing unknown', { exact: true })).toBeVisible();
      await choose(page, detail, 'Agent', 'E2E Test Agent');
      await detail.getByRole('button', { name: 'Set up notification' }).click();
      const unknownRow = detail
        .getByTestId('connection-notification-list')
        .getByRole('listitem')
        .filter({ hasText: 'Message with unknown timing' });
      await expect(unknownRow).toHaveAttribute('data-state', 'active');

      let unsupportedPosts = 0;
      page.on('request', (candidate) => {
        if (
          candidate.method() === 'POST' &&
          candidate
            .url()
            .endsWith(`/api/connectors/connections/${connectionId}/events/subscriptions`)
        ) {
          unsupportedPosts += 1;
        }
      });
      await choose(page, detail, 'Account activity', 'Message with unsupported filter');
      await expect(
        detail.getByText('This notification’s filters can’t be shown yet.')
      ).toBeVisible();
      await expect(detail.getByRole('button', { name: 'Set up notification' })).toBeDisabled();
      expect(unsupportedPosts).toBe(0);

      let revokeReachedServer = false;
      await page.route(
        `**/api/connectors/connections/${connectionId}/events/subscriptions/*`,
        async (route) => {
          if (route.request().method() !== 'DELETE') return route.continue();
          const response = await route.fetch();
          revokeReachedServer = response.status() === 204;
          await response.body();
          await route.abort('failed');
        }
      );
      await pendingRow.getByRole('button', { name: 'Remove New message' }).click();
      await expect(
        detail
          .getByRole('alert')
          .filter({ hasText: 'Couldn’t confirm the removal. Check the list.' })
      ).toBeVisible();
      expect(revokeReachedServer).toBe(true);
      // The removal landed even though its answer was lost, so the row is gone.
      await expect(pendingRow).toHaveCount(0);

      await attachNotificationProof(page, detail, testInfo, 'account-notifications');
      await page.keyboard.press('Escape');
      await expect(detail).toBeHidden();
      await expect(accountTrigger).toBeFocused();
    });

    test('keeps write-only setup and delayed decisions scoped to the selected account', async ({
      page,
      request,
    }) => {
      const accountA = await connectComposioGmail(request, harness.apiUrl, 'events A');
      const accountB = await connectComposioGmail(request, harness.apiUrl, 'events B');
      await seedAgent(request, harness.apiUrl);
      await configureSource(request, harness.apiUrl, accountA);
      await configureSource(request, harness.apiUrl, accountB);
      await harness.gotoConnections(page);

      let detail = await openAccount(page, 'events A');
      await detail.getByLabel('Signing secret').fill(`${WEBHOOK_SECRET}_unsaved`);
      await choose(page, detail, 'Account activity', 'New message');
      await choose(page, detail, 'Agent', 'E2E Test Agent');

      let releaseResponse!: () => void;
      const release = new Promise<void>((resolve) => {
        releaseResponse = resolve;
      });
      let serverProcessed!: () => void;
      const processed = new Promise<void>((resolve) => {
        serverProcessed = resolve;
      });
      let accountARequestId = '';
      await page.route(
        `**/api/connectors/connections/${accountA}/events/subscriptions`,
        async (route) => {
          const body = route.request().postDataJSON() as { requestId: string };
          accountARequestId = body.requestId;
          const response = await route.fetch();
          expect(response.status()).toBe(201);
          serverProcessed();
          await release;
          await route.fulfill({ response });
        }
      );
      await detail.getByRole('button', { name: 'Set up notification' }).click();
      await processed;
      await page.keyboard.press('Escape');
      detail = await openAccount(page, 'events B');
      await expect(detail.getByLabel('Signing secret')).toHaveValue('');
      await expect(detail.getByRole('combobox', { name: 'Account activity' })).toContainText(
        'Choose activity'
      );
      releaseResponse();
      await expect(detail.getByText(/New message is on/i)).toHaveCount(0);
      await expect(
        detail.getByTestId('connection-notification-list').getByText('New message', { exact: true })
      ).toHaveCount(0);

      await choose(page, detail, 'Account activity', 'New message');
      await choose(page, detail, 'Agent', 'E2E Test Agent');
      const accountBRequest = page.waitForRequest(
        (candidate) =>
          candidate.method() === 'POST' &&
          candidate.url().endsWith(`/api/connectors/connections/${accountB}/events/subscriptions`)
      );
      await detail.getByRole('button', { name: 'Set up notification' }).click();
      const submittedB = await accountBRequest;
      expect((submittedB.postDataJSON() as { requestId: string }).requestId).not.toBe(
        accountARequestId
      );
      await expect(
        detail
          .getByTestId('connection-notification-list')
          .getByRole('listitem')
          .filter({ hasText: 'New message' })
      ).toHaveAttribute('data-state', 'active');
    });

    test('CN-04/CN-06: holds a real agent MCP request for one exact owner grant or denial', async ({
      page,
      request,
    }, testInfo) => {
      test.setTimeout(90_000);
      const connectionId = await connectComposioGmail(request, harness.apiUrl, 'agent work');
      const expectedAccountOrdinal = await latestFixtureAccountOrdinal(request, harness.apiUrl);
      await reconcileConnection(request, harness.apiUrl, connectionId);
      await configureSource(request, harness.apiUrl, connectionId);
      const agent = await seedAgent(request, harness.apiUrl);

      const grantedCall = startAgentRequest(request, harness.apiUrl, agent, {
        sessionId: crypto.randomUUID(),
        reason: 'Read new messages and continue when one arrives.',
      });
      const grantRequest = await waitForPendingAgentRequest(request, harness.apiUrl, agent.agentId);
      await harness.gotoConnections(page);
      const grantRequestTrigger = page.getByTestId(`needs-you-request-${grantRequest.requestId}`);
      await grantRequestTrigger.click();

      // The page answers with the chat's own card (DOR-2503): the level the
      // agent asked for, then the updates it asked to hear about.
      const dialog = page.getByTestId('agent-request-dialog');
      await expect(dialog).toBeVisible();
      await allowOnAccount(dialog, 'agent work');
      const notificationChoices = dialog.getByTestId('agent-request-event-scopes');
      await choose(page, notificationChoices, 'Account activity', 'New message');
      await expect(dialog.getByRole('button', { name: 'Send updates' })).toBeEnabled();
      await attachAgentRequestProof(page, dialog, testInfo);
      await dialog.getByRole('button', { name: 'Send updates' }).click();

      const grantedWire = await grantedCall;
      expect(grantedWire.ok(), await grantedWire.text()).toBe(true);
      const granted = readMcpResult(await grantedWire.json());
      expect(granted).toMatchObject({
        requestId: grantRequest.requestId,
        status: 'granted',
        connectionId,
        grantedOperationRevisionIds: [expect.any(String)],
        grantedEvents: ['GMAIL_NEW_MESSAGE'],
      });
      const operationRevisionId = (granted.grantedOperationRevisionIds as string[])[0]!;
      const execution = await executeAgentRead(
        request,
        harness.apiUrl,
        agent,
        connectionId,
        operationRevisionId
      );
      expect(execution.isError).not.toBe(true);
      expect(readMcpResult(execution)).toMatchObject({
        attemptCount: 1,
        result: {
          status: 'success',
          data: { messages: [{ subject: `Offline Gmail account ${expectedAccountOrdinal}` }] },
        },
      });
      await expect(dialog.getByTestId('agent-request-receipt')).toContainText('Allowed');
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      // The decided request left the "Needs you" strip, so focus lands on the page heading.
      await expect(page.getByRole('heading', { name: 'Connections', level: 1 })).toBeFocused();

      const beforeDenial = await listSubscriptions(request, harness.apiUrl, connectionId);
      const deniedAgent = await seedDeniedAgent(request, harness.apiUrl);
      const deniedCall = startAgentRequest(request, harness.apiUrl, deniedAgent, {
        sessionId: crypto.randomUUID(),
        reason: 'Read more messages for an unrelated follow-up.',
      });
      const denyRequest = await waitForPendingAgentRequest(
        request,
        harness.apiUrl,
        deniedAgent.agentId,
        grantRequest.requestId
      );
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByTestId(`needs-you-request-${denyRequest.requestId}`).click();
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Not now' }).click();

      const deniedWire = await deniedCall;
      expect(deniedWire.ok(), await deniedWire.text()).toBe(true);
      expect(readMcpResult(await deniedWire.json())).toMatchObject({
        requestId: denyRequest.requestId,
        status: 'denied',
      });
      expect(await listSubscriptions(request, harness.apiUrl, connectionId)).toEqual(beforeDenial);
      const refusedExecution = await executeAgentRead(
        request,
        harness.apiUrl,
        deniedAgent,
        connectionId,
        operationRevisionId
      );
      expect(refusedExecution).toMatchObject({ isError: true });
      expect(readMcpResult(refusedExecution)).toMatchObject({ code: 'CONNECTOR_GRANT_REQUIRED' });
    });
    // Delivery settings survive credential rotation. Keep this after the
    // existing first-time setup case in this credential-sequential suite.
    test('preserves validated Gmail defaults and owner edits through both consent forms', async ({
      page,
      request,
    }, testInfo) => {
      test.setTimeout(90_000);
      const connectionId = await connectComposioGmail(request, harness.apiUrl, 'defaults proof');
      const agent = await seedAgent(request, harness.apiUrl);
      await configureSource(request, harness.apiUrl, connectionId);
      await reconcileConnection(request, harness.apiUrl, connectionId);
      await harness.gotoConnections(page);
      const detail = await openAccount(page, 'defaults proof');
      await choose(page, detail, 'Account activity', 'New Gmail message');
      await expect(detail.getByRole('spinbutton', { name: 'Interval' })).toHaveValue('1.5');
      await expect(detail.getByRole('textbox', { name: 'Labels' })).toHaveValue('INBOX');
      await expect(detail.getByRole('textbox', { name: 'Query' })).toHaveValue('');
      await expect(detail.getByRole('textbox', { name: 'User' })).toHaveValue('me');
      await expect(detail.getByRole('textbox', { name: 'Query' })).toHaveAccessibleDescription(
        /Examples \(not selected\)/
      );
      await expect(detail).toContainText('Check timing unknown');
      await detail.getByRole('textbox', { name: 'User' }).fill('owner@example.test');
      await choose(page, detail, 'Agent', 'E2E Test Agent');
      await expect(detail.getByRole('textbox', { name: 'User' })).toHaveValue('owner@example.test');
      await attachGmailFilterProof(page, detail, testInfo, 'app-panel');
      const submit = page.waitForRequest(
        (candidate) =>
          candidate.method() === 'POST' &&
          candidate
            .url()
            .endsWith(`/api/connectors/connections/${connectionId}/events/subscriptions`)
      );
      await detail.getByRole('button', { name: 'Set up notification' }).click();
      expect((await submit).postDataJSON()).toMatchObject({
        agentId: agent.agentId,
        filter: { interval: 1.5, labelIds: 'INBOX', query: '', userId: 'owner@example.test' },
      });
      const row = detail
        .getByTestId('connection-notification-list')
        .getByRole('listitem')
        .filter({ hasText: 'New Gmail message' });
      await expect(row).toHaveAttribute('data-state', 'active');
      const ownerReadback = await request.get(
        `${harness.apiUrl}/api/connectors/connections/${connectionId}/events/subscriptions`
      );
      expect(ownerReadback.ok()).toBe(true);
      expect((await ownerReadback.json()).subscriptions).toContainEqual(
        expect.objectContaining({
          state: 'active',
          filter: { interval: 1.5, labelIds: 'INBOX', query: '', userId: 'owner@example.test' },
        })
      );
      await page.keyboard.press('Escape');
      await expect(detail).toBeHidden();

      const held = startAgentRequest(request, harness.apiUrl, agent, {
        sessionId: crypto.randomUUID(),
        reason: 'Review the exact Gmail notification defaults.',
        eventType: 'GMAIL_NEW_GMAIL_MESSAGE',
      });
      const pending = await waitForPendingAgentRequest(request, harness.apiUrl, agent.agentId);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByTestId(`needs-you-request-${pending.requestId}`).click();
      const dialog = page.getByTestId('agent-request-dialog');
      await allowOnAccount(dialog, 'defaults proof');
      const scopes = dialog.getByTestId('agent-request-event-scopes');
      await choose(page, scopes, 'Account activity', 'New Gmail message');
      await expect(scopes.getByRole('textbox', { name: 'Query' })).toHaveValue('');
      await expect(scopes.getByRole('spinbutton', { name: 'Interval' })).toHaveValue('1.5');
      await scopes.getByRole('textbox', { name: 'Labels' }).fill('owner-label');
      await attachGmailFilterProof(page, dialog, testInfo, 'agent-request-dialog');
      const decision = page.waitForRequest(
        (candidate) =>
          candidate.method() === 'POST' &&
          candidate.url().includes(`/agent-requests/${pending.requestId}/`)
      );
      await dialog.getByRole('button', { name: 'Send updates' }).click();
      expect((await decision).postDataJSON()).toMatchObject({
        decision: 'current_access',
        eventScopes: [
          {
            connectionId,
            filter: { interval: 1.5, labelIds: 'owner-label', query: '', userId: 'me' },
          },
        ],
      });
      const response = await held;
      expect(response.ok(), await response.text()).toBe(true);
      expect(readMcpResult(await response.json())).toMatchObject({
        status: 'granted',
        grantedEvents: ['GMAIL_NEW_GMAIL_MESSAGE'],
      });
    });
  });
}

async function executeAgentRead(
  request: APIRequestContext,
  apiUrl: string,
  agent: SeededAgent,
  connectionId: string,
  operationRevisionId: string
): Promise<Record<string, unknown>> {
  const response = await request.post(`${apiUrl}/api/test/connectors/execute-read`, {
    data: {
      sessionId: crypto.randomUUID(),
      agentPath: agent.agentDir,
      target: { connectionId, operationRevisionId, arguments: {} },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as Record<string, unknown>;
}

async function choose(
  page: Page,
  scope: ReturnType<Page['getByTestId']>,
  label: string,
  option: string
) {
  await scope.getByRole('combobox', { name: label }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

/**
 * Open one Gmail account's side panel at its new-event notifications, which
 * sit under More (design record `connections-one-list` §5).
 *
 * @param account - The account's name, as its row shows it.
 */
async function openAccount(page: Page, account: string) {
  const connections = new ConnectionsPage(page);
  const panel = await connections.openPanel('Gmail', account);
  await expect(panel.getByText(account, { exact: true })).toBeVisible();
  const more = await connections.openMore();
  await more.getByRole('button', { name: 'When a new email arrives…' }).click();
  await expect(panel.getByRole('heading', { name: 'Tell an agent' })).toBeVisible();
  return panel;
}

async function seedAgent(request: APIRequestContext, apiUrl: string): Promise<SeededAgent> {
  const result = await request.post(`${apiUrl}/api/test/seed-agent`);
  expect(result.ok(), await result.text()).toBe(true);
  return (await result.json()) as SeededAgent;
}

async function seedDeniedAgent(request: APIRequestContext, apiUrl: string): Promise<SeededAgent> {
  const result = await request.post(`${apiUrl}/api/test/seed-agent`, {
    data: { slot: 'denied-access' },
  });
  expect(result.ok(), await result.text()).toBe(true);
  return (await result.json()) as SeededAgent;
}

function startAgentRequest(
  request: APIRequestContext,
  apiUrl: string,
  agent: SeededAgent,
  input: { sessionId: string; reason: string; eventType?: string }
): Promise<APIResponse> {
  return request.post(`${apiUrl}/api/test/connectors/request`, {
    timeout: 60_000,
    data: {
      sessionId: input.sessionId,
      agentPath: agent.agentDir,
      request: {
        version: 1,
        serviceSlug: 'gmail',
        reason: input.reason,
        access: 'read',
        requestedEvents: [input.eventType ?? 'GMAIL_NEW_MESSAGE'],
      },
    },
  });
}

async function waitForPendingAgentRequest(
  request: APIRequestContext,
  apiUrl: string,
  agentId: string,
  excludedRequestId?: string
): Promise<OwnerAgentRequest> {
  let found: OwnerAgentRequest | undefined;
  await expect
    .poll(
      async () => {
        const response = await request.get(`${apiUrl}/api/connectors/agent-requests?state=pending`);
        expect(response.ok(), await response.text()).toBe(true);
        const body = (await response.json()) as { requests: OwnerAgentRequest[] };
        found = body.requests.find(
          (candidate) => candidate.agent.id === agentId && candidate.requestId !== excludedRequestId
        );
        return found?.status;
      },
      { timeout: 10_000 }
    )
    .toBe('awaiting_owner');
  return found!;
}

function readMcpResult(wire: unknown): Record<string, unknown> {
  const content = (wire as { content?: Array<{ type?: string; text?: string }> }).content;
  const text = content?.find((item) => item.type === 'text')?.text;
  expect(text).toBeTruthy();
  return JSON.parse(text!) as Record<string, unknown>;
}

async function listSubscriptions(
  request: APIRequestContext,
  apiUrl: string,
  connectionId: string
): Promise<EventSubscription[]> {
  const response = await request.get(
    `${apiUrl}/api/connectors/connections/${connectionId}/events/subscriptions`
  );
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { subscriptions: EventSubscription[] }).subscriptions;
}

/**
 * The route id of the person's own Composio key, found by its type rather than
 * its display name, which is person-facing copy and may change.
 */
async function ownKeyInstanceId(request: APIRequestContext, apiUrl: string): Promise<string> {
  const response = await request.get(`${apiUrl}/api/connectors/providers`);
  expect(response.ok(), await response.text()).toBe(true);
  const body = (await response.json()) as {
    appConnections: { ways: Array<{ type: string; providerInstanceId?: string }> };
  };
  const id = body.appConnections.ways.find((way) => way.type === PROVIDER)?.providerInstanceId;
  expect(id).toBeTruthy();
  return id!;
}

async function connectComposioGmail(
  request: APIRequestContext,
  apiUrl: string,
  label: string
): Promise<string> {
  const credential = await request.put(
    `${apiUrl}/api/connectors/providers/${PROVIDER}/credential`,
    {
      data: { secret: PROJECT_KEY },
    }
  );
  expect(credential.ok(), await credential.text()).toBe(true);
  const catalog = await request.get(`${apiUrl}/api/connectors/catalog?q=gmail&limit=20`);
  expect(catalog.ok(), await catalog.text()).toBe(true);
  const body = (await catalog.json()) as {
    services: Array<{
      serviceSlug: string;
      intents: Array<{
        kind: string;
        routes?: Array<{ providerInstanceId: string; displayName: string }>;
      }>;
    }>;
  };
  const providerInstanceId = await ownKeyInstanceId(request, apiUrl);
  const route = body.services
    .find((service) => service.serviceSlug === 'gmail')
    ?.intents.find((intent) => intent.kind === 'account')
    ?.routes?.find((candidate) => candidate.providerInstanceId === providerInstanceId);
  expect(route).toBeTruthy();
  const started = await request.post(`${apiUrl}/api/connectors/connections`, {
    data: {
      providerInstanceId: route!.providerInstanceId,
      toolkit: 'gmail',
      label,
      idempotencyKey: crypto.randomUUID(),
    },
  });
  expect(started.status(), await started.text()).toBe(201);
  const flow = (await started.json()) as { flowId: string; authorizeUrl?: string };
  expect(flow.authorizeUrl).toBeTruthy();
  const consent = await request.post(flow.authorizeUrl!);
  expect(consent.ok(), await consent.text()).toBe(true);
  const completed = await request.get(
    `${apiUrl}/api/connectors/authentication-flows/${flow.flowId}`
  );
  expect(completed.ok(), await completed.text()).toBe(true);
  const result = (await completed.json()) as { state: string; connectionId?: string };
  expect(result.state).toBe('connected');
  expect(result.connectionId).toBeTruthy();
  // On Trusted a new app starts shared with every agent (spec
  // `trusted-by-default-flip` §5.6). These tests start from an app nobody can
  // use yet, so stop that sharing first, the way a person would.
  const unshare = await request.delete(
    `${apiUrl}/api/connectors/connections/${result.connectionId}/every-agent`
  );
  expect(unshare.ok(), await unshare.text()).toBe(true);
  return result.connectionId!;
}

async function configureSource(
  request: APIRequestContext,
  apiUrl: string,
  connectionId: string
): Promise<void> {
  const response = await request.put(
    `${apiUrl}/api/connectors/connections/${connectionId}/events/source`,
    { data: { publicOrigin: PUBLIC_ORIGIN, webhookSecret: WEBHOOK_SECRET } }
  );
  expect(response.ok(), await response.text()).toBe(true);
}

async function reconcileConnection(
  request: APIRequestContext,
  apiUrl: string,
  connectionId: string
): Promise<void> {
  const previewResponse = await request.post(`${apiUrl}/api/connectors/reconciliation/previews`, {
    data: { connectionId },
  });
  expect(previewResponse.ok(), await previewResponse.text()).toBe(true);
  const preview = (await previewResponse.json()) as { previewId: string };
  const applied = await request.post(`${apiUrl}/api/connectors/reconciliation/revisions`, {
    data: { previewId: preview.previewId, grants: [] },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
}

async function setFixtureMode(
  request: APIRequestContext,
  apiUrl: string,
  mode: 'ready' | 'unavailable'
): Promise<void> {
  const response = await request.post(`${apiUrl}/api/test/composio/events-state`, {
    data: { mode },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

async function latestFixtureAccountOrdinal(
  request: APIRequestContext,
  apiUrl: string
): Promise<number> {
  const response = await request.get(`${apiUrl}/api/test/composio/status`);
  expect(response.ok(), await response.text()).toBe(true);
  const { accountOrdinals } = (await response.json()) as { accountOrdinals: number[] };
  expect(accountOrdinals).toHaveLength(1);
  return accountOrdinals[0]!;
}

async function cleanupComposio(request: APIRequestContext, apiUrl: string): Promise<void> {
  const providers = await request.get(`${apiUrl}/api/connectors/providers`);
  const ownKeyId = providers.ok()
    ? (
        (await providers.json()) as {
          appConnections: { ways: Array<{ type: string; providerInstanceId?: string }> };
        }
      ).appConnections.ways.find((way) => way.type === PROVIDER)?.providerInstanceId
    : undefined;
  const list = await request.get(`${apiUrl}/api/connectors/connections?limit=200`);
  if (ownKeyId && list.ok()) {
    const { connections } = (await list.json()) as { connections: ConnectionSummary[] };
    for (const connection of connections) {
      const detail = await request.get(
        `${apiUrl}/api/connectors/connections/${connection.connectionId}`
      );
      if (!detail.ok()) continue;
      const projection = (await detail.json()) as { provider: { providerInstanceId: string } };
      if (projection.provider.providerInstanceId !== ownKeyId) continue;
      const subscriptions = await request.get(
        `${apiUrl}/api/connectors/connections/${connection.connectionId}/events/subscriptions`
      );
      if (subscriptions.ok()) {
        const body = (await subscriptions.json()) as { subscriptions: EventSubscription[] };
        for (const subscription of body.subscriptions) {
          if (subscription.state !== 'active' && subscription.state !== 'pending') continue;
          const removed = await request.delete(
            `${apiUrl}/api/connectors/connections/${connection.connectionId}/events/subscriptions/${subscription.id}`
          );
          expect(removed.ok(), await removed.text()).toBe(true);
        }
      }
      if (connection.lifecycle !== 'disconnected') {
        const removed = await request.delete(
          `${apiUrl}/api/connectors/connections/${connection.connectionId}`
        );
        expect(removed.ok(), await removed.text()).toBe(true);
      }
    }
  }
  const credential = await request.delete(
    `${apiUrl}/api/connectors/providers/${PROVIDER}/credential`
  );
  expect(credential.ok(), await credential.text()).toBe(true);
}

async function attachGmailFilterProof(
  page: Page,
  surface: Locator,
  testInfo: TestInfo,
  testId: 'app-panel' | 'agent-request-dialog'
): Promise<void> {
  const interval = surface.getByRole('spinbutton', { name: 'Interval' });
  const labels = surface.getByRole('textbox', { name: 'Labels' });
  const query = surface.getByRole('textbox', { name: 'Query' });
  const user = surface.getByRole('textbox', { name: 'User' });
  await interval.focus();
  for (const next of [labels, query, user]) {
    await page.keyboard.press('Tab');
    await expect(next).toBeFocused();
  }
  for (const viewport of [
    { name: 'desktop', width: 1280, height: 900 },
    { name: 'phone', width: 390, height: 844 },
  ] as const) {
    await page.setViewportSize(viewport);
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await interval.evaluate((element) =>
        element.parentElement!.scrollIntoView({ block: 'start', behavior: 'instant' })
      );
      await settleFiniteAnimations(surface);
      await expectSurfaceWithinViewport(page, surface);
      for (const field of [interval, labels, query, user])
        await expect(field).toBeInViewport({ ratio: 1 });
      const accessibility = await runAxe(page, `[data-testid="${testId}"]`);
      expect(accessibility.violations.map(describeViolation)).toEqual([]);
      const name = `gmail-defaults-${testId}-${viewport.name}-${colorScheme}`;
      await testInfo.attach(`${name}-axe.json`, {
        body: Buffer.from(JSON.stringify(accessibility, null, 2)),
        contentType: 'application/json',
      });
      await testInfo.attach(`${name}-aria.txt`, {
        body: Buffer.from(await surface.ariaSnapshot()),
        contentType: 'text/plain',
      });
      await testInfo.attach(`${name}.png`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

async function attachNotificationProof(
  page: Page,
  detail: ReturnType<Page['getByTestId']>,
  testInfo: TestInfo,
  name: string
): Promise<void> {
  for (const viewport of [
    { name: 'desktop', width: 1280, height: 900 },
    { name: 'phone', width: 390, height: 844 },
  ] as const) {
    await page.setViewportSize(viewport);
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await settleFiniteAnimations(detail);
      await expectSurfaceWithinViewport(page, detail);
      const accessibility = await runAxe(page, '[data-testid="app-panel"]');
      expect(
        accessibility.violations.map(describeViolation),
        `the ${viewport.name} ${colorScheme} notification sheet should have no automated accessibility violations`
      ).toEqual([]);
      await testInfo.attach(`${name}-${viewport.name}-${colorScheme}-axe.json`, {
        body: Buffer.from(JSON.stringify(accessibility, null, 2)),
        contentType: 'application/json',
      });
      await testInfo.attach(`${name}-${viewport.name}-${colorScheme}-aria.txt`, {
        body: Buffer.from(await detail.ariaSnapshot()),
        contentType: 'text/plain',
      });
      await testInfo.attach(`${name}-${viewport.name}-${colorScheme}.png`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

/**
 * Allow the agent on one named account from the request card: pick the account
 * when there is more than one Gmail account to choose from, then Allow at the
 * level the agent asked for.
 */
async function allowOnAccount(dialog: Locator, label: string): Promise<void> {
  const which = dialog.getByRole('heading', { name: 'Which Gmail account?' });
  const allow = dialog.getByRole('button', { name: 'Allow' });
  await expect(which.or(allow)).toBeVisible();
  if (await which.isVisible()) {
    await dialog.getByRole('radio', { name: new RegExp(label) }).check();
    await dialog.getByRole('button', { name: 'Continue' }).click();
  }
  await expect(dialog.getByTestId('connection-access-card')).toContainText(label);
  await allow.click();
}

async function attachAgentRequestProof(
  page: Page,
  dialog: Locator,
  testInfo: TestInfo
): Promise<void> {
  await testInfo.attach('agent-request-event-scope.png', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const body = dialog.locator('[data-slot="responsive-dialog-body"]');
  await body.evaluate((element) => {
    element.scrollTop = 0;
  });
  await testInfo.attach('agent-request-event-scope-aria.txt', {
    body: Buffer.from(await dialog.ariaSnapshot()),
    contentType: 'text/plain',
  });
  for (const viewport of [
    { name: 'desktop', width: 1280, height: 900 },
    { name: 'phone', width: 390, height: 844 },
  ] as const) {
    await page.setViewportSize(viewport);
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await body.evaluate((element) => {
        element.scrollTop = 0;
      });
      await settleFiniteAnimations(dialog);
      await expectSurfaceWithinViewport(page, dialog);
      const accessibility = await runAxe(page, '[data-testid="agent-request-dialog"]');
      expect(
        accessibility.violations.map(describeViolation),
        `the ${viewport.name} ${colorScheme} agent access review should have no automated accessibility violations`
      ).toEqual([]);
      await testInfo.attach(`agent-request-${viewport.name}-${colorScheme}-axe.json`, {
        body: Buffer.from(JSON.stringify(accessibility, null, 2)),
        contentType: 'application/json',
      });
      await testInfo.attach(`agent-request-${viewport.name}-${colorScheme}-aria.txt`, {
        body: Buffer.from(await dialog.ariaSnapshot()),
        contentType: 'text/plain',
      });
      await testInfo.attach(`agent-request-${viewport.name}-${colorScheme}.png`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
  await focusWithKeyboard(page, dialog.getByRole('button', { name: 'Send updates' }));
}

async function expectSurfaceWithinViewport(page: Page, surface: Locator): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
      )
    )
    .toBe(true);
  const bounds = await surface.boundingBox();
  const viewport = page.viewportSize();
  expect(bounds).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(-1);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport!.width + 1);
}

async function focusWithKeyboard(page: Page, target: Locator): Promise<void> {
  for (let step = 0; step < 50; step += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

async function settleFiniteAnimations(locator: Locator): Promise<void> {
  await locator.evaluate(async (element) => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    const finite = element
      .getAnimations({ subtree: true })
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.allSettled(finite.map((animation) => animation.finished));
  });
}
