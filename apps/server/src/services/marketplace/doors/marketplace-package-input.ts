/**
 * The input of a write on one package whose body must be sent (DOR-4978): installing one and
 * removing one.
 *
 * Their hand routes refused a request with no body, so a bare `POST` never installed or removed
 * anything. The mount reads no body as `{}`, which would. So the whole body is one input field
 * (`http.bodyField`, {@link PACKAGE_BODY_FIELD}), and {@link packageCall} puts it back beside the
 * package's name: the handler and its approval see one flat object.
 *
 * By id the same fields may sit beside `name`. A call that names a package and nothing else is
 * refused there too; `options: {}` says "with no options". A field sent beside `options` still
 * counts, so a `projectPath` there can never be dropped and the call run for the whole computer.
 *
 * @module services/marketplace/doors/marketplace-package-input
 */
import { z } from 'zod';

/** The field the mount puts the whole body in. */
export const PACKAGE_BODY_FIELD = 'options';

/** Whether a value is a JSON object. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The package's name beside the body's fields, which can never replace it. What was no object
 * (nothing, a list, a string) is handed on as it is, so it is refused as the hand route refused it.
 *
 * @param raw - The call's input, as the door built it.
 */
function nameBesideBody(raw: unknown): unknown {
  if (!isObject(raw)) return raw;
  const { name, [PACKAGE_BODY_FIELD]: options, ...flat } = raw;
  const body =
    PACKAGE_BODY_FIELD in raw ? options : Object.keys(flat).length > 0 ? flat : undefined;
  return isObject(body) ? { ...flat, ...body, name } : body;
}

/**
 * The input of a write on one package. What fails is named as the caller sent it, never as a
 * field inside `options`.
 *
 * @param fields - The body's fields.
 */
export function packageWriteInput<Shape extends z.ZodRawShape>(fields: Shape) {
  const sent = z.object({ name: z.string(), ...fields });
  return z.preprocess(
    (raw, ctx) => {
      const flat = nameBesideBody(raw);
      const checked = sent.safeParse(flat);
      if (!checked.success || !isObject(flat)) {
        for (const issue of checked.error?.issues ?? []) ctx.addIssue({ ...issue });
        return z.NEVER;
      }
      const { name, ...options } = flat;
      return { name, [PACKAGE_BODY_FIELD]: options };
    },
    z.object({ name: z.string(), [PACKAGE_BODY_FIELD]: z.object(fields) })
  );
}

/**
 * One call as its handler and its approval read it: the package's name beside the options.
 *
 * @param input - The checked input of a write on one package.
 */
export function packageCall<Options extends object>(input: {
  name: string;
  options: Options;
}): Options & { name: string } {
  return { ...input.options, name: input.name };
}
