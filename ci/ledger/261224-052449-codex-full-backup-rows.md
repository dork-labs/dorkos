---
id: 261224-052449
title: codex-sandbox runs full-start-hidden-paths.binary.test.ts, and Full rows keep their Claude Code backups
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Security's follow-up to #6144. The Full rows no longer leave the Claude Code backups out of their homes (`withoutClaudeBackups` is gone), since Codex 0.180 starts beside them. The `codex-sandbox` job now also runs and requires `full-start-hidden-paths.binary.test.ts`: on Linux, a Full start checks that every folder above a hidden path stays in place, and the mask over a backup holds. The file is new because `app-server.binary.test.ts` may not grow. It adds one short Codex turn and four start checks to the job. Revert the job line only if the file is deleted; a red row here is a real finding, not a reason to drop it.
