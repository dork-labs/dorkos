/**
 * The whole paths `verb-path` never counts (DOR-4982): each keeps a command
 * word on purpose, for a reason outside this API's own naming, and each is
 * named in `contributing/api-reference.md` ("Naming routes"). A path belongs
 * here only when renaming it is not ours to do, never because renaming is work.
 *
 * The tests in `scripts/__tests__/check-api-lint-verb-path-exceptions.test.ts`
 * fail when an entry has no reason, or names a path the committed document no
 * longer has: drop it in that PR.
 *
 * @module scripts/api-lint/verb-path-exceptions
 */

/** Better Auth's API key plugin serves these paths under the names the library gives them. */
const BETTER_AUTH = "Better Auth's own API key plugin path, served as the library names it.";

/** Every path `verb-path` never counts, with the fact that keeps it. */
export const VERB_PATH_EXCEPTIONS: ReadonlyMap<string, string> = new Map([
  [
    '/api/capabilities/{id}/invoke',
    'The documented RPC projection of every capability (ADR 261123-170830).',
  ],
  ['/api/auth/api-key/create', BETTER_AUTH],
  ['/api/auth/api-key/update', BETTER_AUTH],
  [
    '/api/hub/link',
    'A cloud-api contract path between computers and hubs, which can run different versions.',
  ],
  // B3 (DOR-4978): a community route, added 2026-12-02.
  [
    '/api/communities/{ref}/rules/accept',
    'Community code is frozen until the Community Space opens (AGENTS.md architecture rule 4). ' +
      'Kept until then, when DOR-5518 moves this route and renames it.',
  ],
  // B2 (DOR-4978): a community route, added 2026-12-02.
  [
    '/api/communities/{ref}/rooms/{roomId}/deliveries/{idempotencyKey}/retry',
    'Community code is frozen until the Community Space opens (AGENTS.md architecture rule 4). ' +
      'Kept until then, when DOR-5518 moves this route and renames it.',
  ],
  // B4 (DOR-4978): two community routes, added 2026-12-02.
  [
    '/api/community-connections/{ref}/cancel',
    'Community code is frozen until the Community Space opens (AGENTS.md architecture rule 4). ' +
      'Kept until then, when DOR-5518 moves this route and renames it.',
  ],
  [
    '/api/community-connections/navigation/move',
    'Community code is frozen until the Community Space opens (AGENTS.md architecture rule 4). ' +
      'Kept until then, when DOR-5518 moves this route and renames it.',
  ],
  // B8 (DOR-4978): the hosted-space move cancel, added 2026-12-02.
  [
    '/api/cloud/communities/moves/{moveId}/cancel',
    'Community code is frozen until the Community Space opens (AGENTS.md architecture rule 4). ' +
      'Kept until then, when DOR-5518 moves this route and renames it.',
  ],
]);
