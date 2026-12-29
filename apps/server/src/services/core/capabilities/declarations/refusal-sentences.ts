/**
 * The refusals a capability's HTTP route documents on its own (`httpErrors`),
 * and the declared sentence one of them may answer with, naming the item it
 * refuses (DOR-4978, "mount gap 3").
 *
 * Every other refusal answers a fixed sentence from the mount's table
 * (`routes/capability-refusals.ts`), never the handler's own words. A declared
 * sentence is still written here, in the declaration, not by the handler: it
 * may hold `{field}` placeholders, and the mount fills each one only from the
 * call's input as the capability's own `input` schema parsed it. Never from a
 * header, the raw body, the handler's error text or any other member of its
 * refusal. A filled value loses its control and format characters (line
 * breaks, bidi overrides, zero-width marks) and is cut to
 * {@link FILLED_VALUE_MAX_CHARS} characters, ending in `…` when cut. A
 * placeholder whose field holds no string or number, or that empties out,
 * leaves the refusal to the mount's table, as if nothing were declared.
 *
 * One route kept its own answers whole when it moved (`PATCH /api/config`, DOR-4978): sentences
 * the server builds from its own state (the settings a bar refused, the first field a settings
 * check failed on), never from the handler's error text. Its declaration names a reader for
 * each such refusal ({@link CapabilityHttpError.rebuilds}), which takes the refusal's `problem`
 * member through its own schema, so nothing else of the refusal is sent.
 *
 * @module services/core/capabilities/declarations/refusal-sentences
 */
import { z } from 'zod';
import { PROBLEM_CODES, type ProblemCode } from '@dorkos/shared/problem';
import type { CapabilityDefinition, CapabilityHttpErrorStatus } from '../capability-definition.js';

/**
 * The sentence one refusal answers with over HTTP, declared beside its status:
 * a problem code whose own status is that status, and a sentence that may name
 * fields of the validated input as `{field}`.
 */
interface CapabilityRefusalSentence {
  /** The problem code sent; its status on the shared list must be the declared status. */
  readonly code: ProblemCode;
  /** The sentence, with `{field}` for each input field it names: "No template is called '{id}'." */
  readonly detail: string;
}

/** One documented refusal: what it means, and the problem's schema when it carries more. */
export interface CapabilityHttpError {
  /** Which problem codes answer with this status, and when. */
  readonly description: string;
  /** The problem document's schema, when it has members beyond the standard ones. */
  readonly schema?: z.ZodType;
  /**
   * The sentences this status answers with, by the tool code the handler
   * throws in upper case (`TEMPLATE_NOT_FOUND`). The handler's own `error`
   * text stays on MCP; HTTP sends this sentence, filled from the validated input.
   */
  readonly says?: Readonly<Record<string, CapabilityRefusalSentence>>;
  /**
   * By tool code, the reader for a refusal the server built in full, as the route sent it before
   * it moved (`PATCH /api/config`): the code, the status (one this declaration documents) and
   * the sentence, with its extension members. It reads only what its own schema accepts;
   * `undefined` leaves the refusal to the mount's table.
   */
  readonly rebuilds?: Readonly<Record<string, (payload: unknown) => RebuiltRefusal | undefined>>;
}

/** A refusal a {@link CapabilityHttpError.rebuilds} reader read back, ready to send. */
export interface RebuiltRefusal {
  readonly status: CapabilityHttpErrorStatus;
  readonly code: ProblemCode;
  readonly detail: string;
  readonly extensions?: Readonly<Record<string, unknown>>;
  /** How long to wait before trying again; sent in the problem and as `Retry-After`. */
  readonly retryAfterMs?: number;
}

/**
 * The most characters one filled value keeps; a longer one is cut and ends in `…`.
 *
 * @internal Exported for testing.
 */
export const FILLED_VALUE_MAX_CHARS = 64;

/** A `{field}` placeholder: an input field's name. */
const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;

/** Control, format and line or paragraph separator characters, which a filled value never keeps. */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** How a tool code is spelled in `says`. */
const TOOL_CODE = /^[A-Z][A-Z0-9_]*$/;

/**
 * The input fields a sentence names, in order.
 *
 * @param detail - The declared sentence.
 */
function placeholdersOf(detail: string): string[] {
  return Array.from(detail.matchAll(PLACEHOLDER), (match) => match[1] as string);
}

/**
 * One input value as a sentence may show it: a string or finite number, without
 * control or format characters, cut to {@link FILLED_VALUE_MAX_CHARS}.
 *
 * @param value - The validated input's field.
 * @returns The text, or `undefined` when there is nothing safe to show.
 * @internal Exported for testing.
 */
export function filledValue(value: unknown): string | undefined {
  const raw = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  if (typeof raw !== 'string') return undefined;
  const chars = Array.from(raw.replace(UNPRINTABLE, ''));
  if (chars.length === 0) return undefined;
  return chars.length > FILLED_VALUE_MAX_CHARS
    ? `${chars.slice(0, FILLED_VALUE_MAX_CHARS - 1).join('')}…`
    : chars.join('');
}

/** A declared refusal, ready to send: its status, code and filled sentence. */
export interface DeclaredRefusal {
  readonly status: CapabilityHttpErrorStatus;
  readonly code: ProblemCode;
  readonly detail: string;
  /** A rebuilt refusal's extension members. */
  readonly extensions?: Readonly<Record<string, unknown>>;
  /** A rebuilt refusal's wait. */
  readonly retryAfterMs?: number;
}

