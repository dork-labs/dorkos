---
covers:
  - 'feat(permissions): five more actions can be set to Allow'
  - 'fix(permissions): list Shapes under Tools, the area applying one now follows'
---

### Added

- More actions in Settings → Permissions can be set to Allow, such as changing which model an agent runs on, changing its safety boundaries or running a package from a folder. Only you can choose Allow for those; an agent can't. Moving an agent to another account still asks. Switching to a Shape and an extension's delete tools stay at Block and Ask

### Changed

- If you had set one of those actions to Allowed before, it goes back to Ask once when you update, because it was still asking you. Choose Allow again if you want it. Settings → Permissions shows the change
- Running a package from a folder and switching to a Shape now follow Tools & packages, so blocking that area blocks them too
