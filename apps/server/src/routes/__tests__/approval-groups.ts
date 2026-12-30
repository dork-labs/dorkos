/**
 * The approvals as the app serves them, for a route test: the list waiting on a person and a
 * person's answers, all on the capability mount (DOR-4978, DOR-5542).
 *
 * @module routes/__tests__/approval-groups
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { Hono } from 'hono';
import { noopLogger } from '@dorkos/shared/logger';

import type { ApiEnv } from '../../http/api-chain.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import type { MountedGroup } from '../../http/__tests__/hono-group-listener.js';
import type { HonoApiDeps } from '../../http/hono-api.js';
import { approvalsDomain } from '../../services/core/approvals/approval-withdraw-capability.js';
import { setApprovalAnswerWork } from '../../services/core/approvals/doors/approval-answer-capabilities.js';
import { pendingApprovalsDomain } from '../../services/core/approvals/doors/approval-pending-capability.js';
import { hashApprovalInput, type ApprovalService } from '../../services/core/approvals/index.js';
import {
  composeRegistry,
  type CapabilityDeps,
  type CapabilityRegistry,
} from '../../services/core/capabilities/index.js';
import { configManager } from '../../services/core/config-manager.js';
import { projectsOfFolders } from '../../services/projects/project-registry.js';
import { approvalAnswerWork, type ApprovalAnswerOptions } from '../approval-answers.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';

/** What the answers take, and the test's own login setting. */
export interface ApprovalGroupOptions extends ApprovalAnswerOptions {
  /**
   * Whether login is on past the session gate, for a test whose `before` names the caller itself.
   * A test that signs in for real turns the setting on instead (`frontDoorStepUpHarness`).
   */
  isLoginEnabled?: () => boolean;
}

/** Set while a request is past the session gate with login on. */
const loginAsked = new AsyncLocalStorage<true>();
const wrapped = new WeakSet<object>();

/** Answer the login setting per request, and every other setting as the test has it. */
function readLoginPerRequest(): void {
  const config = configManager as unknown as { get: (key: string) => unknown };
  if (wrapped.has(config.get)) return;
  const read = config.get.bind(config);
  const get = (key: string): unknown =>
    key === 'auth' && loginAsked.getStore() ? { enabled: true } : read(key);
  wrapped.add(get);
  config.get = get;
}

/** Turns login on for whatever is mounted after it. */
function loginGroup(isLoginEnabled: () => boolean): MountedGroup {
  readLoginPerRequest();
  const routes = new Hono<ApiEnv>();
  routes.use('*', (_c, next) => (isLoginEnabled() ? loginAsked.run(true, next) : next()));
  return { path: '/', routes };
}

/** The approvals domain alone, over one service. No test here takes a request back, so no `db`. */
const approvalsRegistry = (approvals: ApprovalService): CapabilityRegistry =>
  composeRegistry([approvalsDomain], approvalsDeps(approvals));
const approvalsDeps = (approvals: ApprovalService): CapabilityDeps => ({
  logger: noopLogger,
  approvalWithdrawDeps: {
    db: undefined as never,
    declinedHooks: (page) => approvals.declinedHooks(page),
  },
});

/**
 * A person's answers, over one approval service. Mount it before anything else that must see the
 * same login setting (`/api/step-up`).
 *
 * @param approvals - The service.
 * @param options - What the answers take, and whether login is on.
 */
export function approvalAnswerGroups(
  approvals: ApprovalService,
  { isLoginEnabled, ...options }: ApprovalGroupOptions = {}
): MountedGroup[] {
  setApprovalAnswerWork(approvalAnswerWork(approvals, options));
  return [
    ...(isLoginEnabled ? [loginGroup(isLoginEnabled)] : []),
    capabilityGroup(approvalsDomain, approvalsDeps(approvals)),
  ];
}

/** The answers' `/invoke` door, beside {@link approvalAnswerGroups}. */
export function approvalInvokeGroup(approvals: ApprovalService): MountedGroup {
  return {
    path: '/api/capabilities',
    routes: createCapabilitiesInvokeRoutes(approvalsRegistry(approvals)),
  };
}

/** The answers on the whole server (`composedListener`), over one approval service. */
export function approvalServerDeps(approvals: ApprovalService): HonoApiDeps {
  setApprovalAnswerWork(approvalAnswerWork(approvals));
  return { approvals: { service: approvals }, capabilities: approvalsRegistry(approvals) };
}

/**
 * The waiting list and the answers, over one approval service.
 *
 * @param approvals - The service.
 * @param options - What the answers take, and whether login is on.
 */
export function approvalGroups(
  approvals: ApprovalService,
  options: ApprovalGroupOptions = {}
): MountedGroup[] {
  return [
    ...approvalAnswerGroups(approvals, options),
    capabilityGroup(pendingApprovalsDomain, {
      pendingApprovalDeps: { approvals, resolveProjects: projectsOfFolders },
    }),
  ];
}

/**
 * What binds a card to a made-up call: its input's hash, and the input as the whole request.
 *
 * @param input - The call's arguments.
 */
export const boundTo = (input: Record<string, unknown>) => ({
  inputHash: hashApprovalInput(input),
  wholeRequest: { arguments: input },
});
