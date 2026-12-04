import type { PlaygroundSection } from '../../playground-registry';

/**
 * A chat's "Continued from" and "Continued on" lines. Its own file because the
 * Conversation page's main section list is at its size cap; the page composes
 * both.
 */
export const CHAT_LINK_SECTIONS: PlaygroundSection[] = [
  {
    id: 'chatlinklines',
    title: 'ChatLinkLines',
    page: 'conversation',
    category: 'Status',
    keywords: ['continued', 'moved', 'account', 'runtime', 'out of usage', 'link', 'chat'],
  },
];
