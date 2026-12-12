/**
 * The agent template catalog: the built-in templates plus the ones a person
 * added, kept in `{dorkHome}/agent-templates.json`.
 *
 * Reading it is the capability `templates.list` (ADR 261123-170830), and adding
 * and removing a user template are `templates.create` and `templates.delete`
 * (DOR-4978), all served by the capability mount on `/api/templates` from one
 * data directory (`templateDeps`). Built-in templates can't be deleted or
 * overwritten. A refusal that names the template says its id, filled from the
 * validated input by the mount (`declarations/refusal-sentences.ts`).
 *
 * @module services/core/agent-templates/template-catalog
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { withFileLock } from '@dorkos/shared/atomic-write';
import {
  DEFAULT_TEMPLATES,
  TemplateCatalogSchema,
  TemplateEntrySchema,
  type TemplateCatalog,
  type TemplateEntry,
} from '@dorkos/shared/template-catalog';

import { logger } from '../../../lib/logger.js';
import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';

declare module '../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Present where the template routes are mounted; gates the `templates` domain. */
    templateDeps?: {
      /** The data directory the user templates live in, the one the template routes write. */
      dorkHome: string;
    };
  }
}

/**
 * The data directory the template routes write to.
 *
 * @param deps - The capability bag.
 */
function templateHomeOf(deps: CapabilityDeps): string {
  if (!deps.templateDeps) {
    throw new Error('A templates capability was invoked without templateDeps in the registry bag.');
  }
  return deps.templateDeps.dorkHome;
}

/** Filename for user-defined templates within the dorkHome directory. */
const USER_CATALOG_FILENAME = 'agent-templates.json';

/**
 * Where the user templates live.
 *
 * @param dorkHome - The DorkOS data directory.
 */
export function userTemplateCatalogPath(dorkHome: string): string {
  return path.join(dorkHome, USER_CATALOG_FILENAME);
}

/**
 * Read user templates from disk. A missing or malformed file reads as no
 * templates, so the built-in ones are always offered.
 *
 * @param catalogPath - The user catalog's path ({@link userTemplateCatalogPath}).
 */
export async function readUserTemplates(catalogPath: string): Promise<TemplateEntry[]> {
  let raw: string;
  try {
    raw = await fs.readFile(catalogPath, 'utf-8');
  } catch {
    // File doesn't exist yet — not an error
    return [];
  }

  try {
    const result = TemplateCatalogSchema.safeParse(JSON.parse(raw));
    if (!result.success) {
      logger.warn('[templates] Malformed catalog file, treating as empty', {
        path: catalogPath,
        errors: z.flattenError(result.error),
      });
      return [];
    }
    return result.data.templates;
  } catch {
    logger.warn('[templates] Failed to parse catalog JSON, treating as empty', {
      path: catalogPath,
    });
    return [];
  }
}

/**
 * Serialize user templates through the enclosing lock's writer.
 *
 * The write must be atomic as well as serialised (DOR-697): a plain
 * `fs.writeFile` truncates in place, so a reader catching the mid-truncation
 * state parse-fails to `[]`, and because {@link readUserTemplates} treats
 * every read failure as an empty catalog, the next write would then erase
 * every user template.
 *
 * @param write - The atomic writer supplied by the enclosing `withFileLock`.
 * @param templates - The user templates to persist.
 */
export async function writeUserTemplates(
  write: (data: string) => Promise<void>,
  templates: TemplateEntry[]
): Promise<void> {
  const catalog: TemplateCatalog = { version: 1, templates };
  await write(JSON.stringify(catalog, null, 2));
}

/** `templates.list`: the built-in templates, then the ones a person added. */
export const templatesListCapability = defineCapability({
  id: 'templates.list',
  title: 'List agent templates',
  description:
    'The templates a new agent can start from: the built-in ones, then the ones a person ' +
    'added. Each has an id, a name, a description, a source to copy from and a category.',
  tier: 'observe',
  area: null,
  areaNote: 'reading the template catalog',
  input: z.object({}),
  // Documented as unknown until the list pages by cursor (the API lint's list rule).
  output: z.unknown(),
  surfaces: { http: { method: 'get', path: '/api/templates' } },
  invoke: async (deps): Promise<TemplateCatalog> => {
    const userTemplates = await readUserTemplates(userTemplateCatalogPath(templateHomeOf(deps)));
    return { version: 1, templates: [...DEFAULT_TEMPLATES, ...userTemplates] };
  },
});

/** A refusal, thrown as the MCP wire reads it; HTTP sends the declared sentence. */
function refuse(code: string, error: string): CapabilityToolError {
  return new CapabilityToolError({ code, error });
}

/**
 * The sentences a template write refuses with. A `{id}` is the template id the
 * call sent, as its schema accepted it.
 */
const SAYS = {
  TEMPLATE_ID_BUILTIN: "A built-in template is called '{id}'. Pick another id.",
  TEMPLATE_ID_TAKEN: "A template called '{id}' already exists. Pick another id.",
  TEMPLATE_SAVE_FAILED: 'Couldn’t save the template. Try again.',
  TEMPLATE_BUILTIN: 'Built-in templates can’t be deleted.',
  TEMPLATE_NOT_FOUND: "No template is called '{id}'.",
  TEMPLATE_DELETE_FAILED: 'Couldn’t delete the template. Try again.',
} as const;

/** One declared sentence, filled the way the mount fills it, for the MCP wire. */
function said(code: keyof typeof SAYS, id: string): string {
  return SAYS[code].replace('{id}', id);
}

