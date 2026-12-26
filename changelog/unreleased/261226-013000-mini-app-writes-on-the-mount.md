---
covers:
  - 'feat(api): approving mini apps, their project settings and saved data, and saving a chat folder move onto the capability mount'
  - 'fix(api): saving a chat folder asks who is calling before it says the folder is missing'
---

### Changed

- Approving a mini app, changing its project settings, reading what it saved, and saving a folder to chat in now go through the same door as DorkOS's other actions. Each approval still waits for "Confirm it's you" exactly when it did before.
