---
covers:
  - "feat(marks): DorkOS's own tool output stops marking a turn (fewer asks phase 2)"
  - 'fix(marks): judge a schedule run by its own turns, and forget a closed canvas document'
  - 'fix(marks): strip publisher words from listed schemas; a run holds when its chat ever held'
  - 'fix(marks): spaced schema values mark, operations rebuilt from named fields'
  - 'fix(marks): a plain toolkit version only, and an older run chat holds'
---

### Changed

- Agents ask you less often. Reading DorkOS's own lists, such as the actions an agent may take in a connected app, no longer counts as reading outside text. Nor does reading a scheduled run whose chat never read anything from outside, or a canvas document the agent wrote itself before it read anything from outside.
