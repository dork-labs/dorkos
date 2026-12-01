---
covers:
  - 'feat(api): the push device reads, a chat’s continue options and a saved chat folder are read through the capability mount'
  - "fix(api): keep the saved chat folder read by hand, and pin Security's terms for the rest"
---

### Changed

- The list of browsers DorkOS may send alerts to, the key a browser needs to sign up for them, and the accounts a chat that ran out of usage could continue on now go through the same door as DorkOS's other actions. They work as before for you.
- An agent or a program using an API key is still refused all three. They now give the same "only a person" answer that DorkOS's other person-only actions give.
