---
covers:
  - "feat(turn-power): an agent's own folder under a temp folder reads clean only where no one else could write (fewer asks)"
  - 'fix(turn-power): a search or wildcard over an own folder under temp is judged file by file (fewer asks)'
  - 'fix(turn-power): a link inside an own folder under temp is judged by where it leads (fewer asks)'
  - 'fix(turn-power): a temp folder and the folders above it must be ones no one else can swap (fewer asks)'
  - "fix(turn-power): a wildcard over an agent's own folder is judged by where its links lead (fewer asks)"
  - 'fix(turn-power): a wildcard through a link is judged all the way down, from any base that reaches an own folder (fewer asks)'
  - 'fix(turn-power): a .. after a link is taken where the link leads (fewer asks)'
  - 'fix(turn-power): a .. after a link is taken on disk however it is spelled, and naming an own folder reads only what is named (fewer asks)'
  - 'fix(turn-power): an own folder under a temp folder reads as temp does (fewer asks)'
  - 'fix(turn-power): one walk allowance per call, more ways to open hidden names, and an own-folder-in-temp record only when the own folder alone marked (fewer asks)'
  - 'fix(turn-power): a repo-wide wildcard walks within its time, and the hidden-name check reads only settings (fewer asks)'
  - 'feat(runtimes): more hidden-name settings mark; a wildcard from above the own folder walks only toward it; a pathless search reads its own folder'
  - 'fix(turn-power): the mark record keeps the own-folder-in-temp place, so those reads can be counted'
---

### Changed

- When an agent's working folder is inside a temp folder, reading a file there now counts as reading outside words, the same as any other temp file: anyone on the computer can put files there. In any working folder, a wildcard that opens through a link is judged by where the link leads, and a path that steps back up (`..`) through a link is judged where it really goes.
