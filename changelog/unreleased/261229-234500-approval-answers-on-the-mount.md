---
covers:
  - 'feat(api): answering an approval moves onto the capability mount'
---

### Changed

- Answering an approval, turning off an Always allow suggestion and asking again about a declined hook go through the same door as DorkOS's other actions.

### Note for people upgrading

- If you generate a client from DorkOS's API document, regenerate it and update the method names you call. Two operation ids have new names (old → new):
  - `approvals.createAskAgain` → `approvals.ask_again`
  - `approvals.createDismissSuggestion` → `approvals.dismiss_suggestion`
