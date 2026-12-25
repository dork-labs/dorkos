/**
 * What a tree brings into a folder sessions run in, apart from its hash: plain
 * data the space's reader answers with (`core/agent-templates/tree-disclosures.ts`),
 * and what both the template card and the computer's workspace clone gate show a
 * person deciding (DOR-2325, DOR-2335). Types only: no I/O, no space state.
 *
 * @module shared/tree-disclosures
 */
import type { DisclosedEffects } from './marketplace-schemas.js';

/** One harness file a template carries into the agent's working directory. */
export interface TemplateFinding {
  /** Its path in the template. */
  path: string;
  /** One plain sentence about what it is. */
  message: string;
}

/**
 * One settings file a template carries, as the card writes it out (DOR-2325):
 * its text with every hidden or control character made visible, or why it is
 * not shown. The content hash binds these bytes, so what is shown is what lands.
 */
export interface TemplateSettingsFile {
  /** Its path in the template. */
  path: string;
  /** Its size. */
  bytes: number;
  /** Its text, made visible; absent when `omitted` says why. */
  content?: string;
  /** Too long to show, not text, or a link (which is never copied). */
  omitted?: 'too-long' | 'not-text' | 'link';
}

/** What a tree brings into a folder sessions run in, apart from its hash. */
export interface TreeDisclosures {
  /** Harness configuration an agent package may not ship. */
  findings: TemplateFinding[];
  /** Every file under those findings, with its contents, for the review. */
  settings: TemplateSettingsFile[];
  /** What its skills run and may do without asking, in the disclosure shape. */
  disclosed: DisclosedEffects;
}
