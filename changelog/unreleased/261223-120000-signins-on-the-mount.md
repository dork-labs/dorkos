---
covers:
  - "feat(api): a capability's own 400 can keep the issues; the Claude sign-in list moves onto the mount (DOR-4978)"
---

### Changed

- Your Claude sign-in list (confirming a sign-in, and the organizations and folders DorkOS must never use) now goes through the same door as DorkOS's other actions. Nothing changes for you: the addresses, who may do it, and every answer are the same.
- In the API document, five sign-in operations have new names: `runtimes.getClaudeCodeSignins` is now `runtimes.claude_signins`, `runtimes.createClaudeCodeSigninsOrganizations` is now `runtimes.add_never_use_organization`, `runtimes.deleteClaudeCodeSigninsOrganizations` is now `runtimes.remove_never_use_organization`, `runtimes.createClaudeCodeSigninsFolders` is now `runtimes.add_never_use_folder`, and `runtimes.deleteClaudeCodeSigninsFolders` is now `runtimes.remove_never_use_folder`. A generated client needs regenerating.