/**
 * The declared refusal a capability's handler refusal answers with over HTTP.
 *
 * Only the refusal's `code` is read from the handler. Each placeholder is
 * filled from the call's input after the capability's own schema parses it
 * again here, so nothing the schema does not accept (an unknown body member,
 * a header) can reach the sentence.
 *
 * @param capability - The capability that refused.
 * @param payload - The `CapabilityToolError`'s payload; only its `code` is read.
 * @param input - The call's input, as handed to `registry.invoke`.
 * @returns The refusal, or `undefined` when none is declared for that code or a
 *   placeholder can't be filled.
 */
export function declaredRefusal(
  capability: Pick<CapabilityDefinition, 'httpErrors' | 'input'>,
  payload: unknown,
  input: unknown
): DeclaredRefusal | undefined {
  const raw =
    typeof payload === 'object' && payload !== null
      ? (payload as { code?: unknown }).code
      : undefined;
  if (typeof raw !== 'string' || !capability.httpErrors) return undefined;
  const code = raw.toUpperCase().replace(/-/g, '_');
  for (const error of Object.values(capability.httpErrors)) {
    const reader =
      error?.rebuilds && Object.hasOwn(error.rebuilds, code) ? error.rebuilds[code] : undefined;
    if (!reader) continue;
    const rebuilt = reader(payload);
    // Only a status this declaration documents; anything else is the mount's table.
    return rebuilt && Object.hasOwn(capability.httpErrors, rebuilt.status) ? rebuilt : undefined;
  }
  for (const [status, error] of Object.entries(capability.httpErrors)) {
    const sentence = error?.says && Object.hasOwn(error.says, code) ? error.says[code] : undefined;
    if (!sentence) continue;
    const detail = filledSentence(capability.input, sentence.detail, input);
    if (detail === undefined) return undefined;
    return { status: Number(status) as CapabilityHttpErrorStatus, code: sentence.code, detail };
  }
  return undefined;
}

/** The sentence with each placeholder filled from the parsed input; `undefined` when one can't be. */
function filledSentence(schema: z.ZodType, detail: string, input: unknown): string | undefined {
  const names = placeholdersOf(detail);
  if (names.length === 0) return detail;
  const parsed = schema.safeParse(input);
  if (!parsed.success || typeof parsed.data !== 'object' || parsed.data === null) return undefined;
  const fields = parsed.data as Record<string, unknown>;
  const values = new Map(
    names.map((name) => [name, Object.hasOwn(fields, name) ? filledValue(fields[name]) : undefined])
  );
  if ([...values.values()].some((value) => value === undefined)) return undefined;
  return detail.replace(PLACEHOLDER, (_match, name: string) => values.get(name) as string);
}

/**
 * The OpenAPI description of one documented status: its own words, then each
 * declared sentence with its tool code and problem code, placeholders as written.
 *
 * @param error - The documented refusal.
 */
export function describeHttpError(error: CapabilityHttpError): string {
  const says = Object.entries(error.says ?? {});
  if (says.length === 0) return error.description;
  const lines = says.map(
    ([tool, sentence]) => `- \`${sentence.code}\` (\`${tool}\`): “${sentence.detail}”`
  );
  const named = says.some(([, sentence]) => placeholdersOf(sentence.detail).length > 0)
    ? ` (each \`{field}\` is that request field, cut to ${FILLED_VALUE_MAX_CHARS} characters)`
    : '';
  return `${error.description}\n\nSays${named}:\n\n${lines.join('\n')}`;
}

/**
 * Refuse a declared sentence the mount could not send as written: a tool code
 * not in upper case, one declared under two statuses, a problem code whose
 * status is not the one it sits under, or a placeholder that names no field of
 * the capability's input object.
 *
 * @param capability - The capability being composed.
 * @throws Naming the sentence and what is wrong with it.
 */
export function assertRefusalSentences(
  capability: Pick<CapabilityDefinition, 'id' | 'httpErrors' | 'input'>
): void {
  const seen = new Set<string>();
  let schema: z.core.$ZodType = capability.input;
  while (schema instanceof z.ZodPipe) schema = schema.out;
  const shape = schema instanceof z.ZodObject ? schema.shape : {};
  for (const [status, error] of Object.entries(capability.httpErrors ?? {})) {
    for (const tool of Object.keys(error?.rebuilds ?? {})) {
      const where = `Capability registry: "${capability.id}" httpErrors.${status}.rebuilds.${tool}`;
      if (!TOOL_CODE.test(tool)) throw new Error(`${where}: a tool code is spelled in upper case.`);
      if (seen.has(tool)) throw new Error(`${where}: declared twice.`);
      seen.add(tool);
    }
    for (const [tool, sentence] of Object.entries(error?.says ?? {})) {
      const where = `Capability registry: "${capability.id}" httpErrors.${status}.says.${tool}`;
      if (!TOOL_CODE.test(tool)) throw new Error(`${where}: a tool code is spelled in upper case.`);
      if (seen.has(tool)) throw new Error(`${where}: declared under two statuses.`);
      seen.add(tool);
      if (PROBLEM_CODES[sentence.code]?.status !== Number(status)) {
        throw new Error(`${where}: \`${sentence.code}\` is not a ${status} code.`);
      }
      const unknown = placeholdersOf(sentence.detail).filter((name) => !Object.hasOwn(shape, name));
      if (unknown.length > 0) {
        throw new Error(`${where}: {${unknown.join('}, {')}} names no field of the input.`);
      }
    }
  }
}
