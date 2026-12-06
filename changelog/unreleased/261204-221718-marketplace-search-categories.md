---
covers:
  - 'fix(marketplace): marketplace_search filters on every category a package has (DOR-4255)'
  - 'fix(marketplace): tighten DOR-4255 search tests and docs after review'
---

### Fixed

- Agents searching the marketplace (`marketplace_search`) now find a package by any of its categories, not only its first, and still by the old single category. The category filter ignores case, and results show each package's full category list and its type from the marketplace's `dorkos.json` (DOR-4255).
