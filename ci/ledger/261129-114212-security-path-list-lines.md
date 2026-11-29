---
id: 261129-114212
title: the security path list is one entry per line in its three homes
kind: hygiene
status: proposed
actor: agent
gates: []
prs: [4698]
ratchet-release: []
field-changes: []
---

Step 2 of 2 (step 1 was #4699, which taught the gate to read both spellings).
The list lived as one long line in each of its three homes (the gate workflow's
`SECURITY_PATH_PATTERN`, `.github/scripts/fixtures/security-path-pattern.regex`
and `tools/security-approve/Policy.swift`), so any two pull requests that each
added a path conflicted, and each merge moved a signed head (#4670, #4671, #4677,
#4686 and #4689 on 2026-11-29 alone).

Each home now holds one entry per line: a YAML literal block, plain lines, and a
raw multi-line Swift string. One rule joins them (`joinPathEntries`; Policy.swift
and its test join the same way), and the gate no longer reads the old single
line. The old `^(a|b|...)` group became one `^` line per entry, which matches
exactly the same paths (112 entries, checked over all 22,682 tracked files: no
difference). A parity row pins the three homes to the same entries in the same
order. No path is added or removed: hygiene.

Revert if a path PR that only appends a line still conflicts with another, or if
the gate ever reads a different set of paths from any home.
