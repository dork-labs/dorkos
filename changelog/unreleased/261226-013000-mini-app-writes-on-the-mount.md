---
covers:
  - 'feat(api): approving mini apps, their project settings and saved data, and saving a chat folder move onto the capability mount'
  - 'fix(api): saving a chat folder asks who is calling before it says the folder is missing'
  - 'feat(api): listing what mini apps are asking moves onto the capability mount'
  - "refactor(api): changing a mini app's settings for one project keeps its own route for now"
  - "feat(api): changing a mini app's settings for one project moves onto the capability mount"
  - "fix(api): a confirmed change to a mini app's project settings saves to the project it was asked for"
  - 'refactor(server): leave out a front-door subject nothing on this branch uses'
---

### Changed

- Approving a mini app, changing its project settings, reading what it saved, listing what mini apps are asking, and saving a folder to chat in now go through the same door as DorkOS's other actions. Each approval still waits for "Confirm it's you" exactly when it did before.
