/** The after-tool channel carries identifiers only. No request can choose a file or account. */
import path from 'node:path';
import { z } from 'zod';
import { ACCOUNT_ID_PATTERN, isReservedAccountId } from '@dorkos/shared/account-usage';

const id = z
  .string()
  .refine(
    (value) => value.trim().length > 0 && Buffer.byteLength(value) <= 256 && !/\p{Cc}/u.test(value)
  );

const request = z.strictObject({
  v: z.literal(1),
  nativeSessionId: id,
  toolCallId: id,
  nativeTurnId: id.optional(),
});

const context = z.strictObject({
  v: z.literal(1),
  operation: z.literal('evaluate'),
  issueId: id,
  expectedSessionId: id,
  runtime: z.enum(['codex', 'opencode']),
  accountId: id,
  cwd: z.string().refine((value) => path.isAbsolute(value) && !/\p{Cc}/u.test(value)),
});

const hook = z.strictObject({
  hookSpecificOutput: z.strictObject({
    hookEventName: z.literal('PostToolUse'),
    additionalContext: z.string().refine((value) => value.trim().length > 0),
  }),
});

const silent = z.strictObject({
  v: z.literal(1),
  kind: z.literal('silent'),
  reason: z.enum(['healthy', 'unknown', 'unbound', 'closed', 'busy', 'timeout']),
});
const reply = z.union([
  silent,
  z.strictObject({
    v: z.literal(1),
    kind: z.literal('warning'),
    hookStdout: z.string().max(24 * 1024),
  }),
]);

/** IDs taken from the current native hook. */
export type NativeCall = z.infer<typeof request>;
/** The process owner supplies these fields from the exact active Flow run. */
export type WorkerContext = z.infer<typeof context>;
/** The only results a worker can receive. */
export type WarningReply = z.infer<typeof reply>;

/** Return a fixed outcome, without echoing a request or a child diagnostic. */
export function quiet(reason: z.infer<typeof silent>['reason']): WarningReply {
  return { v: 1, kind: 'silent', reason };
}

function decode(bytes: Buffer): unknown {
  return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes));
}

/** Check the protocol before looking up a running tool. */
export function parseCall(
  bytes: Buffer,
  runtime: WorkerContext['runtime']
): NativeCall | undefined {
  if (bytes.length > 8192) return;
  try {
    const parsed = request.safeParse(decode(bytes));
    if (!parsed.success || (runtime === 'codex' && !parsed.data.nativeTurnId)) return;
    return parsed.data;
  } catch {
    return;
  }
}

/** Validate the server-derived input too. No implicit account can consume an episode. */
export function encodeWorker(worker: WorkerContext): Buffer | undefined {
  const parsed = context.safeParse(worker);
  if (
    !parsed.success ||
    !ACCOUNT_ID_PATTERN.test(parsed.data.accountId) ||
    isReservedAccountId(parsed.data.accountId)
  )
    return;
  const bytes = Buffer.from(JSON.stringify(parsed.data));
  return bytes.length <= 8192 ? bytes : undefined;
}

/** Check the entire envelope and preserve the evaluator's rendered stdout verbatim. */
export function parseReply(bytes: Buffer): WarningReply {
  if (bytes.length > 32768) return quiet('unknown');
  try {
    const parsed = reply.safeParse(decode(bytes));
    if (parsed.success) {
      const value = parsed.data;
      if (value.kind === 'silent') return value;
      if (
        Buffer.byteLength(value.hookStdout) <= 24576 &&
        hook.safeParse(JSON.parse(value.hookStdout)).success
      )
        return value;
    }
  } catch {
    // The evaluator may have been interrupted while writing.
  }
  return quiet('unknown');
}
