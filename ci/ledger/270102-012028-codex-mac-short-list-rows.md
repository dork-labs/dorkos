---
id: 270102-012028
title: The Codex default-permissions binary test runs the shorter macOS list's rows
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

On macOS, DorkOS now gives Codex its file list in a shorter form.
`default-permissions.binary.test.ts` (run by both `codex-sandbox` and
`codex-binary-macos`) gains ten macOS-only rows that run the same commands in
the real Codex sandbox and check each result. They live in
`__tests__/fixtures/mac-shortened-list.ts`.

The rows are registered only on macOS, because the Linux `codex-sandbox` job
requires every row it runs to pass, so that job runs the same rows as before.
They add a few seconds to the macOS job. Revert if a row turns flaky on the
hosted runner.
