/**
 * Builds the live results-page model from the registry's outcomes (pure: "now" is passed in).
 * The renderer and the display rules (src/results/render.ts, rules.ts) do the rest.
 */
import type { RepoRef } from "../github";
import type { RankingOutcome } from "../rankings/types";
import type { ResultsPageModel, SourceInfo, SourceResult } from "./model";

function sourceOf(outcome: RankingOutcome): SourceInfo {
  const { id, name, homepage, license, attribution, cadence } = outcome.source;
  return {
    id,
    name,
    homepage,
    license,
    ...(attribution === undefined ? {} : { attribution }),
    ...(cadence === undefined ? {} : { cadence }),
  };
}

/** One outcome as a result card. */
export function toSourceResult(outcome: RankingOutcome): SourceResult {
  const base = { source: sourceOf(outcome), measured: outcome.source.measured };
  switch (outcome.status) {
    case "ranked": {
      const { metrics, asOf, entryUrl, note } = outcome.entry;
      return {
        ...base,
        status: "ranked",
        metrics,
        freshness: { asOf },
        ...(entryUrl === undefined ? {} : { entryUrl }),
        ...(note === undefined ? {} : { note }),
      };
    }
    case "unranked":
      return { ...base, status: "unranked", freshness: { asOf: outcome.checkedAt } };
    case "pending":
      return outcome.note === undefined
        ? { ...base, status: "pending" }
        : { ...base, status: "pending", note: outcome.note };
    case "error":
      return { ...base, status: "error", message: outcome.message };
  }
}

/** "Only 1 ranking source is connected so far; more are coming." */
export function coverageNote(sourceCount: number): string {
  return sourceCount === 1
    ? "Only 1 ranking source is connected so far; more are coming."
    : `${String(sourceCount)} ranking sources are connected so far; more are coming.`;
}

/** The live page's model for `repo`. No GitHub lookup yet, so the header is owner/repo only. */
export function buildResultsPage(
  repo: RepoRef,
  outcomes: readonly RankingOutcome[],
  generatedAt: string,
): ResultsPageModel {
  return {
    repo: { owner: repo.owner, repo: repo.repo },
    results: outcomes.map(toSourceResult),
    generatedAt,
    sample: false,
    coverageNote: coverageNote(outcomes.length),
  };
}
