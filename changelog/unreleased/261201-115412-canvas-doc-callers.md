---
covers:
  - 'fix(server): canvas documents take the same caller as every other route'
---

### Fixed

- A few kinds of saved key no longer act as the owner on canvas documents. A key for your account can still read a document, but it can't change one. A change made at this computer with no sign-in now asks for your password once, as in rooms.
