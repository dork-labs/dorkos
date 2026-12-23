/**
 * The wire shapes of published pages (spec `publish-and-share` §8.1, §8.2,
 * §10.2): the source a page is copied from, each `page.*` capability's input
 * and output, and the problem extensions its refusals carry. The capabilities
 * answer with these, and the app and the CLI read them.
 *
 * A page lives on DorkOS Publish (`@dork-labs/cloud-api`'s `publish.ts`); the
 * app keeps only what it adds: which source a page came from, and which turn
 * saved each version. No shape here carries the account's key, a password or a
 * page's link key.
 *
 * @module shared/publishing-schemas
 */
import {
  PublishListEntrySchema,
  PublishPageExpectSchema,
  PublishWaysInSchema,
  Sha256Schema,
} from '@dork-labs/cloud-api';
import { z } from 'zod';
import { DORK_ID_PATTERN } from './dork-ref.js';
import { PageQuerySchema, nextCursorOutput } from './paging.js';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';

extendZodWithOpenApiOnce();

/** The longest path a source names, in characters: the contract's longest page path. */
export const PAGE_SOURCE_PATH_MAX = 512;

/** The longest title a page may have: the contract's. */
export const PAGE_TITLE_MAX = 200;

/** A published page's id, as DorkOS Publish gave it; the id in `dork:page:<id>`. */
export const PageIdSchema = z
  .string()
  .regex(DORK_ID_PATTERN, 'must be a page id')
  .describe('A published page`s id on DorkOS Publish; the id in `dork:page:<id>`.');

/** A page's title. */
export const PageTitleSchema = z.string().trim().min(1).max(PAGE_TITLE_MAX);

/** A path inside an agent's folder, relative to it. */
const FolderPathSchema = z
  .string()
  .min(1)
  .max(PAGE_SOURCE_PATH_MAX)
  .describe(
    'A path relative to the agent`s folder. An agent names a path in its own folder; a person names the agent too.'
  );

/** The agent whose folder holds the source; only a person names one. */
const SourceAgentIdSchema = z
  .string()
  .min(1)
  .max(64)
  .describe('The agent whose folder holds it. Only a person names one; an agent copies its own.');

/** A folder of web files with `index.html` at its top. */
export const WebFilesSourceSchema = z
  .object({
    kind: z.literal('web_files'),
    path: FolderPathSchema,
    agentId: SourceAgentIdSchema.optional(),
  })
  .strict();

/** A markdown file in an agent's folder. */
export const DocFileSourceSchema = z
  .object({
    kind: z.literal('doc'),
    path: FolderPathSchema,
    agentId: SourceAgentIdSchema.optional(),
  })
  .strict();

/**
 * A canvas document. Read by the canvas's own reader, which step PS7 builds:
 * until then it answers `not_publishable` with `kind_not_publishable`.
 */
export const DocCanvasSourceSchema = z
  .object({ kind: z.literal('doc'), canvasDocumentId: z.string().min(1).max(64) })
  .strict();

/**
 * A browser-only mini app. Built by step PS8 and its page runtime by PS9:
 * until then it answers `not_publishable` with `kind_not_publishable`.
 */
export const MiniAppSourceSchema = z
  .object({ kind: z.literal('mini_app'), extensionId: z.string().min(1).max(64) })
  .strict();

/** What a page is copied from (§8.2). A strict union: an unknown field is refused. */
export const PageSourceSchema = z
  .union([WebFilesSourceSchema, DocFileSourceSchema, DocCanvasSourceSchema, MiniAppSourceSchema])
  .describe('What a page is copied from: a folder of web files, a doc, or a mini app.')
  .openapi('PageSource');

/** What a page is copied from. */
export type PageSource = z.infer<typeof PageSourceSchema>;

/** What kind of page a source makes. */
export const PageKindSchema = z.enum(['web_files', 'doc', 'mini_app']);

/** What kind of page a source makes. */
export type PageKind = z.infer<typeof PageKindSchema>;

