---
covers:
  - 'fix(api): failed connection requests log no outside words, and the API docs say when extra fields are refused'
  - "fix(connectors): reviews, agents' requests and sign-ins log only the request's id and the kind of error"
---

### Fixed

- When most connection requests fail in a way DorkOS doesn’t recognize, the log holds only the request’s id and the kind of error
- API: the docs now say when a request body refuses extra fields on paths that carry an id. What the API accepts is unchanged
