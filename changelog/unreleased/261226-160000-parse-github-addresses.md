---
covers:
  - 'fix(marketplace): parse GitHub addresses with the URL parser'
---

### Fixed

- GitHub addresses are now read with a URL parser. Malformed ones, such as an address with a space or a `?` in it, are refused. If DorkOS can't confirm where a package in a project came from, it may ask you to approve it again.
