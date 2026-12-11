/**
 * CLI handlers for `dorkos page preview|publish|update|list|show|take-down`
 * (spec `publish-and-share` §8.1, step PS16).
 *
 * Thin HTTP wrappers over the running server's page routes, each the HTTP
 * projection of one `page.*` capability:
 *
 * - `page preview <path>`   → `POST /api/page-previews`
 * - `page publish <path>`   → `POST /api/page-previews`, then `POST /api/pages`
 * - `page update <page>`    → `GET /api/pages/{id}`, `POST /api/page-previews`,
 *                              then `POST /api/pages/{id}/versions`
 * - `page list`             → `GET /api/pages`
 * - `page show <page>`      → `GET /api/pages/{id}`
 * - `page take-down <page>` → `DELETE /api/pages/{id}`
 *
 * `publish` and `update` preview first and send the list's digest as
 * `expectDigest`, so the server saves nothing when the files changed between
 * the two calls. `update` also sends `expect`, the page as it was just read, so
 * a version saved meanwhile is refused rather than overwritten. A call a person
 * has to approve prints the approval and exits 1; `--approval <token>` retries
 * it once they have.
 *
 * Every verb accepts `--json`. Handlers return an exit code rather than calling
 * `process.exit` so `cli.ts` stays the single source of truth for termination.
 *
 * @module commands/page
 */
import type {
  PageDetailSchema,
  PagePreview,
  PageRow,
  PagePublishOutputSchema,
  PageUpdateOutputSchema,
} from '@dorkos/shared/publishing-schemas';
import type { z } from 'zod';
import { apiCall } from '../lib/api-client.js';
import { printError, printJson, renderTable } from '../lib/operator-output.js';
import {
  PAGE_USAGE,
  parsePageIdArgs,
  parsePageListArgs,
  parsePageSourceArgs,
  type PageIdArgs,
  type PageListArgs,
  type PageSourceArgs,
} from './page-args.js';

/** The header a retry carries a person's approval in. */
const APPROVAL_HEADER = 'X-DorkOS-Approval';

/** What the tier gate answers while a person has yet to approve a call. */
interface ApprovalRequired {
  status: 'approval_required';
  message: string;
  approvalToken: string;
}

/** Whether an answer is the gate's "a person has to approve this first". */
function isApprovalRequired(value: unknown): value is ApprovalRequired {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { status?: unknown }).status === 'approval_required'
  );
}

/** The headers a call sends: the approval token on a retry. */
function approvalHeaders(token: string | undefined): Record<string, string> | undefined {
  return token ? { [APPROVAL_HEADER]: token } : undefined;
}

/**
 * Print what a call answered, or the approval it waits on.
 *
 * @param result - The answer.
 * @param json - Whether to print raw JSON.
 * @param retry - The command that retries it once approved; a read has none.
 * @param text - The answer in words.
 * @returns The exit code: 1 while a person has yet to approve.
 */
function report<T>(
  result: T | ApprovalRequired,
  json: boolean,
  retry: string,
  text: (r: T) => string
): number {
  if (isApprovalRequired(result)) {
    if (json) printJson(result);
    else {
      console.log(result.message);
      if (retry)
        console.log(`Once it is approved, run: ${retry} --approval ${result.approvalToken}`);
    }
    return 1;
  }
  if (json) printJson(result);
  else console.log(text(result));
  return 0;
}

/** The page's path segment. */
function pagePath(pageId: string): string {
  return `/api/pages/${encodeURIComponent(pageId)}`;
}

/** Who can open a page, in a few words. */
function audienceOf(page: PageRow): string {
  const ways = Object.entries(page.waysIn)
    .filter(([, on]) => on === true)
    .map(([way]) => way);
  return ways.length === 0 ? 'only you' : ways.join(', ');
}

