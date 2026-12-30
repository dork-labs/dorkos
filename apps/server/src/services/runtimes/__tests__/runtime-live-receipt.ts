import { z } from 'zod';
import {
  MATRIX_RUNTIMES,
  type MatrixEvidenceReference,
  type MatrixRuntime,
} from '@dorkos/test-utils/runtime-capability-matrix';

const LiveReceipt = z.object({
  runtime: z.enum(MATRIX_RUNTIMES),
  runtimeVersion: z.string().trim().min(1),
  revision: z.string().regex(/^[a-f0-9]{40}$/),
  source: z.enum(['live-conformance', 'eval', 'harness-smoke']),
  mode: z.literal('live'),
  cases: z.array(
    z.object({
      id: z.string().trim().min(1),
      capabilityId: z.string().trim().min(1).optional(),
      status: z.enum(['passed', 'failed', 'skipped']),
    })
  ),
});

/** JSON parse failures and invalid receipt shapes are both absent proof. */
function parseLiveReceipt(source: string): z.infer<typeof LiveReceipt> | undefined {
  try {
    return LiveReceipt.safeParse(JSON.parse(source)).data;
  } catch {
    return undefined;
  }
}

/** Verify one live claim against the exact row, runtime and version shown in the guide. */
export function liveCaseProblem(
  source: string,
  rowId: string,
  runtime: MatrixRuntime,
  ref: Extract<MatrixEvidenceReference, { tier: 'L' }>
): string | undefined {
  const report = parseLiveReceipt(source);
  const cases = report?.cases.filter(({ id }) => id === ref.caseId);
  const match = cases?.length === 1 ? cases[0] : undefined;
  if (report?.runtime !== runtime || match?.status !== 'passed') {
    return `${ref.file}: no unique passing live case ${ref.caseId} for ${runtime}`;
  }
  // A named harness case can declare its row. A row ID cannot be reassigned.
  if (
    (match.capabilityId ?? match.id) !== rowId ||
    (match.id.startsWith('RT-') && match.id !== rowId)
  ) {
    return `${ref.file}: live case ${ref.caseId} does not cover ${rowId}`;
  }
  if (report.runtimeVersion !== ref.runtimeVersion) {
    return `${ref.file}: expected ${runtime} ${ref.runtimeVersion}, found ${report.runtimeVersion}`;
  }
  return undefined;
}
