/**
 * The raw JSON patch the id fold writes with (DOR-5604): only the members it is
 * told to change differ, every other byte stays.
 */
import { describe, expect, it } from 'vitest';
import { NotAJsonObjectError, patchRawJson } from '../raw-json-patch.js';

describe('patchRawJson', () => {
  it('sets a value in place and adds members after a named one, in its spacing', () => {
    const text = '{\n  "a": [1, {"b": "}"}],\n  "id": "x" ,\n  "z": null\n}\n';
    expect(patchRawJson(text, { set: { id: 'y' }, add: { k: ['v'] }, addAfter: 'id' })).toBe(
      '{\n  "a": [1, {"b": "}"}],\n  "id": "y",\n  "k": ["v"] ,\n  "z": null\n}\n'
    );
  });

  it('adds nothing a member already holds, and changes nothing when nothing is asked', () => {
    const text = '{"id":"x","color":"#000"}';
    expect(patchRawJson(text, { add: { color: '#fff' } })).toBe(text);
  });

  it('refuses text that is not one object', () => {
    expect(() => patchRawJson('[1]', { set: { id: 'y' } })).toThrow(NotAJsonObjectError);
  });
});