/** Why a file was left out of a copy (spec §5.2). */
export const PageLeftOutReasonSchema = z.enum([
  'symlink',
  'hard_link',
  'not_regular_file',
  'protected',
  'secret_name',
  'secret_content',
  'hidden_or_tool',
  'reserved_name',
  'source_map',
  'not_web_file',
  'bad_name',
]);

/** One file a copy holds. Never its bytes. */
export const PageFileSchema = z.object({
  path: z.string().min(1),
  size: z.number().int().nonnegative(),
  contentType: z.string().min(1),
});

/** One file left out of a copy, with why. */
export const PageLeftOutSchema = z.object({
  path: z.string().min(1),
  reason: PageLeftOutReasonSchema,
  words: z.string().describe('Why, in a few words a person reads.'),
});

/** The list a copy would hold, before anything is sent (§5.6). */
export const PagePreviewSchema = z
  .object({
    kind: PageKindSchema,
    title: PageTitleSchema,
    files: z.array(PageFileSchema),
    leftOut: z.array(PageLeftOutSchema),
    warnings: z.array(z.string()),
    fileCount: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
    digest: Sha256Schema.describe('The list`s digest. Send it as `expectDigest` to publish.'),
  })
  .openapi('PagePreview');

/** The list a copy would hold. */
export type PagePreview = z.infer<typeof PagePreviewSchema>;

/** `page.preview`: a source and an optional title, or a page whose recorded source is copied again. */
export const PagePreviewInputSchema = z
  .object({
    source: PageSourceSchema.optional(),
    title: PageTitleSchema.optional(),
    pageId: PageIdSchema.optional().describe('Copy again from this page`s recorded source.'),
  })
  .strict()
  .superRefine((input, ctx) => {
    if ((input.source === undefined) === (input.pageId === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'Send a source or a pageId, not both.' });
    }
    if (input.pageId !== undefined && input.title !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['title'], message: 'A page keeps its own title.' });
    }
  });

/**
 * Who published a page, from which room, and what kind it is (DOR-5777). The
 * server reads all three from its own record of the turn that saved the first
 * version it kept; a page it has no record of answers `null` for each.
 */
export const PageAttributionSchema = z.object({
  publisher: z
    .object({ agentId: z.string().min(1), name: z.string().min(1) })
    .nullable()
    .describe('The agent that published it. Null for a person, or when no agent is known.'),
  room: z
    .object({ roomId: z.string().min(1), name: z.string().min(1) })
    .nullable()
    .describe('The room whose chat published it: `#slug` for a channel. Null for a direct chat.'),
  kind: z
    .enum(['doc', 'site'])
    .nullable()
    .describe('A doc, or a site (web files or a mini app). Null when the app has no record.'),
});

/** Who published a page, from which room, and what kind it is. */
export type PageAttribution = z.infer<typeof PageAttributionSchema>;

/** One published page, as the owner's list shows it (§12.2). Never its link key. */
export const PageRowSchema = z
  .object({
    pageId: PageIdSchema,
    ref: z.string().describe('The page`s `dork:page:<id>` reference.'),
    title: PageTitleSchema,
    link: z.string().url().describe('The page`s link. A private page opens for its owner alone.'),
    waysIn: PublishWaysInSchema,
    newestVersion: z.number().int().min(1),
    pinnedVersion: z.number().int().min(1).nullable(),
    shownVersion: z.number().int().min(1),
    shownDigest: Sha256Schema,
    passwordGeneration: z.number().int().nonnegative(),
    createdAt: z.string(),
    lastChangedAt: z.string(),
    // TEMP (DOR-5778): the DOR-5777 contract, until its PR lands and this rebases onto it.
    publisher: z.object({ agentId: z.string(), name: z.string() }).nullable().optional(),
    room: z.object({ roomId: z.string(), name: z.string() }).nullable().optional(),
    kind: z.enum(['doc', 'site']).nullable().optional(),
  })
  .extend(PageAttributionSchema.shape)
  .openapi('PublishedPage');

