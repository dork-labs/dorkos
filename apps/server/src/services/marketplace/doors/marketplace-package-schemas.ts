/**
 * What reading one package's detail answers (`marketplace.read_package`,
 * DOR-4978): its manifest, its permission preview and its README.
 *
 * Mirrors `apps/server/src/services/marketplace/types.ts` for the document, as
 * `marketplace-door-schemas.ts` does. Nothing parses a response with them.
 *
 * @module services/marketplace/doors/marketplace-package-schemas
 */
import { z } from 'zod';
import { PackageTypeSchema } from '@dorkos/marketplace';
import { PermissionModeSchema } from '@dorkos/shared/schemas';

import { DisclosedEffectsSchema } from '../preview/disclosed-effects.js';
import { NpmLibrarySchema, waitingCard } from './marketplace-door-schemas.js';

/** The rest of the document describes a disclosure with the same shape, so it reads it here too. */
export { DisclosedEffectsSchema };

/** One clash an install would meet. Mirrors `ConflictReport`. */
const ConflictReportSchema = z.object({
  level: z.enum(['error', 'warning']),
  type: z.enum([
    'package-name',
    'slot',
    'skill-name',
    'task-name',
    'cron-collision',
    'adapter-id',
    'extension-scope',
  ]),
  description: z.string(),
  conflictingPackage: z.string().optional(),
});

/** What installing a package would add, run and reach. Mirrors `PermissionPreview`. */
export const PermissionPreviewSchema = z.object({
  fileChanges: z.array(
    z.object({
      path: z.string(),
      action: z.enum(['create', 'modify', 'delete']),
    })
  ),
  extensions: z.array(
    z.object({
      id: z.string(),
      slots: z.array(z.string()),
      isolation: z
        .object({
          runtime: z.enum(['in-process', 'subprocess']),
          net: z.array(z.string()),
          run: z.array(z.string()),
          agents: z.boolean(),
        })
        .optional()
        .describe(
          'Where the extension runs and what it may reach: in-process is inside DorkOS ' +
            'with full access (empty lists); subprocess is limited to the lists.'
        ),
    })
  ),
  hooks: z.array(
    z.object({
      event: z.string(),
      matcher: z.string().optional(),
      command: z.string(),
      source: z.string().optional(),
    })
  ),
  unreadableHooks: z.array(z.object({ path: z.string(), event: z.string().optional() })),
  mcpServers: z.array(
    z.object({
      name: z.string(),
      transport: z.string(),
      command: z.string().optional(),
      args: z.array(z.string()).optional(),
      url: z.string().optional(),
    })
  ),
  lspServers: z.array(
    z.object({ name: z.string(), command: z.string(), args: z.array(z.string()) })
  ),
  monitors: z.array(
    z.object({ name: z.string(), command: z.string(), when: z.string().optional() })
  ),
  executables: z.array(z.string()),
  skillTools: z.array(
    z.object({
      source: z.string(),
      skill: z.string(),
      tools: z.array(z.string()),
      reason: z.string().optional(),
    })
  ),
  skillCommands: z
    .array(
      z.object({
        source: z.string(),
        skill: z.string(),
        form: z.enum(['inline', 'block']),
        command: z.string(),
        usesArguments: z
          .boolean()
          .describe(
            'Names $ARGUMENTS, $N or a named $name, which are filled with the text typed after ' +
              'the command before it runs.'
          ),
      })
    )
    .describe(
      "Shell commands a skill's or command's text runs when it is used: `!`cmd`` and a " +
        'fenced block whose info string is `!`, verbatim. Claude Code runs them as it loads ' +
        'the skill, before the model sees it.'
    ),
  unreadableDeclarations: z.array(
    z.object({
      path: z.string(),
      kind: z.enum(['mcp-server', 'lsp-server', 'monitor']),
      entry: z.string().optional(),
    })
  ),
  skippedLinks: z.array(z.object({ path: z.string(), message: z.string() })),
  schedules: z.array(
    z.object({
      name: z.string(),
      cron: z.string().nullable(),
      permissionMode: PermissionModeSchema,
      startsEnabled: z.boolean(),
    })
  ),
  secrets: z.array(
    z.object({
      key: z.string(),
      required: z.boolean(),
      description: z.string().optional(),
    })
  ),
  npmDependencies: z.array(NpmLibrarySchema),
  externalHosts: z.array(z.string()),
  requires: z.array(
    z.object({
      type: z.string(),
      name: z.string(),
      version: z.string().optional(),
      satisfied: z.boolean(),
    })
  ),
  conflicts: z.array(ConflictReportSchema),
  appsLeftOut: z
    .object({
      version: z.string(),
      sharedVersion: z.string().nullable(),
      description: z.string(),
    })
    .optional(),
});

/** One package's detail, as its page reads it. */
export const PackageDetailSchema = z.object({
  // The manifest's other fields ride along as the package wrote them.
  manifest: z
    .object({
      schemaVersion: z.number(),
      name: z.string(),
      version: z.string(),
      type: PackageTypeSchema,
      description: z.string().optional(),
    })
    .catchall(z.unknown()),
  packagePath: z.string().describe('Where the fetched copy is staged on this computer.'),
  preview: PermissionPreviewSchema,
  disclosed: DisclosedEffectsSchema.describe(
    'What the package runs on its own, in the form an install is held to: send it back as `approvedDisclosure`.'
  ),
  contentHash: z
    .string()
    .describe('The staged files, hashed: send it back as `approvedContentHash`.'),
  readme: z
    .string()
    .optional()
    .describe('The package’s README as written, its first 200 KB; absent when it has none.'),
});

/** An install that waits for a person to approve its card; nothing was installed. */
export const InstallCardSchema = z.object({ ...waitingCard, preview: PermissionPreviewSchema });
