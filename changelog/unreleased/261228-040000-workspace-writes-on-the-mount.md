---
covers:
  - 'feat(api): making and removing a workspace move onto the capability mount'
  - 'feat(api): a key needs Full autonomy to make or remove a workspace'
---

### Changed

- Making and removing a workspace now go through the same door as DorkOS's other actions. You see what a new workspace brings before anything runs there, and an agent asks you on a card when it needs your yes.
- If a workspace's setup commands change while you're confirming them, nothing is made and you see the new list.

### Fixed

- Removing a workspace with `?force=false` now keeps its unsaved work.

### Note for people upgrading

- An API key needs **Full autonomy** to make or remove a workspace. A key at any other level gets a `403`. To let a script do this, open Settings → Login & security → Programs and set its key to Full autonomy.
- When a script removes a workspace, `force` and `skipRemoveHooks` take `true` or `false`. Any other value is refused.
- If you generate a client from DorkOS's API document, the operation id `workspaces.create` is now `workspaces.create_workspace`. The path stays the same.