/** One published page. */
export type PageRow = z.infer<typeof PageRowSchema>;

/** `page.publish`: a source, a title, and the digest of the list the publisher was shown. */
export const PagePublishInputSchema = z
  .object({
    source: PageSourceSchema,
    title: PageTitleSchema.optional(),
    expectDigest: Sha256Schema.describe('The `digest` `page.preview` answered.'),
  })
  .strict();

/** `page.publish`'s answer: a new private page, version 1. */
export const PagePublishOutputSchema = z.object({
  page: PageRowSchema,
  pageId: PageIdSchema,
  ref: z.string(),
  link: z.string().url(),
  audience: z.literal('owner').describe('A new page is private: only its owner opens it.'),
  version: z.literal(1),
  files: z.array(PageFileSchema),
  leftOut: z.array(PageLeftOutSchema),
  versionsDeleted: z.array(z.number().int().min(1)),
});

/** `page.update`: a new version from the page's own source. */
export const PageUpdateInputSchema = z
  .object({
    pageId: PageIdSchema,
    expectDigest: Sha256Schema.describe('The `digest` `page.preview` answered for this page.'),
    expect: PublishPageExpectSchema,
  })
  .strict();

/** `page.update`'s input. */
export type PageUpdateInput = z.infer<typeof PageUpdateInputSchema>;

/** `page.update`'s answer; `shown` says whether viewers now see the new version. */
export const PageUpdateOutputSchema = z.object({
  page: PageRowSchema,
  version: z.number().int().min(1),
  shown: z.boolean(),
  versionsDeleted: z.array(z.number().int().min(1)),
});

/** `page.update`'s answer. */
export type PageUpdateOutput = z.infer<typeof PageUpdateOutputSchema>;

/** `page.list`: one page of the owner's pages. */
export const PageListInputSchema = PageQuerySchema.extend({
  roomId: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe('Only pages published from this room`s chats. A page may hold more or fewer rows.'),
  agentId: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe('Only pages this agent published. A page may hold more or fewer rows.'),
});

/** `page.list`'s answer. */
export const PageListOutputSchema = z.object({
  items: z.array(PageRowSchema),
  nextCursor: nextCursorOutput,
});

/** One page of the owner's pages. */
export type PageListPage = z.infer<typeof PageListOutputSchema>;

/**
 * `page.share_password`, `page.new_password` and `page.unshare`'s answer: the
 * page after the change and, to a person only, a new password, once.
 */
export const PageShareOutputSchema = z.object({
  page: PageRowSchema,
  password: z
    .string()
    .optional()
    .describe(
      'The new password, shown this once and only to a person. An agent never receives it.'
    ),
});

/** A share change's answer. */
export type PageShareOutput = z.infer<typeof PageShareOutputSchema>;

/** `page.list_add`: one email address or one domain to put on a page's list. */
export const PageListAddInputSchema = z
  .object({
    pageId: PageIdSchema,
    add: PublishListEntrySchema,
  })
  .strict();

/** `page.list_add`'s input. */
export type PageListAddInput = z.infer<typeof PageListAddInputSchema>;

/**
 * `page.list_add`'s answer: the page after the add, the entry added, and for a
 * domain a notice. Never the rest of the list: only a person reads it, on `page.get`.
 */
export const PageListAddOutputSchema = z.object({
  page: PageRowSchema,
  added: PublishListEntrySchema,
  notice: z
    .literal('anyone_at_domain')
    .optional()
    .describe('For a domain: anyone who can receive mail there can now open the page.'),
});

/** `page.list_add`'s answer. */
export type PageListAddOutput = z.infer<typeof PageListAddOutputSchema>;

/** `page.opens`: who opened one page, a page of the log at a time. */
export const PageOpensInputSchema = PageQuerySchema.extend({ pageId: PageIdSchema }).strict();

/**
 * One open of a page. `way` is how they got in: `owner`, `list`, `password`,
 * `link`, or `unrecognised` for a way a later DorkOS Publish adds. Only the
 * owner and a list entry carry an `email`; a password or link opener is never named.
 */
