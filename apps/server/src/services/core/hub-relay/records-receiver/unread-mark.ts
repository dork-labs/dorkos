/**
 * An outside mark in a call the home could not decode (spec
 * `space-computer-contract` §5.7; step W20). Refused like any such call, it
 * would go again for ever, and hold its chat marked on that computer. So it is
 * handed on as a mark with nothing in it but the run and chat it may name: the
 * run record's receiver cannot read it either, and marks what it may be about
 * (`services/runs/wire-receipts/unread-marks.ts`).
 *
 * @module services/core/hub-relay/records-receiver/unread-mark
 */
import { mayRaiseOutsideMark } from '@dorkos/shared/computer-records';
import { RecordsPutCallSchema } from '@dorkos/shared/wire/records';
import type { RelayCallFrame } from '@dorkos/shared/session-relay-agent-computer';
import { ulid } from 'ulidx';

/** A field of a value nobody could read; `undefined` when it has none. */
const fieldOf = (value: unknown, field: string): unknown =>
  typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[field]
    : undefined;

/** A short text field, as a one-field object to spread. */
function named(record: unknown, field: 'runId' | 'chatId'): Record<string, string> {
  const value = fieldOf(record, field);
  return typeof value === 'string' && value.length <= 64 ? { [field]: value } : {};
}

/**
 * The call to serve in place of one that did not decode, when it may be an
 * outside mark; `null` for any other.
 *
 * @param id - The frame's id, already read.
 * @param inner - The opened inner frame's text.
 * @param bootId - The boot the connection named, for a call that names none the home can read.
 */
export function unreadMarkFrame(
  id: string,
  inner: string,
  bootId: string | null
): RelayCallFrame | null {
  const call = fieldOf(JSON.parse(inner), 'call');
  const record = fieldOf(call, 'record');
  if (fieldOf(call, 'op') !== 'records.put' || !mayRaiseOutsideMark(record)) return null;
  const { id: IdSchema, bootId: BootSchema } = RecordsPutCallSchema.shape;
  const own = IdSchema.safeParse(fieldOf(call, 'id'));
  const boot = BootSchema.safeParse(fieldOf(call, 'bootId'));
  const rebuilt = RecordsPutCallSchema.safeParse({
    op: 'records.put',
    id: own.success ? own.data : ulid(),
    bootId: boot.success ? boot.data : bootId,
    record: { kind: 'mark_raised', ...named(record, 'runId'), ...named(record, 'chatId') },
  });
  return rebuilt.success ? { type: 'call', id, call: rebuilt.data } : null;
}
