---
covers:
  - "feat(api): changing a chat's settings and marking it opened move onto the capability mount"
---

### Changed

- Changing a chat's settings or title now goes through the same door as DorkOS's other actions, and so does noting that you opened a chat. Only you can change what a chat may do, and from your network its permission level only goes down.

### Note for people upgrading

- An API key needs **Full autonomy** to change a chat's model, effort, fast mode or title, or to mark a chat opened. A key at any other level gets a `403`. To let a script do this, open Settings → Login & security → Programs and set its key to Full autonomy, or make the change in the DorkOS app. No key can change a chat's permission mode, whatever its level.
