/**
 * Env declarations: what each environment variable an app reads is for, and
 * the machine-readable list of names an image ships (DOR-5718).
 *
 * Every env schema stays plain zod (ADR 0042). Beside it, a docs map gives each
 * variable a one-line description and says whether its value is a secret. The
 * map is typed against the schema's shape, so a variable added to the schema
 * without a description, or a description left behind for a removed one, fails
 * the typecheck.
 *
 * {@link buildEnvNamesManifest} turns a schema and its docs map into the
 * `env-names.json` an image carries, so an operator (or a deploy check) can
 * compare the variables they set with the ones the image reads. It holds names,
 * descriptions and two flags. It never holds a default, an example or a value.
 *
 * @module env-declaration
 */
import type { z } from 'zod';

/** What one environment variable is for. */
export interface EnvVarDoc {
  /** One line, plain words: what setting it changes. Never a value or an example secret. */
  readonly description: string;
  /** True when the value must never be printed, logged or put in a document. */
  readonly secret: boolean;
}

/** A docs map for one env schema: exactly one {@link EnvVarDoc} per declared name. */
export type EnvDocs<Shape extends Record<string, z.ZodType>> = {
  readonly [Name in keyof Shape]: EnvVarDoc;
};

/** One declared name in an `env-names.json`. */
export interface EnvNameEntry {
  readonly name: string;
  readonly secret: boolean;
  /** True when the app refuses to start with the variable unset. */
  readonly required: boolean;
  readonly description: string;
}

/** A family of names that share a prefix, such as `KEY_<id>`: every name that starts with it. */
export interface EnvNamePrefix {
  readonly prefix: string;
  readonly secret: boolean;
  readonly description: string;
}

/**
 * The `env-names.json` an image ships. Adding a field keeps `schemaVersion` 1;
 * removing or renaming one, or moving the file, raises it.
 */
export interface EnvNamesManifest {
  readonly schemaVersion: 1;
  readonly app: string;
  readonly names: readonly EnvNameEntry[];
  readonly prefixes: readonly EnvNamePrefix[];
}

/** The longest description a docs map may hold. */
export const ENV_DESCRIPTION_MAX_LENGTH = 200;

/**
 * Whether the app refuses to start when `name` is unset: the field's own schema
 * rejects `undefined`. A rule across several fields (one setting needed only
 * when another is on) does not count, so such a name reads as not required.
 */
function isRequired(field: z.ZodType): boolean {
  try {
    return !field.safeParse(undefined).success;
  } catch {
    // A preprocess step that throws on a missing value refuses the boot too.
    return true;
  }
}

/** One env schema's shape and its docs map, paired by {@link envSource}. */
export interface EnvSource {
  readonly shape: Readonly<Record<string, z.ZodType>>;
  readonly docs: Readonly<Record<string, EnvVarDoc>>;
  /** True for a list of names passed on to child processes: a name an earlier source declares is skipped. */
  readonly fillsGaps: boolean;
}

/**
 * Pair a shape with its docs map, checking at compile time that the map covers
 * the shape exactly.
 *
 * @param options.fillsGaps - Skip names an earlier source already declares, rather than
 *   refusing them. For lists of names passed on to child processes, which overlap the schemas.
 */
export function envSource<Shape extends Record<string, z.ZodType>>(
  shape: Shape,
  docs: EnvDocs<Shape>,
  options: { readonly fillsGaps?: boolean } = {}
): EnvSource {
  return { shape, docs, fillsGaps: options.fillsGaps ?? false };
}

/**
 * Build the `env-names.json` for one app from every env schema it reads. Names
 * are sorted, so the file only changes when a name does.
 *
 * @param app - Which app the list is for, as a deploy check names it (`server`, `space`).
 * @param sources - Each schema the app reads, paired with its docs map by {@link envSource}.
 * @param prefixes - Name families the app reads by building the name at run time.
 * @throws When two sources declare one name or prefix, or a description is empty, longer
 *   than {@link ENV_DESCRIPTION_MAX_LENGTH}, or more than one line.
 */
export function buildEnvNamesManifest(
  app: string,
  sources: readonly EnvSource[],
  prefixes: readonly EnvNamePrefix[] = []
): EnvNamesManifest {
  const entries = new Map<string, EnvNameEntry>();
  for (const { shape, docs, fillsGaps } of sources) {
    for (const [name, field] of Object.entries(shape)) {
      if (entries.has(name)) {
        if (fillsGaps) continue;
        throw new Error(`${name}: declared by two env schemas`);
      }
      const doc = docs[name];
      if (!doc) throw new Error(`${name}: has no description`);
      entries.set(name, {
        name,
        secret: doc.secret,
        required: isRequired(field),
        description: checkedDescription(name, doc.description),
      });
    }
  }
  const families = new Map<string, EnvNamePrefix>();
  for (const family of prefixes) {
    if (families.has(family.prefix)) throw new Error(`${family.prefix}: declared twice`);
    families.set(family.prefix, {
      prefix: family.prefix,
      secret: family.secret,
      description: checkedDescription(family.prefix, family.description),
    });
  }
  const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    schemaVersion: 1,
    app,
    names: [...entries.values()].sort((a, b) => byKey(a.name, b.name)),
    prefixes: [...families.values()].sort((a, b) => byKey(a.prefix, b.prefix)),
  };
}

/**
 * Add another program's names to a list, for an image that runs both (the DorkOS
 * image runs the CLI and the server it starts). A name `base` already holds keeps
 * its entry, except that `secret` holds if either list marks it.
 */
