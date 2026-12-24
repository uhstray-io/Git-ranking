import type { RepoRef } from "../github";
import type {
  RankingLookupContext,
  RankingOutcome,
  RankingSource,
  RankingSourceInfo,
} from "./types";

/**
 * All ranking sources the site queries, in display order.
 *
 * Intentionally empty: no sources have been chosen yet. To add one, create
 * `src/rankings/sources/<id>.ts` exporting a `RankingSource`, add it here,
 * and add tests under `test/`.
 */
export const rankingSources: readonly RankingSource[] = [];

function info(source: RankingSource): RankingSourceInfo {
  return { id: source.id, name: source.name, homepage: source.homepage };
}

/**
 * Query every source for `repo` concurrently. A source that throws produces
 * an "error" outcome instead of failing the whole lookup.
 */
export async function lookupAll(
  repo: RepoRef,
  sources: readonly RankingSource[],
  ctx: RankingLookupContext,
): Promise<RankingOutcome[]> {
  const settled = await Promise.allSettled(sources.map((source) => source.lookup(repo, ctx)));

  return settled.map((result, i): RankingOutcome => {
    // Promise.allSettled returns exactly one result per input, in order.
    const source = info(sources[i] as RankingSource);
    if (result.status === "rejected") {
      const message =
        result.reason instanceof Error ? result.reason.message : String(result.reason);
      return { source, status: "error", message };
    }
    return result.value
      ? { source, status: "ranked", entry: result.value }
      : { source, status: "unranked" };
  });
}
