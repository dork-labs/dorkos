/**
 * The input a Codex approval card draws, with what a request adds to the plain command.
 *
 * @module services/runtimes/codex/app-server/approvals/card-input
 */

type Params = Record<string, unknown>;

/** A card input as an object; `{}` when it is not one. */
function inputObject(input: string): Params {
  try {
    const parsed: unknown = JSON.parse(input);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Params)
      : {};
  } catch {
    return {};
  }
}

/** The card input with the site a network request is for, so the card shows it as the request. */
export function withSite(input: string, site: string | undefined): string {
  return site === undefined ? input : JSON.stringify({ ...inputObject(input), site });
}

/**
 * The card input, with what widens the approval beyond one plain command
 * spelled out: a `kind` other than `command` (`writeStdin` types into a
 * terminal already running) and any `additionalPermissions`. The owner sees
 * them, and approvals from the web refuse them (`relay-approvable.ts`).
 * Left unchanged when neither is present.
 */
export function withApprovalScope(input: string, params: Params): string {
  const kind = params.kind;
  const extra = params.additionalPermissions;
  const widened =
    (kind !== undefined && kind !== null && kind !== 'command') ||
    (extra !== undefined && extra !== null);
  if (!widened) return input;
  return JSON.stringify({
    ...inputObject(input),
    ...(kind !== undefined && kind !== null ? { kind } : {}),
    ...(extra !== undefined && extra !== null ? { additionalPermissions: extra } : {}),
  });
}