export const PageOpenSchema = z.object({
  at: z.string(),
  way: z.string().describe('owner, list, password, link, or unrecognised.'),
  email: z.string().optional().describe('Only for the owner and a list entry.'),
});

/** One open of a page. */
export type PageOpen = z.infer<typeof PageOpenSchema>;

/** `page.opens`'s answer: newest first. A page taken down has no log. */
export const PageOpensOutputSchema = z.object({
  items: z.array(PageOpenSchema),
  nextCursor: nextCursorOutput,
});

/** One page of a page's open log. */
export type PageOpensPage = z.infer<typeof PageOpensOutputSchema>;

/** `page.get` and `page.take_down`: one page. */
export const PageIdInputSchema = z.object({ pageId: PageIdSchema }).strict();

/** One version of a page, with what the app recorded about the turn that saved it. */
export const PageVersionSchema = z.object({
  version: z.number().int().min(1),
  digest: Sha256Schema,
  files: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  publishedAt: z.string(),
  publishedBy: z.string().describe('The label of the key that saved it.'),
  savedBy: z.string().nullable().describe('The `dork:` reference of who saved it, when recorded.'),
  chat: z
    .string()
    .nullable()
    .describe('The `dork:chat:` reference of the chat whose turn saved it, when one did.'),
  readOutsideWords: z.boolean().describe('Whether that turn had read words from outside.'),
});

/** `page.get`'s answer. */
export const PageDetailSchema = z.object({
  page: PageRowSchema,
  versions: z.array(PageVersionSchema).describe('Newest first.'),
  shownFiles: z.array(PageFileSchema),
  source: PageSourceSchema.nullable().describe(
    'What it was copied from, when this app recorded it.'
  ),
  list: z
    .array(PublishListEntrySchema)
    .optional()
    .describe(
      'The addresses and domains on the page`s list. Only to a person in the app, never an agent.'
    ),
});

/** `page.get`'s answer. */
export type PageDetail = z.infer<typeof PageDetailSchema>;

/** `page.take_down`'s answer. */
export const PageTakeDownOutputSchema = z.object({
  page: PageRowSchema.describe('The page as it was before it was taken down.'),
  takenDown: z.literal(true),
});

/** Why this install cannot publish (§8.4). */
export const PublishingUnavailableReasonSchema = z.enum([
  'no_account',
  'key_refused',
  'key_lacks_ability',
  'plan_required',
]);

/** Why this install cannot publish. */
export type PublishingUnavailableReason = z.infer<typeof PublishingUnavailableReasonSchema>;

/** `publishing_unavailable`'s extension members. */
export const PublishingUnavailableProblemSchema = z.object({
  reason: PublishingUnavailableReasonSchema,
  offer: z.literal('canvas').optional().describe('What this install can do instead.'),
});

/** `source_changed`'s extension member: the list as it is now. */
export const SourceChangedProblemSchema = z.object({ preview: PagePreviewSchema });

/** `page_changed`'s extension member: the page as it is now. */
export const PageChangedProblemSchema = z.object({ page: PageRowSchema.optional() });

/** `not_publishable`'s extension members. An open string, so a later reason still reads. */
export const NotPublishableProblemSchema = z.object({
  reason: z.string().min(1).max(64),
  path: z.string().min(1).max(PAGE_SOURCE_PATH_MAX).optional(),
});

/** `publish_limit`'s extension members. An open string, so a later limit still reads. */
export const PublishLimitProblemSchema = z.object({
  limit: z.string().min(1).max(64),
  max: z.number().int().nonnegative(),
});

/** The key setting's answer: whether a key is set. Never the key. */
export const PublishingKeyStatusSchema = z.object({ keySet: z.boolean() });

/** The key setting's input: the account key for DorkOS Publish. */
export const PublishingKeyInputSchema = z
  .object({ key: z.string().trim().min(1).max(512).describe('The key. Never sent back.') })
  .strict();
