<!-- Generated from apps/client/src/env.ts and apps/client/src/env-docs.ts. Do not edit by hand: pnpm vitest run apps/client/src/__tests__/env-reference.test.ts -u -->

# Environment variables: the DorkOS web app

The environment variables the DorkOS web app declares. Required means it will not start without it; Secret means its value must never be shown or logged.

- `DEV`: Set by Vite: true while the web app runs on the dev server.
- `MODE`: Set by Vite: whether the web app was built for development, production or test.
