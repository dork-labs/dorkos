/**
 * The approvals as the app serves them, for a route test: the list waiting on a person, which the
 * capability mount answers (`approvals.list_pending`, DOR-4978), then the hand routes that answer
 * one.
 *
 * @module routes/__tests__/approval-groups
 */
import { hashApprovalInput, type ApprovalService } from '../../services/core/approvals/index.js';
import { pendingApprovalsDomain } from '../../services/core/approvals/doors/approval-pending-capability.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import type { MountedGroup } from '../../http/__tests__/hono-group-listener.js';
import { projectsOfFolders } from '../../services/projects/project-registry.js';
import { createApprovalsRoutes, type ApprovalsRouterOptions } from '../approvals.js';

/**
 * Both groups, over one approval service.
 *
 * @param approvals - The service.
 * @param options - What the hand routes take.
 */
export function approvalGroups(
  approvals: ApprovalService,
  options: ApprovalsRouterOptions = {}
): MountedGroup[] {
  return [
    capabilityGroup(pendingApprovalsDomain, {
      pendingApprovalDeps: { approvals, resolveProjects: projectsOfFolders },
    }),
    { path: '/api/approvals', routes: createApprovalsRoutes(approvals, options) },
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
