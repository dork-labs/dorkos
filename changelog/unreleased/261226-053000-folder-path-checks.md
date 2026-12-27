---
covers:
  - "fix(server): resolve a folder path the same way when part of it doesn't exist"
---

### Fixed

- A folder or file path now resolves the same way when part of it doesn't exist. A path that runs through a file, such as `notes.txt/project`, gets a clear answer instead of a server error. Paths that don't exist yet are also checked more strictly.
