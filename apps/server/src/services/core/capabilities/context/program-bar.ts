/**
 * The `program` caller bar (`http.callerBar: 'program'`, DOR-5463): only a
 * program, by its own verified API key, may call the capability.
 *
 * It reads `context.caller`, the one server-set answer to who is calling
 * (`caller.ts` beside it, spec `send-to-an-agent` §6.2), and nothing else:
 * never the input, a header or a request fact. The caller builder names a
 * program only for one live per-user key with nothing beside it, so this bar
 * admits exactly that:
 *
 * - an agent's header or an agent's token (live, revoked or unknown) is the
 *   agent or nobody, never the program, whatever key rides with it;
 * - an approval-token retry has no caller;
 * - a browser session alone is the person;
 * - a session cookie beside a key, two keys, or a key that fails to verify
 *   never reach here: the session gate answers `401`, in every posture.
 *
 * It runs inside `registry.invoke`, before the input is parsed, whatever door
 * the call came through: the REST path or `POST /api/capabilities/{id}/invoke`.
 * In-session and in-process calls carry no caller, so they are refused too.
 *
 * Every refusal is the same fixed `PROGRAM_KEY_REQUIRED` (`403
 * program_key_required` over HTTP), and why it was refused is never sent or
 * logged: the code alone says it. On a pass the handler reads the program from
 * `context.caller`.
 *
 * @module services/core/capabilities/context/program-bar
 */
import { PROBLEM_CODES } from '@dorkos/shared/problem';
import { CapabilityToolError } from '../mcp-envelope.js';
import { callerContext } from './caller.js';

/** The refusal code every `program` refusal carries. */
export const PROGRAM_KEY_REQUIRED_CODE = 'PROGRAM_KEY_REQUIRED';

/**
 * Pass a call only when the server named a program as its caller.
 *
 * @param supplied - What the call's door handed `registry.invoke`.
 * @throws CapabilityToolError `PROGRAM_KEY_REQUIRED` for any caller that is not a program.
 */
export function assertProgramCaller(supplied: { readonly callerPass?: unknown }): void {
  if (callerContext(supplied).caller?.kind === 'program') return;
  throw new CapabilityToolError({
    code: PROGRAM_KEY_REQUIRED_CODE,
    error: PROBLEM_CODES.program_key_required.title,
  });
}
