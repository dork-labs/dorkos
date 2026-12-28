---
covers:
  - 'feat(api): forking a chat, reloading its plugins and Switch now move onto the capability mount'
  - 'feat(api): forking a chat and reloading its plugins need a key at Full autonomy'
---

### Changed

- Forking a chat, reloading its plugins and Switch now go through the same door as DorkOS's other actions. A fork request that names the folder twice is now refused instead of guessing.

### Note for people upgrading

- An API key needs **Full autonomy** to fork a chat or reload its plugins.
