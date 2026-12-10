// apps/web/tests/helpers/factQuerySnapshot.ts
//
// The fact-query snapshot the query and MCP unit tests read. Building it takes
// several seconds, and dozens of files used to build the identical snapshot for
// themselves. They now share lib/factQuery/generated/snapshot.json, which
// `pretest` writes and tests/setup/freshFactQuerySnapshot.ts rebuilds when a
// file is run on its own and the snapshot is missing or stale.
//
// Reuses the route's loader, so tests read the same file with the same schema
// checks and parse it once per test file. Only releaseCommit and generatedAt
// (BuildSnapshotOptions) differ between builds, and neither enters dataVersion,
// so a test that needs particular values gets them as overrides.
import type { BuildSnapshotOptions } from "../../lib/factQuery/buildSnapshot";
import type { FactQuerySnapshot } from "../../lib/factQuery/types";
import { loadPackagedSnapshot } from "../../lib/mcp/snapshot";

export function testSnapshot(overrides: Partial<BuildSnapshotOptions> = {}): FactQuerySnapshot {
  return { ...loadPackagedSnapshot(), ...overrides };
}

/**
 * GDP facts with the newest Geostat year marked preliminary, the state the GDP overview is in whenever Geostat has put an
 * asterisk on its newest year. Tests of preliminary handling use this instead of the committed data, which has no
 * preliminary year once Geostat finalises the last one.
 */
export function markNewestGdpYearPreliminary<T extends { year: number; status: string; accountingStandard: string | null }>(facts: readonly T[]): T[] {
  const newest = Math.max(...facts.filter((fact) => fact.accountingStandard !== null).map((fact) => fact.year));
  return facts.map((fact) => (fact.accountingStandard !== null && fact.year === newest ? { ...fact, status: "preliminary" } : fact));
}

/** The snapshot with the newest Geostat GDP year marked preliminary (see `markNewestGdpYearPreliminary`). */
export function withPreliminaryNewestGdpYear(snapshot: FactQuerySnapshot): FactQuerySnapshot {
  return { ...snapshot, gdpOverview: { ...snapshot.gdpOverview, facts: markNewestGdpYearPreliminary(snapshot.gdpOverview.facts) } };
}

/**
 * The snapshot with the newest economic-sector year marked preliminary, the state the sector facts are in whenever Geostat
 * has put an asterisk on its newest year. Tests of preliminary handling use this instead of the committed data, which has
 * no preliminary year once Geostat finalises the last one.
 */
export function withPreliminaryNewestSectorYear(snapshot: FactQuerySnapshot): FactQuerySnapshot {
  const facts = snapshot.economicSectors.facts;
  const newest = Math.max(...facts.map((fact) => fact.year));
  return { ...snapshot, economicSectors: { ...snapshot.economicSectors, facts: facts.map((fact) => (fact.year === newest ? { ...fact, status: "preliminary" } : fact)) } };
}
