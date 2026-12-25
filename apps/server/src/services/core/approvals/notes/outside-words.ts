import { OUTSIDE_WORDS_SUMMARY_NOTE } from '@dorkos/shared/approval-schemas';

/** Server-owned context shown on package cards when the request is made. */
export function withOutsideWordsNote(summary: string, outsideWords: boolean | undefined): string {
  return outsideWords ? `${OUTSIDE_WORDS_SUMMARY_NOTE}${summary}` : summary;
}
