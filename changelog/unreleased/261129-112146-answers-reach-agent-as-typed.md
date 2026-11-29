---
covers:
  - 'fix(api): an answer that looks like a JSON list reaches the agent as typed'
---

### Fixed

- When you answer a question from an agent, your answer now reaches it exactly as you typed it. Before, an answer to a pick-several question that looked like a list in square brackets, such as `["a","b"]`, was rewritten to `a, b` first.