/** `templates.create`: add a user template; its id may not be a built-in's or one already added. */
export const templatesCreateCapability = defineCapability({
  id: 'templates.create',
  title: 'Add an agent template',
  description:
    'Add a template of your own to the catalog templates.list reads: an id, a name, a ' +
    'description, a source to copy from and a category. Refused when a built-in template or ' +
    'one already added has that id.',
  tier: 'act',
  area: null,
  areaNote: 'adding a template to this computer’s catalog; using it to make an agent still asks',
  input: TemplateEntrySchema.omit({ builtin: true }),
  output: TemplateEntrySchema,
  surfaces: {
    http: { method: 'post', path: '/api/templates', success: 201, stability: 'stable' },
  },
  httpErrors: {
    409: {
      description: 'A built-in or added template already has that id (`conflict`).',
      says: {
        TEMPLATE_ID_BUILTIN: { code: 'conflict', detail: SAYS.TEMPLATE_ID_BUILTIN },
        TEMPLATE_ID_TAKEN: { code: 'conflict', detail: SAYS.TEMPLATE_ID_TAKEN },
      },
    },
    500: {
      description: 'The template could not be saved (`internal_error`).',
      says: { TEMPLATE_SAVE_FAILED: { code: 'internal_error', detail: SAYS.TEMPLATE_SAVE_FAILED } },
    },
  },
  invoke: async (deps, input): Promise<TemplateEntry> => {
    const entry = TemplateEntrySchema.parse({ ...input, builtin: false });
    if (DEFAULT_TEMPLATES.some((t) => t.id === entry.id)) {
      throw refuse('TEMPLATE_ID_BUILTIN', said('TEMPLATE_ID_BUILTIN', entry.id));
    }
    const catalogPath = userTemplateCatalogPath(templateHomeOf(deps));
    let added: boolean;
    try {
      // Read-modify-write: the conflict check reads the same file the write
      // mutates, so both sit inside the per-path lock (DOR-697). Two adds at
      // once used to each read the old catalog, and the second dropped the first.
      added = await withFileLock(catalogPath, async (write) => {
        const userTemplates = await readUserTemplates(catalogPath);
        if (userTemplates.some((t) => t.id === entry.id)) return false;
        userTemplates.push(entry);
        await writeUserTemplates(write, userTemplates);
        return true;
      });
    } catch (err) {
      logger.error('[templates] add failed', { err });
      throw refuse('TEMPLATE_SAVE_FAILED', SAYS.TEMPLATE_SAVE_FAILED);
    }
    if (!added) throw refuse('TEMPLATE_ID_TAKEN', said('TEMPLATE_ID_TAKEN', entry.id));
    return entry;
  },
});

/** `templates.delete`: remove a user template; built-in templates stay. */
export const templatesDeleteCapability = defineCapability({
  id: 'templates.delete',
  title: 'Remove an agent template',
  description:
    'Remove a template a person added to the catalog, by its id. Built-in templates stay.',
  tier: 'act',
  area: null,
  areaNote: 'removing a template from this computer’s catalog; agents made from it stay',
  input: z.object({ id: z.string().min(1).describe('The template’s id.') }),
  output: z.object({ deleted: z.string().describe('The removed template’s id.') }),
  surfaces: { http: { method: 'delete', path: '/api/templates/{id}', stability: 'stable' } },
  httpErrors: {
    403: {
      description: 'A built-in template (`forbidden`).',
      says: { TEMPLATE_BUILTIN: { code: 'forbidden', detail: SAYS.TEMPLATE_BUILTIN } },
    },
    404: {
      description: 'No template you added has that id (`not_found`).',
      says: { TEMPLATE_NOT_FOUND: { code: 'not_found', detail: SAYS.TEMPLATE_NOT_FOUND } },
    },
    500: {
      description: 'The template could not be removed (`internal_error`).',
      says: {
        TEMPLATE_DELETE_FAILED: { code: 'internal_error', detail: SAYS.TEMPLATE_DELETE_FAILED },
      },
    },
  },
  invoke: async (deps, { id }): Promise<{ deleted: string }> => {
    if (DEFAULT_TEMPLATES.some((t) => t.id === id)) {
      throw refuse('TEMPLATE_BUILTIN', SAYS.TEMPLATE_BUILTIN);
    }
    const catalogPath = userTemplateCatalogPath(templateHomeOf(deps));
    let removed: boolean;
    try {
      // The same read-modify-write as an add: lookup and removal are one
      // critical section against the same catalog file (DOR-697).
      removed = await withFileLock(catalogPath, async (write) => {
        const userTemplates = await readUserTemplates(catalogPath);
        const index = userTemplates.findIndex((t) => t.id === id);
        if (index === -1) return false;
        userTemplates.splice(index, 1);
        await writeUserTemplates(write, userTemplates);
        return true;
      });
    } catch (err) {
      logger.error('[templates] remove failed', { err });
      throw refuse('TEMPLATE_DELETE_FAILED', SAYS.TEMPLATE_DELETE_FAILED);
    }
    if (!removed) throw refuse('TEMPLATE_NOT_FOUND', said('TEMPLATE_NOT_FOUND', id));
    return { deleted: id };
  },
});

/** The template catalog: its read and a person's own templates' writes. */
export const templatesDomain: CapabilityDomain = {
  name: 'templates',
  assertDeps: templateHomeOf,
  capabilities: [templatesListCapability, templatesCreateCapability, templatesDeleteCapability],
};
