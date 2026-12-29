---
covers:
  - 'feat(api): network access, message search, feedback and two more routes move onto the capability mount'
---

### Changed

- Turning network access on or off, choosing what the web may do on this computer, sending feedback, searching your messages, and the sign-in hint for hosted spaces now go through the same door as DorkOS's other actions. What each one asks you to confirm stays the same. An agent whose access you turned off can't use the network access switch.

### Note for people upgrading

- A script can't send feedback with an API key, whatever the key's level. The command line's saved key can't either. Send feedback from the DorkOS app instead.
- An API key needs **Full autonomy** to turn network access off. A key at any other level gets a `403`. To let a script do this, open Settings → Login & security → Programs and set its key to Full autonomy, or turn network access off in the DorkOS app. The command line's saved key turns it off on the computer DorkOS runs on. No key can turn network access on, whatever its level.
