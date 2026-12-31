import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));
const openCodeAnchorEntry = 'opencode/sidecar-owner/anchor-entry.ts';
const expected: Record<string, number> = {
  'claude-code/claude-code-runtime.ts': 1,
  'claude-code/messaging/message-sender.ts': 1,
  'claude-code/messaging/runtime-cache.ts': 1,
  'claude-code/sessions/pump-launch.ts': 1,
  'claude-code/sessions/tracked-spawn.ts': 1,
  'claude-code/sessions/warm-process-ledger.ts': 1,
  'claude-code/sdk/launch-query.ts': 2,
  'claude-code/sdk/sdk-utils.ts': 1,
  'codex/model-catalog.ts': 1,
  'codex/app-server/process-pool.ts': 1,
  'codex/app-server/protocol/snapshot.ts': 2,
  'codex/policy/mount-target-guard.ts': 1,
  // DOR-4358: the same vendored rg, once on the turn's path (a working folder)
  // and once off it (the home's background scan). No shell, fixed flags,
  // `childEnvironment` env; DorkOS sets the root and globs from its own list.
  'codex/policy/deep-glob-rg.ts': 2,
  'connect/delegated-login.ts': 2,
  'opencode/server-manager.ts': 1,
  [openCodeAnchorEntry]: 1,
  'opencode/providers/ollama-provision.ts': 2,
  'opencode/providers/ollama-catalog.ts': 1,
  // OpenCode's own plugin install, run before the sidecar boots: npm, no shell,
  // fixed flags and the pinned package, `childEnvironment` env.
  'opencode/providers/config-deps.ts': 1,
  // An installed package's own shell guards, for OpenCode and Doe (DOR-4379):
  // credential-free `process-inspection` env, the guard's command via `sh -c`.
  'shared/policy/package-hooks.ts': 1,
  // The Flow evaluator accepts only the dedicated, credential-free environment.
  'shared/flow-limit-bridge/evaluate.ts': 1,
  'shared/program/provision-npm.ts': 1,
  'shared/run-probe.ts': 1,
};
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === '__tests__') return [];
    const name = path.join(dir, entry.name);
    return entry.isDirectory() ? files(name) : entry.name.endsWith('.ts') ? [name] : [];
  });
}
const childCalls = new Set([
  'spawn',
  'nodeSpawn',
  'execFile',
  'execFileSync',
  'execFileAsync',
  'query',
  'launchQuery',
]);

/** Bind the sidecar launch's sole env property to its inline builder or preceding local const. */
function sidecarProjection(call: ts.CallExpression, options: ts.Expression | undefined): boolean {
  if (!options || !ts.isObjectLiteralExpression(options)) return false;
  if (
    options.properties.some(
      (property) =>
        ts.isSpreadAssignment(property) ||
        (property.name && ts.isComputedPropertyName(property.name))
    )
  )
    return false;
  const env = options.properties.filter(
    (property) =>
      property.name &&
      (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) &&
      property.name.text === 'env'
  );
  if (env.length !== 1) return false;
  const property = env[0]!;
  const value = ts.isShorthandPropertyAssignment(property)
    ? property.name
    : ts.isPropertyAssignment(property)
      ? property.initializer
      : undefined;
  const builder = (node: ts.Node | undefined): boolean =>
    !!node &&
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'buildSidecarSpawnEnv';
  if (builder(value)) return true;
  if (!value || !ts.isIdentifier(value)) return false;
  const envName = value.text;
  let statement: ts.Node = call;
  while (statement.parent && !ts.isBlock(statement.parent)) statement = statement.parent;
  if (!statement.parent || !ts.isBlock(statement.parent)) return false;
  const statements = statement.parent.statements;
  const position = statements.findIndex((entry) => entry === statement);
  const preceding = statements.slice(0, position);
  const declarations = preceding.flatMap((entry) =>
    ts.isVariableStatement(entry)
      ? entry.declarationList.declarations
          .filter(
            (declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === envName
          )
          .map((declaration) => ({ entry, declaration }))
      : []
  );
  if (declarations.length !== 1) return false;
  const binding = declarations[0]!;
  if (
    !(binding.entry.declarationList.flags & ts.NodeFlags.Const) ||
    !builder(binding.declaration.initializer)
  )
    return false;
  // Reject direct writes to the binding or its properties before the launch.
  let changed = false;
  function inspect(node: ts.Node): void {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      references(node.left)
    )
      changed = true;
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken) &&
      references(node.operand)
    )
      changed = true;
    if (ts.isDeleteExpression(node) && references(node.expression)) changed = true;
    ts.forEachChild(node, inspect);
  }
  function references(node: ts.Node): boolean {
    if (ts.isIdentifier(node)) return node.text === envName;
    return (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      references(node.expression)
    );
  }
  const start = preceding.indexOf(binding.entry);
  for (const entry of preceding.slice(start + 1)) inspect(entry);
  return !changed;
}

