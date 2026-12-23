/**
 * OpenAPI entries for Settings → Backups (DOR-4253): remove or move an older
 * database copy. The list is `config.list_backups` on the capability mount
 * (`backup-capabilities.ts`, DOR-4978), documented from its definition.
 *
 * @module services/core/config/backups/backups-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { problemResponse as error } from '../../openapi/problem-openapi.js';

/** The bar every route here carries, said once. */
const PERSON_BAR =
  'Person-only: a caller naming itself an agent, an approval token, a program credential, ' +
  'another site, or a request from another computer (except the owner over an encrypted ' +
  'connection) is refused before anything is read. There is no MCP tool for this.';

const name = z.object({ name: z.string().describe('A listed copy’s file name.') });

/**
 * Register the Backups hand routes.
 *
 * @param registry - The OpenAPI registry.
 */
export function registerConfigBackupsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'delete',
    path: '/api/config/backups/{name}',
    tags: ['Config'],
    summary: 'Remove an older backup copy',
    description:
      'Deletes one older `dork-` copy. The file is re-checked right before it is deleted: a ' +
      'regular file in the real backup folder, unchanged, with no write in progress. ' +
      PERSON_BAR,
    request: { params: name },
    responses: {
      200: {
        description: 'Removed',
        content: { 'application/json': { schema: z.object({ success: z.literal(true) }) } },
      },
      401: error('Login is enabled and the caller is not signed in'),
      403: error(
        'Refused: only a person can remove a backup (`person_only`), or only at this computer ' +
          '(`operator_only`)'
      ),
      404: error('No such older copy (`not_found`)'),
      409: error('`conflict`: DorkOS manages it, or a write is in progress'),
      412: error('`precondition_failed`: it changed since the list was read'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/config/backups/{name}',
    operationId: 'config.move_backup',
    tags: ['Config'],
    summary: 'Move an older backup copy to another folder',
    description:
      'Copies one older `dork-` copy into an existing folder inside the directory boundary or ' +
      'on an external drive (`/Volumes/<drive>/…`), never the data folder. The destination is ' +
      'resolved once to its real path, so a link is followed and every check reads the folder ' +
      'written to. Nothing there is overwritten. The copy must match in size and pass SQLite’s ' +
      '`integrity_check`; only then is the original removed, and only if unchanged. A failed ' +
      'check deletes the new file and keeps the original. ' +
      PERSON_BAR,
    request: {
      params: name,
      body: {
        content: {
          'application/json': {
            schema: z
              .object({ destination: z.string().describe('An existing absolute folder.') })
              .strict(),
          },
        },
      },
    },
    responses: {
      200: {
        description: 'Moved',
        content: {
          'application/json': { schema: z.object({ destinationPath: z.string() }) },
        },
      },
      400: error(
        '`invalid_request`: the destination does not exist, is neither inside the directory ' +
          'boundary nor on an external drive, is the data folder or inside it, or is the ' +
          'backup folder'
      ),
      401: error('Login is enabled and the caller is not signed in'),
      403: error(
        'Refused: only a person can move a backup (`person_only`), or only at this computer ' +
          '(`operator_only`); or DorkOS cannot write to the destination ' +
          '(`forbidden`). The original stays.'
      ),
      404: error('No such older copy (`not_found`)'),
      409: error(
        '`conflict`: DorkOS manages it, it is busy or changed, a file of that name is already ' +
          'there, the copy could not be written, or it failed its check. The original stays.'
      ),
      507: error('The destination’s disk is full (`internal_error`). The original stays.'),
    },
  });
}
