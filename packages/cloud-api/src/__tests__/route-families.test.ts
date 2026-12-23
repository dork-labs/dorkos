/**
 * Every `/v1` route belongs to exactly one family in `V1_ROUTE_FAMILIES`, so a
 * route added to `routes.ts` cannot skip saying who calls it. Whether the app
 * really calls each family is checked on the app side, where its code is.
 */
import { describe, expect, it } from 'vitest';

import { V1_ROUTE_FAMILIES, V1_ROUTES, v1Path } from '../index.js';

const families = Object.values(V1_ROUTE_FAMILIES);

describe('V1_ROUTE_FAMILIES', () => {
  it('puts every fixed route in exactly one family', () => {
    const listed = families.flatMap((family) => [...family.routes]);
    expect([...listed].sort()).toEqual(Object.keys(V1_ROUTES).sort());
  });

  it('puts every path builder in exactly one family', () => {
    const listed = families.flatMap((family) => [...family.paths]);
    expect([...listed].sort()).toEqual(Object.keys(v1Path).sort());
  });
});
