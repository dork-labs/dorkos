---
covers:
  - 'fix(connectors): check only sign-ins through the DorkOS account in the background (DOR-5708)'
---

### Fixed

- The background check for finished sign-ins now looks only at apps connected through your DorkOS account. Other ways of connecting are left to the sign-in window that started them (DOR-5708).