export function mergeEnvNames(base: EnvNamesManifest, extra: EnvNamesManifest): EnvNamesManifest {
  const names = new Map(base.names.map((entry) => [entry.name, entry]));
  for (const entry of extra.names) {
    const held = names.get(entry.name);
    names.set(entry.name, held ? { ...held, secret: held.secret || entry.secret } : entry);
  }
  const prefixes = new Map(base.prefixes.map((family) => [family.prefix, family]));
  for (const family of extra.prefixes)
    if (!prefixes.has(family.prefix)) prefixes.set(family.prefix, family);
  const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    ...base,
    names: [...names.values()].sort((a, b) => byKey(a.name, b.name)),
    prefixes: [...prefixes.values()].sort((a, b) => byKey(a.prefix, b.prefix)),
  };
}

/** The parts of a `turbo.json` that name environment variables. */
interface TurboEnvLists {
  readonly globalEnv?: readonly string[];
  readonly globalPassThroughEnv?: readonly string[];
  readonly tasks?: Readonly<
    Record<
      string,
      { readonly env?: readonly string[]; readonly passThroughEnv?: readonly string[] }
    >
  >;
}

/** Every entry the env lists of a `turbo.json` hold, `!NAME` exclusions included. */
function turboEnvEntries(turbo: TurboEnvLists): string[] {
  return [
    ...(turbo.globalEnv ?? []),
    ...(turbo.globalPassThroughEnv ?? []),
    ...Object.values(turbo.tasks ?? {}).flatMap((task) => [
      ...(task.env ?? []),
      ...(task.passThroughEnv ?? []),
    ]),
  ];
}

/**
 * Every pattern a `turbo.json` lists for env (DOR-5717): the global lists and each
 * task's `env` and `passThroughEnv`. A `!NAME` entry excludes a name rather than
 * listing one, so it is left out here.
 */
export function turboEnvPatterns(turbo: TurboEnvLists): string[] {
  return [...new Set(turboEnvEntries(turbo).filter((pattern) => !pattern.startsWith('!')))];
}

/**
 * The names `turbo.json` lets through to no task, in strict env mode: neither
 * listed nor matched by a `PREFIX_*` pattern, and not excused. A task run under
 * turbo never sees such a name, so a setting in a shell or `.env` silently does
 * nothing in `pnpm dev`, tests or builds.
 *
 * @param names - Every name an app's env schema declares.
 * @param turbo - The parsed `turbo.json`.
 * @param exempt - Names that need not pass through turbo, each with its reason.
 */
export function turboEnvGaps(
  names: readonly string[],
  turbo: TurboEnvLists,
  exempt: Readonly<Record<string, string>>
): string[] {
  const patterns = turboEnvPatterns(turbo);
  // A name a `!NAME` entry excludes counts only when some list names it exactly: a
  // wildcard alone does not let it through.
  const excluded = new Set(
    turboEnvEntries(turbo)
      .filter((entry) => entry.startsWith('!'))
      .map((entry) => entry.slice(1))
  );
  const listed = (name: string) =>
    patterns.includes(name) ||
    (!excluded.has(name) &&
      patterns.some((pattern) => pattern.endsWith('*') && name.startsWith(pattern.slice(0, -1))));
  return names.filter((name) => !listed(name) && !Object.hasOwn(exempt, name)).sort();
}

/** What {@link renderEnvReference} needs beside the list. */
export interface EnvReferenceOptions {
  /** The app, as a heading names it ("the DorkOS server"). */
  readonly title: string;
  /** Where the names are declared, for the reader who wants the source. */
  readonly source: string;
  /** The command that regenerates the file. */
  readonly regenerate: string;
  /**
   * True only where a test proves the list covers every name the app reads, so the
   * page may say that a name not on it does nothing.
   */
  readonly complete?: boolean;
}

/**
 * The generated `ENV.md` for one app (DOR-5715): every name with what it does,
 * and whether it is required or a secret. A list rather than a table, so the
 * formatter leaves the file exactly as it is generated. Never a default or a value.
 */
export function renderEnvReference(
  manifest: EnvNamesManifest,
  options: EnvReferenceOptions
): string {
  const flags = (required: boolean, secret: boolean) =>
    [required ? 'Required' : '', secret ? 'Secret' : ''].filter(Boolean).join(', ');
  const line = (name: string, description: string, tags: string) =>
    `- \`${name}\`: ${description}${tags ? ` _${tags}._` : ''}`;
  const lines = [
    `<!-- Generated from ${options.source}. Do not edit by hand: ${options.regenerate} -->`,
    '',
    `# Environment variables: ${options.title}`,
    '',
    options.complete
      ? `Every environment variable read by ${options.title}. A name that is not here does nothing. Required means it will not start without it; Secret means its value must never be shown or logged.`
      : `The environment variables ${options.title} declares. Required means it will not start without it; Secret means its value must never be shown or logged.`,
    '',
    ...manifest.names.map((entry) =>
      line(entry.name, entry.description, flags(entry.required, entry.secret))
    ),
  ];
  if (manifest.prefixes.length > 0) {
    lines.push('', '## Name families', '');
    lines.push(
      ...manifest.prefixes.map((family) =>
        line(`${family.prefix}*`, family.description, flags(false, family.secret))
      )
    );
  }
  return `${lines.join('\n')}\n`;
}

/** A description, trimmed, or a throw naming `name` when it is not one short line. */
function checkedDescription(name: string, description: string): string {
  const trimmed = description.trim();
  if (trimmed === '' || trimmed.length > ENV_DESCRIPTION_MAX_LENGTH) {
    throw new Error(`${name}: a description must be 1 to ${ENV_DESCRIPTION_MAX_LENGTH} characters`);
  }
  if (/[\r\n]/u.test(trimmed)) throw new Error(`${name}: a description must be one line`);
  return trimmed;
}
