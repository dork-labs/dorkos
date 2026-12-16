/**
 * Which files name a dorkos.ai telemetry ingest path (DOR-4406).
 *
 * The outbound census knows every file that reaches the network. This adds
 * where a file sends: any file whose code names a path under `/api/telemetry/`
 * that takes data in (events, heartbeat, install, and any added later) must be
 * a listed telemetry reporter in `census.json` (its `telemetryIngest` field).
 * A new sender to the ingest then fails CI until someone lists it, and the
 * listing is where a reviewer checks that its send re-checks consent.
 *
 * What counts as naming a path: a string or template text in code (never a
 * comment) holding it, or a use of an exported name another file built from
 * one: a constant (`HEARTBEAT_ENDPOINT`, `TELEMETRY_EVENTS_ENDPOINT`, ...) or a
 * function whose body reaches one (the shared crash-report sender
 * `sendExceptionEvent`, which falls back to the events endpoint). This follows
 * one step, not chains of calls.
 *
 * @module scripts/outbound-census/telemetry-ingest
 */
import path from 'node:path';
import ts from 'typescript';

/** Paths under `/api/telemetry/` that only read (counts, update times), so they are not ingests. */
export const TELEMETRY_READ_PATHS: ReadonlySet<string> = new Set([
  '/api/telemetry/install-counts',
  '/api/telemetry/updated-at',
]);

/** A path under `/api/telemetry/`; a template that ends right after the slash names any of them. */
const TELEMETRY_PATH = /\/api\/telemetry\/([a-z0-9-]*)/g;

/** What one file says about the telemetry ingest. */
export interface IngestScan {
  /** Ingest paths the file's own code names. */
  paths: string[];
  /**
   * Exported names that lead to an ingest path, with the paths: a constant
   * built from one, or a function whose body names one (directly, or through a
   * constant declared in the same file), such as a send function that falls
   * back to the ingest endpoint.
   */
  exportedNames: Map<string, string[]>;
  /** Each name the file imports: the name it has where it is defined, and the module it is from. */
  imports: Array<{ name: string; from: string }>;
}

function ingestPathsIn(text: string): string[] {
  return [...text.matchAll(TELEMETRY_PATH)]
    .map((match) => (match[1] ? match[0] : '/api/telemetry/*'))
    .filter((found) => !TELEMETRY_READ_PATHS.has(found));
}

function isExported(node: ts.Statement): boolean {
  return (
    (ts.canHaveModifiers(node) &&
      ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) ??
    false
  );
}

/** The ingest paths a piece of code names in its strings, and the identifiers it uses. */
function readCode(node: ts.Node): { paths: Set<string>; identifiers: Set<string> } {
  const paths = new Set<string>();
  const identifiers = new Set<string>();
  const visit = (child: ts.Node): void => {
    if (ts.isStringLiteralLike(child) || ts.isTemplateLiteralToken(child))
      for (const found of ingestPathsIn(child.text)) paths.add(found);
    if (ts.isIdentifier(child)) identifiers.add(child.text);
    ts.forEachChild(child, visit);
  };
  visit(node);
  return { paths, identifiers };
}

/** The top-level declarations a statement makes: each name with the code that defines it. */
function declarationsOf(statement: ts.Statement): Array<{ name: string; code: ts.Node }> {
  if (ts.isFunctionDeclaration(statement) && statement.name && statement.body)
    return [{ name: statement.name.text, code: statement.body }];
  if (ts.isVariableStatement(statement))
    return statement.declarationList.declarations.flatMap((decl) =>
      ts.isIdentifier(decl.name) && decl.initializer
        ? [{ name: decl.name.text, code: decl.initializer }]
        : []
    );
  return [];
}

/**
 * Read one file: the ingest paths its code names, the exported names that lead
 * to one, and the names it imports.
 *
 * @param file - Repo-relative path; used for the parser's file kind.
 * @param source - The file's text.
 */
export function scanTelemetryIngest(file: string, source: string): IngestScan {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const whole = readCode(sf);
  // First the file's own constants that name a path, exported or not.
  const local = new Map<string, string[]>();
  for (const statement of sf.statements)
    for (const { name, code } of declarationsOf(statement)) {
      const direct = [...readCode(code).paths];
      if (direct.length > 0) local.set(name, direct);
    }
  // Then every exported name whose code reaches a path, directly or through one of those.
  const exportedNames = new Map<string, string[]>();
  for (const statement of sf.statements) {
    if (!isExported(statement)) continue;
    for (const { name, code } of declarationsOf(statement)) {
      const read = readCode(code);
      const reached = new Set(read.paths);
      for (const [constant, paths] of local)
        if (constant !== name && read.identifiers.has(constant))
          for (const found of paths) reached.add(found);
      if (reached.size > 0) exportedNames.set(name, [...reached].sort());
    }
  }
  const imports: IngestScan['imports'] = [];
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements)
      imports.push({
        name: (element.propertyName ?? element.name).text,
        from: statement.moduleSpecifier.text,
      });
  }
  return { paths: [...whole.paths].sort(), exportedNames, imports };
}

/**
 * The repo file an import names, among `files`: a relative path (`.js` read as
 * `.ts`, or a folder's `index.ts`), or a workspace subpath such as
 * `@dorkos/shared/error-report` (`packages/shared/src/error-report.ts`).
 * Anything else, and a barrel's re-exports, are not followed.
 *
 * @param importer - The importing file, repo-relative.
 * @param specifier - The module specifier as written.
 * @param files - The files that may be named.
 */
export function resolveImport(
  importer: string,
  specifier: string,
  files: ReadonlySet<string>
): string | null {
  let base: string;
  if (specifier.startsWith('.')) base = path.posix.join(path.posix.dirname(importer), specifier);
  else {
    const workspace = /^@dorkos\/([^/]+)(?:\/(.+))?$/.exec(specifier);
    if (!workspace) return null;
    base = `packages/${workspace[1]}/src/${workspace[2] ?? 'index'}`;
  }
  const stem = base.replace(/\.[cm]?js$/, '');
  for (const candidate of [`${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`])
    if (files.has(candidate)) return candidate;
  return null;
}

/**
 * For each file, every ingest path it names: its own, plus those behind an
 * exported name (a constant or a send function) from another file that it uses.
 *
 * @param scans - {@link scanTelemetryIngest} per file.
 * @returns Only the files that name at least one ingest path.
 */
export function telemetryIngestByFile(
  scans: ReadonlyMap<string, IngestScan>
): Map<string, string[]> {
  const files = new Set(scans.keys());
  const result = new Map<string, string[]>();
  for (const [file, scan] of scans) {
    const named = new Set(scan.paths);
    for (const { name, from } of scan.imports) {
      const source = resolveImport(file, from, files);
      const paths = source ? scans.get(source)?.exportedNames.get(name) : undefined;
      for (const found of paths ?? []) named.add(found);
    }
    if (named.size > 0) result.set(file, [...named].sort());
  }
  return result;
}
