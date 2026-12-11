### Fixed

- Package suggestions work from a few words. When an agent asks the Marketplace for packages that fit a short task like "review my code" or "deploys", it now finds packages worded "reviewer" or "deployment", reads their category and keywords too, and no longer pads the answer with featured packages that match nothing (DOR-2855).
