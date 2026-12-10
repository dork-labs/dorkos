---
covers:
  - "fix(marketplace): a package's security-fix marks come only from the marketplace it was installed from; the card writes versions as the notice does (DOR-3069)"
---

### Fixed

- The update check takes a package's security-fix marks only from the marketplace you installed it from. If that marketplace can't be reached and another one lists a package of the same name, the update check keeps what it found before (DOR-3069).
- The security-fix card in your Inbox writes the offered version the way its notification does: hidden characters spelled out, and a very long version cut short (DOR-3069).
