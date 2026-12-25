---
covers:
  - 'fix(api): failed connection requests log no outside words, and the API docs say when extra fields are refused'
---

### Fixed

- When a connected service fails in a way DorkOS doesn't recognize, the log names only the request and the kind of error, never the service's own words
- API: the docs now say when a request body refuses extra fields on paths that carry an id. What the API accepts is unchanged