/** A preview in words: the files, and what was left out and why. */
function previewText(preview: PagePreview): string {
  const lines = [
    `“${preview.title}” would hold ${preview.fileCount} files (${preview.totalBytes} bytes).`,
    ...preview.files.map((file) => `  ${file.path}`),
  ];
  if (preview.leftOut.length > 0) {
    lines.push('Left out:', ...preview.leftOut.map((file) => `  ${file.path}: ${file.words}`));
  }
  lines.push(...preview.warnings);
  return lines.join('\n');
}

/** The preview body for a source. */
function previewBody(args: PageSourceArgs) {
  return { source: args.source, ...(args.title ? { title: args.title } : {}) };
}

/**
 * Implements `dorkos page preview <path>`.
 *
 * @param args - Parsed arguments.
 * @returns The exit code.
 */
export async function runPagePreview(args: PageSourceArgs): Promise<number> {
  try {
    const preview = await apiCall<PagePreview>('POST', '/api/page-previews', previewBody(args));
    return report(preview, args.json, '', previewText);
  } catch (err) {
    printError(err);
    return 1;
  }
}

/**
 * Implements `dorkos page publish <path>`: previews, then publishes that list.
 *
 * @param args - Parsed arguments.
 * @returns The exit code.
 */
export async function runPagePublish(args: PageSourceArgs): Promise<number> {
  try {
    const preview = await apiCall<PagePreview>('POST', '/api/page-previews', previewBody(args));
    const body = { ...previewBody(args), expectDigest: preview.digest };
    const done = await apiCall<z.infer<typeof PagePublishOutputSchema> | ApprovalRequired>(
      'POST',
      '/api/pages',
      body,
      approvalHeaders(args.approvalToken)
    );
    const retry = [
      'dorkos page publish',
      args.path,
      ...(args.agentId ? ['--agent', args.agentId] : []),
      ...(args.title ? ['--title', JSON.stringify(args.title)] : []),
    ].join(' ');
    return report(done, args.json, retry, (page) =>
      [`Published “${page.page.title}” (${page.ref}), private to you.`, `Link: ${page.link}`].join(
        '\n'
      )
    );
  } catch (err) {
    printError(err);
    return 1;
  }
}

/**
 * Implements `dorkos page update <page>`: reads the page, previews its own
 * source again, then saves that list as a new version.
 *
 * @param args - Parsed arguments.
 * @returns The exit code.
 */
export async function runPageUpdate(args: PageIdArgs): Promise<number> {
  try {
    const { page } = await apiCall<z.infer<typeof PageDetailSchema>>('GET', pagePath(args.pageId));
    const preview = await apiCall<PagePreview>('POST', '/api/page-previews', {
      pageId: args.pageId,
    });
    // The page as it was just read: the contract's `expect` (`publishExpectOf`).
    const expect = {
      waysIn: page.waysIn,
      newestVersion: page.newestVersion,
      pinnedVersion: page.pinnedVersion,
      shownDigest: page.shownDigest,
      passwordGeneration: page.passwordGeneration,
    };
    const done = await apiCall<z.infer<typeof PageUpdateOutputSchema> | ApprovalRequired>(
      'POST',
      `${pagePath(args.pageId)}/versions`,
      { pageId: args.pageId, expectDigest: preview.digest, expect },
      approvalHeaders(args.approvalToken)
    );
    return report(done, args.json, `dorkos page update ${args.pageId}`, (saved) =>
      saved.shown
        ? `Saved version ${saved.version} of “${saved.page.title}”. It is the version people see.`
        : `Saved version ${saved.version} of “${saved.page.title}”. Version ${saved.page.shownVersion} is still the one people see.`
    );
  } catch (err) {
    printError(err);
    return 1;
  }
}

/**
 * Implements `dorkos page list`.
 *
 * @param args - Parsed arguments.
 * @returns The exit code.
 */
