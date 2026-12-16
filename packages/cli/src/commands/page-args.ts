/**
 * Argument parsing for `dorkos page` (`commands/page.ts`): which source a path
 * names, which page a `<page>` names, and each subcommand's flags.
 *
 * @module commands/page-args
 */
import { parseArgs } from 'node:util';
import { DORK_SCHEME, isDorkId, parseDorkReference } from '@dorkos/shared/dork-ref';
import type { PageSource } from '@dorkos/shared/publishing-schemas';
import { rethrowUnknownOption } from '../lib/parse-args-error.js';

/** Help text for `dorkos page` (no subcommand or `--help`). */
export const PAGE_USAGE = `Usage: dorkos page <subcommand> [options]

Publish files as a page on DorkOS Publish, and manage your published pages.
A new page is private: its link opens for you alone.

Subcommands:
  preview <path>             List the files a page from <path> would hold. Sends nothing
  publish <path>             Publish <path> as a new private page
  update <page>              Save a new version of a page from its own source
  list                       List your published pages
  show <page>                Show one page: its versions and the files it shows
  take-down <page>           Take a page down; its link then says the page is gone

<path> is relative to the agent's folder. A path ending in .md is a doc; any
other path is a folder of web files with index.html at its top.
<page> is a page id or its dork:page:<id> reference.

Options:
      --json                 Print raw JSON instead of text

preview and publish options:
      --agent <id>           The agent whose folder holds <path>. An agent
                             running the command copies from its own folder
      --title <title>        The page's title

publish, update and take-down options:
      --approval <token>     Retry a call a person approved in DorkOS

list options:
      --limit <n>            The most pages to list
      --cursor <cursor>      Continue a list from where it stopped

Examples:
  dorkos page preview site --agent 01J...
  dorkos page publish site --title "Launch notes"
  dorkos page update dork:page:abc123
  dorkos page list --json
  dorkos page take-down abc123`;

/** Parsed arguments for `page preview` and `page publish`. */
export interface PageSourceArgs {
  /** The path as typed. */
  path: string;
  /** The agent named with `--agent`. */
  agentId?: string;
  source: PageSource;
  title?: string;
  approvalToken?: string;
  json: boolean;
}

/** Parsed arguments for `page update`, `page show` and `page take-down`. */
export interface PageIdArgs {
  pageId: string;
  approvalToken?: string;
  json: boolean;
}

/** Parsed arguments for `page list`. */
export interface PageListArgs {
  limit?: number;
  cursor?: string;
  json: boolean;
}

/**
 * The page id a `<page>` names: a bare id, or its `dork:page:<id>` reference.
 *
 * @param input - The argument as typed.
 * @returns The bare id.
 * @throws {Error} When it is neither.
 * @internal Exported for testing.
 */
export function pageIdOf(input: string): string {
  if (!input.startsWith(DORK_SCHEME)) {
    if (isDorkId(input)) return input;
  } else {
    const parsed = parseDorkReference(input, 'page');
    if (parsed.ok) return parsed.value.id;
  }
  throw new Error(`'${input}' is not a page id or a dork:page: reference.`);
}

/**
 * The source a path names: a doc for a `.md` file, else a folder of web files.
 *
 * @param path - The path, relative to the agent's folder.
 * @param agentId - The agent whose folder holds it, when a person names one.
 * @internal Exported for testing.
 */
export function sourceOf(path: string, agentId?: string): PageSource {
  const where = { path, ...(agentId ? { agentId } : {}) };
  return path.toLowerCase().endsWith('.md')
    ? { kind: 'doc', ...where }
    : { kind: 'web_files', ...where };
}

/** One positional and the given flags, refusing anything else. */
function parseOne(
  rawArgs: string[],
  subcommand: string,
  usage: string,
  options: Record<string, { type: 'string' | 'boolean' }>
) {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: rawArgs,
      options: { ...options, json: { type: 'boolean', default: false } },
      allowPositionals: true,
      strict: true,
    });
  } catch (err) {
    rethrowUnknownOption(err, `page ${subcommand}`, usage);
  }
  const { values, positionals } = parsed;
  if (positionals.length > 1) throw new Error(`Too many arguments.\n${usage}`);
  const str = (name: string) => (typeof values[name] === 'string' ? values[name] : undefined);
  return { positional: positionals[0], str, json: Boolean(values.json) };
}

/**
 * Parse the argv after `dorkos page preview` or `dorkos page publish`.
 *
 * @param subcommand - `preview` or `publish`.
 * @param rawArgs - Argv after the subcommand.
 */
export function parsePageSourceArgs(
  subcommand: 'preview' | 'publish',
  rawArgs: string[]
): PageSourceArgs {
  const approval = subcommand === 'publish' ? ' [--approval <token>]' : '';
  const usage = `Usage: dorkos page ${subcommand} <path> [--agent <id>] [--title <title>]${approval} [--json]`;
  const options: Record<string, { type: 'string' }> = {
    agent: { type: 'string' },
    title: { type: 'string' },
    ...(subcommand === 'publish' ? { approval: { type: 'string' } } : {}),
  };
  const { positional, str, json } = parseOne(rawArgs, subcommand, usage, options);
  if (!positional) throw new Error(`Missing required <path>.\n${usage}`);
  const title = str('title');
  const approvalToken = str('approval');
  const agentId = str('agent');
  return {
    path: positional,
    ...(agentId ? { agentId } : {}),
    source: sourceOf(positional, agentId),
    ...(title ? { title } : {}),
    ...(approvalToken ? { approvalToken } : {}),
    json,
  };
}

/**
 * Parse the argv after `dorkos page update|show|take-down`.
 *
 * @param subcommand - Which one.
 * @param rawArgs - Argv after the subcommand.
 */
export function parsePageIdArgs(
  subcommand: 'update' | 'show' | 'take-down',
  rawArgs: string[]
): PageIdArgs {
  const asks = subcommand !== 'show';
  const usage = `Usage: dorkos page ${subcommand} <page>${asks ? ' [--approval <token>]' : ''} [--json]`;
  const options: Record<string, { type: 'string' }> = asks ? { approval: { type: 'string' } } : {};
  const { positional, str, json } = parseOne(rawArgs, subcommand, usage, options);
  if (!positional) throw new Error(`Missing required <page>.\n${usage}`);
  const approvalToken = str('approval');
  return { pageId: pageIdOf(positional), ...(approvalToken ? { approvalToken } : {}), json };
}

/**
 * Parse the argv after `dorkos page list`.
 *
 * @param rawArgs - Argv after `list`.
 */
export function parsePageListArgs(rawArgs: string[]): PageListArgs {
  const usage = 'Usage: dorkos page list [--limit <n>] [--cursor <cursor>] [--json]';
  const { positional, str, json } = parseOne(rawArgs, 'list', usage, {
    limit: { type: 'string' },
    cursor: { type: 'string' },
  });
  if (positional) throw new Error(`Unexpected argument '${positional}'.\n${usage}`);
  const rawLimit = str('limit');
  let limit: number | undefined;
  if (rawLimit !== undefined) {
    limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(
        `Invalid value for --limit: '${rawLimit}' (expected a positive integer).\n${usage}`
      );
    }
  }
  const cursor = str('cursor');
  return { ...(limit ? { limit } : {}), ...(cursor ? { cursor } : {}), json };
}
