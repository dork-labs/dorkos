---
covers:
  - 'feat(api): a capability can hold "Confirm it''s you" through the hand routes'' own hold helpers and answer its route''s own 400; spending writes move onto the mount (DOR-4978)'
  - 'feat(api): a capability can hold "Confirm it''s you" through the hand routes'' own hold helpers and answer its route''s own 400; spending writes move onto the mount (DOR-4978)'
  - "fix(api): a step-up hold keeps only the input's hash; spending writes pin every caller kind (DOR-4978)"
---

### Changed

- Setting the monthly spend limit and an app's price per run now go through the same door as DorkOS's other actions. Nothing changes for you: the addresses, who may do it, when "Confirm it's you" asks, and every answer are the same.
- In the API document, `connectors.updateSpendingLimit` is now `connectors.set_spending_limit`, and `connectors.updateSpendingPrices` is now `connectors.set_spending_price`. A generated client needs regenerating.
