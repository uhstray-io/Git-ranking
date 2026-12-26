import type { RepoRef } from "../github";
import { unavailableMessage } from "./errors";
import { risingRepos } from "./sources/risingrepos";
import type {
  RankingLookupContext,
  RankingOutcome,
  RankingSource,
  RankingSourceInfo,
} from "./types";

/**
 * All ranking sources the site queries. Display order comes from the results-page rules
 * (src/results/rules.ts), not from this list.
 *
 * To add one (only once the user has chosen it), create `src/rankings/sources/<id>.ts`
 * exporting a `RankingSource`, add it here, and add tests under `test/`.
 */
export const rankingSources: readonly RankingSource[] = [risingRepos];

/** A source's public metadata: everything but `lookup`, safe to serialize. */
export function sourceInfo(source: RankingSource): RankingSourceInfo {
  return {
    id: source.id,
    name: source.name,
    homepage: source.homepage,
    measured: source.measured,
    license: source.license,
    ...(source.attribution === undefined ? {} : { attribution: source.attribution }),
    ...(source.cadence === undefined ? {} : { cadence: source.cadence }),
  };
}

/**
 * Query every source for `repo` concurrently. A source that throws produces an "error" outcome
 * instead of failing the whole lookup; its message is visitor-safe (`unavailableMessage`).
 */
export async function lookupAll(
  repo: RepoRef,
  sources: readonly RankingSource[],
  ctx: RankingLookupContext,
): Promise<RankingOutcome[]> {
  const settled = await Promise.allSettled(sources.map((source) => source.lookup(repo, ctx)));

  return settled.map((result, i): RankingOutcome => {
    // Promise.allSettled returns exactly one result per input, in order.
    const source = sourceInfo(sources[i] as RankingSource);
    if (result.status === "rejected") {
      return { source, status: "error", message: unavailableMessage(result.reason) };
    }
    const found = result.value;
    switch (found.status) {
      case "ranked":
        return { source, status: "ranked", entry: found.entry };
      case "unranked":
        return { source, status: "unranked", checkedAt: found.checkedAt };
      case "pending":
        return found.note === undefined
          ? { source, status: "pending" }
          : { source, status: "pending", note: found.note };
    }
  });
}
