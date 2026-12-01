---
covers:
  - 'fix(cloud-api): Publish contract fixes from the security read (DOR-5568)'
---

### Security

- The DorkOS Publish contract now refuses a file path that isn't well-formed text. It also states that answers carrying a page's link or password are never cached, and how a version's download is served so a browser never runs it. A test now checks that a refusal reads the same for your own page, someone else's and a missing one (DOR-5568).
