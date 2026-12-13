/**
 * Where the channel hands a report (step W14): only with the home's own record
 * of the computer, and only to a registered receiver.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecordsPutCall } from '@dorkos/shared/wire/records';
import { serveReport, setWireReportSink } from '../index.js';

const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const report: RecordsPutCall = {
  op: 'records.put',
  id: '01HZY8X3K7Q4M2N6P9R5T1V0WK',
  bootId: '01HZY8X3K7Q4M2N6P9R5T1V0WM',
  record: { kind: 'beat_noted' },
};

afterEach(() => setWireReportSink(undefined));

describe('serveReport', () => {
  it('hands the report on with the computer the home’s record names, and answers ok', () => {
    const receive = vi.fn();
    setWireReportSink({ receive });
    expect(serveReport(report, { hostId: HOST })).toEqual({ ok: true });
    expect(receive).toHaveBeenCalledWith(report, { hostId: HOST });
  });

  it('fails the call for a computer with no record, or with nothing registered', () => {
    const receive = vi.fn();
    setWireReportSink({ receive });
    expect(() => serveReport(report, { hostId: undefined })).toThrow(/no record/);
    setWireReportSink(undefined);
    expect(() => serveReport(report, { hostId: HOST })).toThrow(/No receiver/);
    expect(receive).not.toHaveBeenCalled();
  });
});