export async function runPageList(args: PageListArgs): Promise<number> {
  try {
    const query = new URLSearchParams();
    if (args.limit) query.set('limit', String(args.limit));
    if (args.cursor) query.set('cursor', args.cursor);
    const qs = query.toString();
    const list = await apiCall<{ items: PageRow[]; nextCursor: string | null }>(
      'GET',
      `/api/pages${qs ? `?${qs}` : ''}`
    );
    if (args.json) {
      printJson(list);
      return 0;
    }
    if (list.items.length === 0) {
      console.log('No published pages.');
      return 0;
    }
    const rows = list.items.map((page) => [
      page.title,
      page.ref,
      audienceOf(page),
      String(page.shownVersion),
      page.link,
    ]);
    console.log(renderTable(['TITLE', 'PAGE', 'WHO CAN OPEN IT', 'SHOWN', 'LINK'], rows));
    if (list.nextCursor) console.log(`More: dorkos page list --cursor ${list.nextCursor}`);
    return 0;
  } catch (err) {
    printError(err);
    return 1;
  }
}

/**
 * Implements `dorkos page show <page>`.
 *
 * @param args - Parsed arguments.
 * @returns The exit code.
 */
export async function runPageShow(args: PageIdArgs): Promise<number> {
  try {
    const detail = await apiCall<z.infer<typeof PageDetailSchema>>('GET', pagePath(args.pageId));
    return report(detail, args.json, '', ({ page, versions, shownFiles }) =>
      [
        `“${page.title}” (${page.ref})`,
        `Link: ${page.link}`,
        `Who can open it: ${audienceOf(page)}`,
        `Shown: version ${page.shownVersion} of ${page.newestVersion}`,
        renderTable(
          ['VERSION', 'FILES', 'SAVED', 'BY'],
          versions.map((v) => [String(v.version), String(v.files), v.publishedAt, v.savedBy ?? '-'])
        ),
        'Files shown:',
        ...shownFiles.map((file) => `  ${file.path}`),
      ].join('\n')
    );
  } catch (err) {
    printError(err);
    return 1;
  }
}

/**
 * Implements `dorkos page take-down <page>`.
 *
 * @param args - Parsed arguments.
 * @returns The exit code.
 */
export async function runPageTakeDown(args: PageIdArgs): Promise<number> {
  try {
    const done = await apiCall<{ page: PageRow; takenDown: true } | ApprovalRequired>(
      'DELETE',
      pagePath(args.pageId),
      undefined,
      approvalHeaders(args.approvalToken)
    );
    return report(
      done,
      args.json,
      `dorkos page take-down ${args.pageId}`,
      ({ page }) => `Took “${page.title}” down. Its link now says the page is gone.`
    );
  } catch (err) {
    printError(err);
    return 1;
  }
}

/**
 * Dispatch `dorkos page <subcommand>`.
 *
 * @param rawArgs - Argv after `page`.
 * @returns The exit code.
 */
export async function runPageDispatcher(rawArgs: string[]): Promise<number> {
  const [subcommand, ...rest] = rawArgs;
  if (subcommand === undefined || subcommand === '--help' || subcommand === '-h') {
    console.log(PAGE_USAGE);
    return subcommand === undefined ? 1 : 0;
  }
  try {
    switch (subcommand) {
      case 'preview':
        return await runPagePreview(parsePageSourceArgs('preview', rest));
      case 'publish':
        return await runPagePublish(parsePageSourceArgs('publish', rest));
      case 'update':
        return await runPageUpdate(parsePageIdArgs('update', rest));
      case 'list':
        return await runPageList(parsePageListArgs(rest));
      case 'show':
        return await runPageShow(parsePageIdArgs('show', rest));
      case 'take-down':
        return await runPageTakeDown(parsePageIdArgs('take-down', rest));
    }
  } catch (err) {
    printError(err);
    return 1;
  }
  console.error(`Unknown page subcommand: ${subcommand}\n${PAGE_USAGE}`);
  return 1;
}
