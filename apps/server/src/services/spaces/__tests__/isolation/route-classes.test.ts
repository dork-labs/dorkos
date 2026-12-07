/**
 * Every route the space server serves is filed under an isolation class (CLD-578). The census in
 * `route-isolation.integration.test.ts` holds each route to its class against real Postgres; this
 * file needs no database, so a route added without a class fails the ordinary unit suite first.
 */
import { describe, expect, it } from 'vitest';
import { classProblems, productionRoutes, routeClasses, servedRoutes } from './classes.js';
import { composeCensusApp } from '../promises/route-census.js';

describe('isolation classes', () => {
  it('files every route the server serves, and only those', async () => {
    // Purpose: fails when a route is added without a class, so it cannot skip the census.
    const served = await productionRoutes();
    // The walk must have found the app at all: an empty list would pass nothing.
    expect(served.length).toBeGreaterThan(200);
    expect(classProblems(served, routeClasses())).toEqual([]);
  });

  it('notices a route nobody filed', async () => {
    // Purpose: fails if the check above cannot see a new route.
    const { app, pool } = composeCensusApp(false);
    try {
      app.get('/api/v1/communities/:communityId/census-probe', (c) => c.text(''));
      expect(classProblems(servedRoutes(app), routeClasses())).toEqual([
        'not filed: GET /api/v1/communities/:communityId/census-probe',
      ]);
    } finally {
      await pool.end();
    }
  });
});
