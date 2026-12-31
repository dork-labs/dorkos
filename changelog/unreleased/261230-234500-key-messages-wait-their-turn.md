---
covers:
  - 'fix(chat): an API key’s message waits behind a turn a person started'
---

### Changed

- A message a program sends with an API key below Full autonomy now waits until a turn you started ends. This includes a key with **Trust its words** on. It can still join a turn an API key started
