/**
 * What a package command says and sends when a person has to say yes first.
 *
 * An agent, or a script's key, can meet two asks on one install or update:
 *
 * - `approval_required`: may this caller install packages at all? Its yes is a
 *   token the retry sends as the `X-DorkOS-Approval` header (`--permission`).
 * - `requires_confirmation`: is what the package runs all right? Its yes is a
 *   token the retry sends in the body (`--approval`).
 *
 * Each yes works once and covers one of the two, so they have a flag each, and
 * the printed retry line carries whichever the next run needs.
 *
 * @module lib/package-approval
 */

/** The answer while a person decides whether this caller may install packages. */
interface PermissionWaiting {
  status: 'approval_required';
  approvalId: string;
  approvalToken: string;
  message: string;
}

/** The answer while a person decides about what the package runs. */
interface PackageWaiting {
  status: 'requires_confirmation';
  confirmationToken: string;
  message: string;
}

/** Either answer that means nothing has changed and a person was asked. */
export type WaitingForPerson = PermissionWaiting | PackageWaiting;

/** The yeses a retry carries, as typed. */
export interface PackageApprovalTokens {
  /** `--permission`: the yes to this caller installing packages. */
  permissionToken?: string;
  /** `--approval`: the yes to what the package runs. */
  approvalToken?: string;
}

/**
 * Whether the server asked a person instead of doing the work.
 *
 * @param result - The parsed response body.
 * @returns True when nothing changed because a person has to say yes first.
 */
export function isWaitingForPerson(result: object): result is WaitingForPerson {
  const status = (result as { status?: unknown }).status;
  return status === 'approval_required' || status === 'requires_confirmation';
}

/**
 * The header that carries a permission yes.
 *
 * @param tokens - The yeses this run was given.
 * @returns The header, or `undefined` when there is none to send.
 */
export function permissionHeader({
  permissionToken,
}: PackageApprovalTokens): Record<string, string> | undefined {
  return permissionToken ? { 'X-DorkOS-Approval': permissionToken } : undefined;
}

/**
 * Say that nothing happened yet, where a person answers, and what to run once
 * they have. Printed to stderr, so the caller exits non-zero beside it.
 *
 * @param waiting - The server's answer.
 * @param unchanged - What did not happen, e.g. `Nothing was updated yet.`
 * @param command - The same command again, shell-quoted, without either token.
 * @param sent - The yeses this run was given. The package's is unused while the
 *   permission is still being asked about, so the retry keeps it.
 */
export function reportWaitingForPerson(
  waiting: WaitingForPerson,
  unchanged: string,
  command: string,
  sent: PackageApprovalTokens
): void {
  console.error(`${unchanged} It is waiting for a person's yes.`);
  console.error(waiting.message);
  console.error('To answer, open the DorkOS app and look under "Needs you".');
  const tokens =
    waiting.status === 'approval_required'
      ? [
          `--permission ${waiting.approvalToken}`,
          ...(sent.approvalToken ? [`--approval ${sent.approvalToken}`] : []),
        ]
      : [`--approval ${waiting.confirmationToken}`];
  console.error(`Retry with: ${[command, ...tokens].join(' ')}`);
}
