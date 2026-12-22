import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import {
  deprecatedTags,
  isApproaching,
  isDue,
  parseVersion,
  readSchedule,
} from './deprecation-schedule.js';

const VERSION = readFileSync(new URL('../../../VERSION', import.meta.url), 'utf8').trim();

/** Build the error and warning rules from the same schedule parser. */
function createRule(earlyWarning) {
  return {
    meta: {
      type: 'problem',
      docs: { description: 'Require deprecation versions and reject overdue removals.' },
      schema: [
        {
          type: 'object',
          properties: { version: { type: 'string' } },
          additionalProperties: false,
        },
      ],
      messages: {
        missingSchedule: 'Use "@deprecated since 0.x, remove in 0.y" with a later removal version.',
        approaching:
          'This deprecated API becomes an error in {{removal}} (VERSION {{version}}). Remove it before then.',
        expired:
          'Removal version {{removal}} has been reached (VERSION {{version}}). Remove this deprecated API.',
      },
    },
    create(context) {
      const version = context.options[0]?.version ?? VERSION;
      const current = parseVersion(version);
      if (!current) throw new Error(`Invalid deprecation-policy VERSION: ${version}`);
      const source = context.sourceCode;

      return {
        Program() {
          for (const comment of source.getAllComments()) {
            // Only JSDoc tags, never example strings, prose mentions or ordinary comments.
            if (comment.type !== 'Block' || !comment.value.startsWith('*')) continue;
            for (const tag of deprecatedTags(comment.value)) {
              const offset = comment.range[0] + 2 + tag.index + tag[0].indexOf('@deprecated');
              const loc = {
                start: source.getLocFromIndex(offset),
                end: source.getLocFromIndex(offset + '@deprecated'.length),
              };
              const schedule = readSchedule(tag[1]);
              if (!schedule) {
                if (!earlyWarning) context.report({ loc, messageId: 'missingSchedule' });
              } else if (!earlyWarning && isDue(current, schedule.removal)) {
                context.report({
                  loc,
                  messageId: 'expired',
                  data: { removal: schedule.removalText, version },
                });
              } else if (earlyWarning && isApproaching(current, schedule.removal)) {
                context.report({
                  loc,
                  messageId: 'approaching',
                  data: { removal: schedule.removalText, version },
                });
              }
            }
          }
        },
      };
    },
  };
}

// ESLint sets severity per rule, so the warning uses the same parser at warn level.
/**
 * Warn during the two minor versions before a deprecation deadline.
 * Windows stay within the removal major: N.0 has none, and N.1 warns only in N.0.x.
 */
export const deprecatedRemovalSoon = createRule(true);
export default createRule(false);
