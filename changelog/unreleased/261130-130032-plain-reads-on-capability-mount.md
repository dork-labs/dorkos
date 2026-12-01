---
covers:
  - 'feat(api): the runtime menus, the file lists, the project list, the team roster and the task templates are read through the capability mount'
---

### Changed

- Nine reads now come from the same place as DorkOS's other reads: what each agent program can do, its models, its slash commands and its helpers; the files in a folder and one level of a folder; the project list; the team list; and the task templates. Their addresses, answers and readers are the same.
- Four of them were missing from the API document before: the helper list, the two file lists and the task templates.
- If the Tasks service isn't running, the task templates now answer that Tasks isn't running, instead of saying the address doesn't exist.
