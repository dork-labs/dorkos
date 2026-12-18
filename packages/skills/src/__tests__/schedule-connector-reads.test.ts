/**
 * DOR-4832: a schedule's `connector-reads` is strict, so a file can only ask for exact
 * app-and-operation pairs, at most 20, and survives a round trip.
 */
import { describe, expect, it } from 'vitest';
import {
  readScheduleField,
  scheduleToFrontmatter,
  type ScheduleBlock,
} from '../schedule-schema.js';

const LIST = 'linear:LINEAR_LIST_LINEAR_ISSUES';

describe('schedule connector-reads', () => {
  it('reads exact app-and-operation pairs and writes them back', () => {
    const block = readScheduleField({ cron: '0 8 * * *', 'connector-reads': [LIST] });
    expect(block).toMatchObject({ 'connector-reads': [LIST] });
    expect(scheduleToFrontmatter(block as ScheduleBlock)).toMatchObject({
      'connector-reads': [LIST],
    });
  });

  it.each([
    'linear:*',
    'linear',
    'tracker:read',
    'linear:LINEAR_LIST_LINEAR_ISSUES:extra',
    'mcp__dorkos__connectors_execute_read(conn:rev)',
    'Linear:LINEAR_LIST_LINEAR_ISSUES',
  ])('parks a file asking for %s', (entry) => {
    expect(readScheduleField({ 'connector-reads': [entry] })).toMatchObject({ invalid: true });
  });

  it('parks a file asking for more than 20', () => {
    const many = Array.from({ length: 21 }, (_, i) => `linear:LINEAR_OP_${i}`);
    expect(readScheduleField({ 'connector-reads': many })).toMatchObject({ invalid: true });
  });
});