/** Parse executable calls; comments and illustrative snippets cannot satisfy the census. */
function census(text: string, name: string): { count: number; unprojected: string[] } {
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const unprojected: string[] = [];
  let count = 0;
  function visit(node: ts.Node): void {
    if (ts.isNewExpression(node) && node.expression.getText(source) === 'Codex') {
      count++;
      const options = node.arguments?.[0]?.getText(source) ?? '';
      // A DorkOS credits turn (ADR 261002-221210) wraps the same projected
      // options: `withCodexCredits` only removes names and adds the credits ones.
      const projected =
        options.startsWith('buildCodexOptions(') ||
        /^withCodexCredits\(\s*buildCodexOptions\(/.test(options);
      if (!projected) unprojected.push('Codex');
    }
    if (ts.isCallExpression(node) && childCalls.has(node.expression.getText(source))) {
      count++;
      const kind = node.expression.getText(source);
      const arg = node.arguments[kind === 'query' || kind === 'launchQuery' ? 0 : 2];
      const call = arg?.getText(source) ?? '';
      // Two query sites consume the single reviewed launch resolver. The SDK
      // spawn hook forwards that SDK's complete env, covered by the SDK test.
      const forwarded =
        (name === 'claude-code/messaging/message-sender.ts' &&
          call.includes('options: sdkOptions,')) ||
        // The launch helper passes on what those two gave it, servers aside.
        (name === 'claude-code/sdk/launch-query.ts' && kind === 'query') ||
        (name === 'claude-code/sessions/pump-launch.ts' && call.includes('...plan.sdkOptions')) ||
        (name === 'claude-code/sessions/tracked-spawn.ts' && /\benv,/.test(call)) ||
        (name === 'shared/flow-limit-bridge/evaluate.ts' &&
          kind === 'spawn' &&
          node.arguments[0]?.getText(source) === 'settings.node' &&
          node.arguments[1]?.getText(source) === 'args' &&
          call.replace(/\s+/g, ' ') ===
            "{ cwd: binding.mainCheckout, env: evaluatorEnvironment(settings), stdio: ['pipe', 'pipe', 'ignore'], }") ||
        (name === 'codex/model-catalog.ts' && call === "{ stdio: 'pipe', env: environment }") ||
        // The POSIX anchor launches the target with the manager's plan from its private channel.
        (name === openCodeAnchorEntry &&
          kind === 'spawn' &&
          node.arguments[0]?.getText(source) === 'value.executable' &&
          node.arguments[1]?.getText(source) === 'value.argv' &&
          call.replace(/\s+/g, ' ') ===
            "{ cwd: value.cwd, env: value.env, stdio: ['ignore', 'inherit', 'inherit'], }") ||
        // The app-server pool forwards the spec's complete environment, built
        // by the transport through `childEnvironment` (or the credits
        // projection over it) and fingerprinted into the process key.
        (name === 'codex/app-server/process-pool.ts' &&
          call === "{ env: options.env, cwd: options.cwd, stdio: 'pipe' }") ||
        // The protocol-snapshot generator runs the vendored binary with a
        // scratch HOME/CODEX_HOME and nothing inherited at all — stricter than
        // any projection, and never on a turn's path.
        (name === 'codex/app-server/protocol/snapshot.ts' &&
          /^\{[^}]*\benv,?\s*\}$/.test(call.replace(/\s+/g, ' ')));
      // The manager's builder projects both the person's sign-in and credits.
      const projected =
        name === 'opencode/server-manager.ts' && kind === 'spawn'
          ? sidecarProjection(node, arg)
          : forwarded || (/\benv:/.test(call) && /childEnvironment\(/.test(call));
      if (!projected) unprojected.push(kind);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { count, unprojected };
}

describe('runtime launch adoption census', () => {
  it('binds sidecar projection to the exact inline or preceding const launch argument', () => {
    for (const source of [
      "spawn(binary, argv, { env: buildSidecarSpawnEnv(plan), stdio: 'pipe' });",
      'const env = buildSidecarSpawnEnv(plan); spawn(binary, argv, { env });',
      'const projected = buildSidecarSpawnEnv(plan); spawn(binary, argv, { env: projected });',
    ]) {
      const result = census(`function boot() { ${source} }`, 'opencode/server-manager.ts');
      expect(result).toEqual({ count: 1, unprojected: [] });
    }
  });

  it('rejects unrelated, missing, mutable, overridden or later sidecar projection', () => {
    for (const source of [
      'const other = buildSidecarSpawnEnv(plan); spawn(binary, argv, { env });',
      'const env = buildSidecarSpawnEnv(plan); spawn(binary, argv);',
      'const env = buildSidecarSpawnEnv(plan); spawn(binary, argv, {});',
      'let env = buildSidecarSpawnEnv(plan); spawn(binary, argv, { env });',
      'spawn(binary, argv, { env }); const env = buildSidecarSpawnEnv(plan);',
      'const env = buildSidecarSpawnEnv(plan); spawn(binary, argv, { env, ...extra });',
      'const env = buildSidecarSpawnEnv(plan); spawn(binary, argv, { env, env: ambient });',
      'const env = buildSidecarSpawnEnv(plan); spawn(binary, argv, { env, [key]: ambient });',
      "const env = buildSidecarSpawnEnv(plan); spawn(binary, argv, { env, 'env': other });",
      'spawn(binary, argv, { env: other, unrelated: childEnvironment() });',
      "const env = buildSidecarSpawnEnv(plan); env.KEY = 'changed'; spawn(binary, argv, { env });",
      'const env = ambient; const other = buildSidecarSpawnEnv(plan); spawn(binary, argv, { env });',
      '{ const env = buildSidecarSpawnEnv(plan); } spawn(binary, argv, { env });',
    ]) {
      expect(census(`function boot() { ${source} }`, 'opencode/server-manager.ts')).toEqual({
        count: 1,
        unprojected: ['spawn'],
      });
    }
  });

  it('enumerates every real query/constructor/spawn/exec including promisified Ollama calls', () => {
    const found: Record<string, number> = {};
    for (const file of files(root)) {
      const name = path.relative(root, file).split(path.sep).join('/');
      const result = census(readFileSync(file, 'utf8'), name);
      if (result.count) found[name] = result.count;
      expect(result.unprojected, name).toEqual([]);
    }
    expect(found).toEqual(expected);
  });
  it('requires the isolated Flow evaluator environment', () => {
    const name = 'shared/flow-limit-bridge/evaluate.ts';
    const source = readFileSync(path.join(root, name), 'utf8');
    const env = 'env: evaluatorEnvironment(settings),';
    expect(source).toContain(env);
    for (const replacement of ['', 'env: process.env,', env + ' ...options,']) {
      expect(census(source.replace(env, replacement), name).unprojected).toEqual(['spawn']);
    }
  });

  it('requires the OpenCode anchor to forward the manager’s environment', () => {
    const source = readFileSync(path.join(root, openCodeAnchorEntry), 'utf8');
    const environment = 'env: value.env,';
    expect(source).toContain(environment);
    for (const replacement of ['', 'env: process.env,']) {
      expect(census(source.replace(environment, replacement), openCodeAnchorEntry)).toEqual({
        count: 1,
        unprojected: ['spawn'],
      });
    }
  });

  it('detects missing env in every Ollama direct call independently', () => {
    for (const name of [
      'opencode/providers/ollama-provision.ts',
      'opencode/providers/ollama-catalog.ts',
    ]) {
      const source = readFileSync(path.join(root, name), 'utf8');
      const matches = [
        ...source.matchAll(
          /env:\s*childEnvironment\('opencode',\s*'(?:locator|provision|process-inspection)'\)/g
        ),
      ];
      expect(matches).toHaveLength(expected[name]);
      for (const match of matches) {
        const mutant = source.slice(0, match.index) + source.slice(match.index! + match[0].length);
        expect(census(mutant, name).unprojected).toHaveLength(1);
      }
    }
  });

  it('rejects a registry-lock helper that drops its inspection projection', () => {
    const name = 'codex/policy/mount-target-guard.ts';
    const source = readFileSync(path.join(root, name), 'utf8');
    const projection = "env: childEnvironment('codex', 'process-inspection'),";
    expect(source).toContain(projection);
    expect(census(source.replace(projection, ''), name).unprojected).toEqual(['spawn']);
  });

  it('rejects a Codex model probe that drops projection or restores ambient inheritance', () => {
    const name = 'codex/model-catalog.ts';
    const source = readFileSync(path.join(root, name), 'utf8');
    const reviewed = "{ stdio: 'pipe', env: environment }";
    expect(source).toContain(reviewed);

    for (const replacement of [
      "{ stdio: 'pipe' }",
      "{ stdio: 'pipe', env: { ...process.env, ...environment } }",
    ]) {
      expect(census(source.replace(reviewed, replacement), name).unprojected).toContain(
        'nodeSpawn'
      );
    }
  });
});
