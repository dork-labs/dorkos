/**
 * Made-up questions an agent asks over the composer.
 *
 * @module dev/mock-samples/composer-questions
 */
import type { QuestionItem } from '@dorkos/shared/types';

/** One question with one answer, for the composer demos. */
export const SINGLE_QUESTION: QuestionItem[] = [
  {
    header: 'Auth method',
    question: 'Which authentication method should we use?',
    options: [
      { label: 'JWT tokens', description: 'Stateless, good for microservices' },
      { label: 'Session cookies', description: 'Traditional, server-side state' },
      { label: 'OAuth 2.0', description: 'Third-party provider delegation' },
    ],
    multiSelect: false,
  },
];

/** Two questions, the second taking several answers. */
export const MULTI_QUESTION: QuestionItem[] = [
  {
    header: 'Runtime',
    question: 'Which runtime should the agent use?',
    options: [
      { label: 'Claude Code', description: 'Primary runtime' },
      { label: 'Codex', description: 'OpenAI alternative' },
    ],
    multiSelect: false,
  },
  {
    header: 'Features',
    question: 'Which features do you want to enable?',
    options: [
      { label: 'Extended thinking', description: 'Chain-of-thought reasoning' },
      { label: 'Tool approval', description: 'Require user confirmation' },
      { label: 'Auto-commit', description: 'Commit changes automatically' },
    ],
    multiSelect: true,
  },
];
